import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ChainRegistryService } from "../../../../integrations/chain/chain-registry.service";
import {
  KyberSwapError,
  KyberSwapProvider,
  NATIVE_EVM,
  kyberChainSlug,
  normalizeEvmSwapToken,
} from "../../../../integrations/market/kyberswap-provider";
import { PrismaService } from "../../../../shared/db/prisma.service";

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const EVM_TX_VALUE = /^\d+$/;

export interface EvmSwapQuoteInput {
  chainReference: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  slippageBps?: number;
  owner: string;
}

export interface EvmSwapQuoteView {
  chainReference: string;
  /** Swap aggregator that produced the route. */
  provider: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  amountOut: string;
  minOut: string;
  slippageBps: number;
  feeBps: number;
  feeAmount: string;
  feeToken: string;
  feeReceiver: string;
  routeLabels: string[];
  routerAddress: string;
  data: string;
  transactionValue: string;
  gas: string;
  owner: string;
  deadline: number;
}

@Injectable()
export class EvmSwapService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly chains: ChainRegistryService,
    private readonly kyber: KyberSwapProvider,
  ) {}

  private feeBps(): number {
    const raw = Number(this.config.get<string>("PID_SWAP_FEE_BPS") ?? "50");
    if (!Number.isFinite(raw)) return 50;
    return Math.max(0, Math.min(100, Math.round(raw)));
  }

  private async feeReceiver(chainReference: string): Promise<string> {
    const explicit = this.config.get<string>("PID_EVM_SWAP_FEE_RECIPIENT")?.trim() ?? "";
    if (EVM_ADDRESS.test(explicit)) return explicit.toLowerCase();
    if (explicit) throw new ServiceUnavailableException("EVM swap fee recipient is invalid");
    const candidate = this.config.get<string>("RELAYER_EVM_PRIVATE_KEY")?.trim()
      || (await this.chains.relayerSecretFor(chainReference).catch(() => null))?.trim()
      || "";
    if (/^0x[0-9a-fA-F]{64}$/.test(candidate)) {
      const { privateKeyToAccount } = (await import("viem/accounts")) as typeof import("viem/accounts");
      return privateKeyToAccount(candidate as `0x${string}`).address.toLowerCase();
    }
    throw new ServiceUnavailableException("EVM swap fee recipient is not configured");
  }

  async quote(pid: string, input: EvmSwapQuoteInput): Promise<EvmSwapQuoteView> {
    const chainReference = input.chainReference.trim();
    const chain = await this.chains.chainByReference(chainReference).catch(() => undefined);
    if (!chain || chain.namespace !== "eip155") throw new NotFoundException("Unsupported EVM chain");
    if (chain.isTestnet) throw new BadRequestException("EVM swaps are not available on testnets yet");
    const slug = kyberChainSlug(chainReference);
    if (!slug) throw new BadRequestException("EVM swaps are not supported on this chain");
    if (!EVM_ADDRESS.test(input.owner)) throw new BadRequestException("Owner address is invalid");
    const owner = input.owner.toLowerCase();
    const linked = await this.prisma.identityCredential.findFirst({
      where: { pid, provider: "evm", providerUserId: owner },
      select: { id: true },
    });
    if (!linked) throw new NotFoundException("Wallet is not linked to this identity");
    let tokenIn: string;
    let tokenOut: string;
    try {
      tokenIn = normalizeEvmSwapToken(input.tokenIn);
      tokenOut = normalizeEvmSwapToken(input.tokenOut);
    } catch {
      throw new BadRequestException("Invalid token address");
    }
    if (tokenIn === tokenOut) throw new BadRequestException("Choose a different receiving token");
    if (!/^\d{1,78}$/.test(input.amountIn) || BigInt(input.amountIn) <= 0n) throw new BadRequestException("Invalid swap amount");
    const slippageBps = Math.max(1, Math.min(500, Math.round(input.slippageBps ?? 100)));
    // Platform fee is taken from the input token (same model as wallet
    // aggregators); it is deducted inside the swap transaction.
    const feeBps = this.feeBps();
    const feeToken = tokenIn;
    let feeReceiver = "";
    if (feeBps > 0) {
      try {
        feeReceiver = await this.feeReceiver(chainReference);
      } catch (e) {
        if (e instanceof ServiceUnavailableException) throw e;
        throw new ServiceUnavailableException("EVM swap fee recipient is not configured");
      }
    }
    const deadline = Math.floor(Date.now() / 1000) + 30 * 60;
    try {
      const quoted = await this.kyber.quote({ chainSlug: slug, tokenIn, tokenOut, amountIn: input.amountIn, feeBps, feeReceiver });
      const built = await this.kyber.build({
        chainSlug: slug,
        routeSummary: quoted.routeSummary,
        slippageBps,
        sender: owner,
        recipient: owner,
        deadline,
      });
      if (tokenIn !== NATIVE_EVM && built.transactionValue !== "0") {
        throw new Error("ERC-20 swap must not send native value");
      }
      if (tokenIn === NATIVE_EVM && !EVM_TX_VALUE.test(built.transactionValue)) {
        throw new Error("Invalid native swap value");
      }
      const out = BigInt(built.amountOut);
      const minOut = (out * BigInt(10_000 - slippageBps)) / 10_000n;
      const feeAmount = feeBps > 0 ? (BigInt(quoted.amountIn) * BigInt(feeBps)) / 10_000n : 0n;
      return {
        chainReference,
        provider: "kyberswap",
        tokenIn,
        tokenOut,
        amountIn: quoted.amountIn,
        amountOut: built.amountOut,
        minOut: minOut.toString(),
        slippageBps,
        feeBps,
        feeAmount: feeAmount.toString(),
        feeToken,
        feeReceiver,
        routeLabels: quoted.routeLabels,
        routerAddress: built.routerAddress,
        data: built.data,
        transactionValue: built.transactionValue,
        gas: built.gas || quoted.gas,
        owner,
        deadline,
      };
    } catch (e) {
      if (e instanceof ServiceUnavailableException || e instanceof BadRequestException) throw e;
      const status = e instanceof KyberSwapError ? e.status : undefined;
      if (status === 429) throw new ServiceUnavailableException("Swap is busy right now — try again in a few seconds.");
      if (status !== undefined && status >= 400 && status < 500) throw new BadRequestException("No swap route available");
      if (/route not found|token not found/i.test(e instanceof Error ? e.message : "")) {
        throw new BadRequestException("No swap route available");
      }
      throw new ServiceUnavailableException("Swap quote unavailable");
    }
  }
}
