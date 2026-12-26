import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { ChainAccountStatus } from "@prisma/client";
import type { NftItem, TokenBalance } from "@peridotvault/pid-solana";
import { ACCOUNT_TYPE_LINKED, SOLANA_DEVNET_RPC } from "../../../../shared/chains";
import { isP2002 } from "../../../../shared/db/prisma-error";
import { PrismaService } from "../../../../shared/db/prisma.service";
import { ChainRegistryService } from "../../../../integrations/chain/chain-registry.service";
import { toChainView } from "../account/account.service";

export interface WalletView {
  id: string;
  chain: string;
  address: string;
  status: ChainAccountStatus;
  createdAt: Date;
}

export interface SolanaAssetsView {
  balance: number;
  tokens: TokenBalance[];
  /** Token-account discovery failed; balance is still valid and must not be cached as a complete read. */
  tokensIncomplete?: boolean;
}

const SOLANA_PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function toView(ca: Parameters<typeof toChainView>[0]): WalletView {
  const v = toChainView(ca);
  return { id: v.id, chain: v.chainNamespace, address: v.address, status: v.status, createdAt: v.createdAt };
}

@Injectable()
export class WalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chains: ChainRegistryService,
  ) {}

  async getMe(pid: string): Promise<WalletView> {
    const linked = await this.prisma.chainAccount.findFirst({
      where: { pid, accountType: ACCOUNT_TYPE_LINKED },
      include: { chain: true },
    });
    if (!linked) throw new NotFoundException("Wallet not found");
    return toView(linked);
  }

  private async solanaRpc(chainReference?: string) {
    const rows = await this.chains.solanaChains();
    const chain = chainReference
      ? rows.find((row) => row.reference === chainReference)
      : rows[0];
    if (!chain) {
      if (chainReference) throw new BadRequestException(`Unknown chain reference "${chainReference}"`);
      throw new NotFoundException("Solana chain is not registered");
    }
    const rpcUrls = chain.rpcUrls.length > 0 ? chain.rpcUrls : [SOLANA_DEVNET_RPC];
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const solana = require("@peridotvault/pid-solana") as typeof import("@peridotvault/pid-solana");
    return { solana, rpc: new solana.SolanaRpc(rpcUrls) };
  }

  /** Read-only SOL + SPL balances of any Solana address via the server RPC list. */
  async solanaAssets(address: string, chainReference?: string): Promise<SolanaAssetsView> {
    if (!SOLANA_PUBKEY.test(address)) throw new BadRequestException("Invalid Solana address");
    const { solana, rpc } = await this.solanaRpc(chainReference);
    const owner = new solana.PublicKey(address);
    const [balanceRes, tokensRes] = await Promise.allSettled([
      rpc.getBalance(owner),
      rpc.getTokenAccountsByOwner(owner),
    ]);
    if (balanceRes.status === "rejected") throw new ServiceUnavailableException("Solana assets unavailable");
    if (tokensRes.status === "rejected") {
      return { balance: balanceRes.value, tokens: [], tokensIncomplete: true };
    }
    return { balance: balanceRes.value, tokens: tokensRes.value };
  }

  /** SPL NFT inventory of any Solana address (server-side RPC + metadata read). */
  async solanaNfts(address: string, chainReference?: string): Promise<NftItem[]> {
    if (!SOLANA_PUBKEY.test(address)) throw new BadRequestException("Invalid Solana address");
    const { solana, rpc } = await this.solanaRpc(chainReference);
    return solana.getNftsOf(rpc, new solana.PublicKey(address));
  }

  async create(pid: string, address: string): Promise<WalletView> {
    const existing = await this.prisma.chainAccount.findFirst({
      where: { pid, accountType: ACCOUNT_TYPE_LINKED },
      include: { chain: true },
    });
    if (existing) return toView(existing);

    const chainId = await this.chains.solanaChainIdOrThrow();

    try {
      const created = await this.prisma.chainAccount.create({
        data: {
          pid,
          chainId,
          address,
          accountType: ACCOUNT_TYPE_LINKED,
        },
        include: { chain: true },
      });
      return toView(created);
    } catch (err) {
      // One linked_address per identity. A concurrent duplicate hits the
      // unique index — return the existing row instead of failing (P2002, as before).
      if (isP2002(err)) {
        const existing2 = await this.prisma.chainAccount.findFirst({
          where: { pid, accountType: ACCOUNT_TYPE_LINKED },
          include: { chain: true },
        });
        if (existing2) return toView(existing2);
      }
      throw err;
    }
  }
}
