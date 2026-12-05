// Agent ID attachment: link an external Agentic Wallet holder address to a PID
// (docs/plan/07-agent-integration.md S1).
//
// Two independent checks, never one:
//   1. holder status — `balanceOf(holder) > 0` on the official Agent ID contract;
//   2. control — an EIP-712 signature over a PID-bound commitment and deadline.
// Either alone links nothing: a balance can be observed by anyone, and a
// signature over an unrelated message proves nothing about holder status.
//
// There is deliberately no name resolver: `reportedName` is owner-supplied
// metadata and must never be shown as resolved. The registry event (optional)
// only publishes the commitment on chain; it is a receipt, not the proof.
import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { Prisma, type AgentIdentityLink } from "@prisma/client";
import { randomBytes } from "node:crypto";
import {
  createPublicClient,
  http,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { AGENT_ID_CONTRACT, AGENT_REGISTRY_CONTRACT, ChainRegistryService } from "../../../../integrations/chain/chain-registry.service";
import { EIP155_NAMESPACE } from "../../../../shared/chains";
import { isP2002 } from "../../../../shared/db/prisma-error";
import { PrismaService } from "../../../../shared/db/prisma.service";
import { SecurityEventService } from "../../../../shared/security/security-event.service";
import { normalizeWalletAddress } from "../auth/wallet/wallet-signature";
import {
  agentCommitment,
  agentLinkDigest,
  agentNameHash,
  agentProofSignature,
  buildAgentLinkTypedData,
  isRegistryLinkLog,
  signingAgentLinkTypedData,
  type StoredAgentLinkTypedData,
} from "./agent-link";

/** Short-lived request, single use. Same ceiling as the wallet-login proof. */
const LINK_TTL_MS = 5 * 60 * 1000;
/** Plan default until operations pins a finality policy (PRD §11). */
const REGISTRY_CONFIRMATIONS = 15n;
/** Reported names are display text, not a parsed identifier: reject whitespace,
 *  control characters and `@` so a name can never be mistaken for a PID. */
const REPORTED_NAME = /^[^\s@\u0000-\u001f]{1,64}$/;

const AGENT_ID_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

interface AgentChainConfig {
  chainId: string;
  chainNumber: number;
  agentContract: Address;
  registry: Address;
  rpcUrl: string;
}

export interface AgentLinkView {
  id: string;
  chainId: number;
  agentContract: string;
  holderAddress: string;
  reportedName: string;
  status: string;
  registryTxHash: string | null;
  verifiedBlock: string | null;
  createdAt: string;
}

export interface AgentLinkStartView {
  challengeId: string;
  chainId: number;
  agentContract: string;
  registry: string;
  holderAddress: string;
  /** EIP-712 payload to hand to the wallet unchanged. */
  typedData: StoredAgentLinkTypedData;
  digest: string;
  expiresAt: string;
}

@Injectable()
export class AgentLinkService {
  private readonly logger = new Logger(AgentLinkService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly security: SecurityEventService,
    private readonly chains: ChainRegistryService,
  ) {}

  /** Issue a single-use signing request. Nothing is attached yet. */
  async start(
    pid: string,
    input: { holderAddress: string; reportedName: string },
  ): Promise<AgentLinkStartView> {
    const holder = this.holderOrThrow(input.holderAddress);
    const reportedName = input.reportedName.trim();
    if (!REPORTED_NAME.test(reportedName)) {
      throw new BadRequestException("Agent ID name must be 1–64 printable characters and must not contain @");
    }
    const cfg = await this.config();
    const live = await this.holderStatus(cfg, holder);
    if (!live.has) {
      await this.security.log(pid, "agent.link_rejected", { reason: "not_holder", holder, chainId: cfg.chainNumber });
      throw new ConflictException("Agent ID holder status is not verified for this address");
    }

    const nonce = this.randomNonce();
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + LINK_TTL_MS);
    const typedData = buildAgentLinkTypedData({
      chainId: cfg.chainNumber,
      verifyingContract: cfg.registry,
      holder,
      commitment: agentCommitment(pid, holder, nonce),
      nameHash: agentNameHash(reportedName),
      nonce,
      issuedAt,
      expiresAt,
    });

    const challenge = await this.prisma.agentLinkChallenge.create({
      data: {
        pid,
        chainId: cfg.chainId,
        chainNumber: cfg.chainNumber,
        agentContract: cfg.agentContract.toLowerCase(),
        holderAddress: holder,
        reportedName,
        nonce,
        typedData: typedData as unknown as Prisma.InputJsonValue,
        digest: agentLinkDigest(typedData),
        expiresAt,
      },
    });

    return {
      challengeId: challenge.id,
      chainId: cfg.chainNumber,
      agentContract: cfg.agentContract,
      registry: cfg.registry,
      holderAddress: holder,
      typedData,
      digest: challenge.digest,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Consume the proof. Signature verification supports EOA (ECDSA) and contract
   * accounts (ERC-1271/6492) through viem; an unsupported holder fails closed.
   */
  async finish(
    pid: string,
    input: { challengeId: string; signature: string; signatureRecovery?: string; registryTxHash?: string },
  ): Promise<AgentLinkView> {
    const challenge = await this.prisma.agentLinkChallenge.findFirst({
      where: { id: input.challengeId, pid },
    });
    if (!challenge) throw new NotFoundException("Agent link challenge not found");
    if (challenge.consumedAt || challenge.expiresAt.getTime() <= Date.now()) {
      throw new GoneException("Agent link challenge expired");
    }
    const consumed = await this.prisma.agentLinkChallenge.updateMany({
      where: { id: challenge.id, pid, consumedAt: null, expiresAt: { gt: new Date() } },
      data: { consumedAt: new Date() },
    });
    if (consumed.count === 0) throw new GoneException("Agent link challenge expired");

    const cfg = await this.config();
    const stored = challenge.typedData as unknown as StoredAgentLinkTypedData;
    this.assertChallengeBinding(stored, challenge, cfg);
    if (agentLinkDigest(stored) !== challenge.digest) {
      await this.security.log(pid, "agent.link_rejected", { reason: "digest_mismatch", challengeId: challenge.id });
      throw new UnauthorizedException("Agent ID proof does not match the issued challenge");
    }

    const client = this.client(cfg.rpcUrl);
    let signature: Hex;
    try {
      signature = agentProofSignature(input.signature, input.signatureRecovery);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : "Invalid signature");
    }
    let valid = false;
    try {
      valid = await client.verifyTypedData({
        address: challenge.holderAddress as Address,
        ...signingAgentLinkTypedData(stored),
        signature,
      });
    } catch {
      valid = false;
    }
    if (!valid) {
      await this.security.log(pid, "agent.link_rejected", { reason: "signature_invalid", challengeId: challenge.id });
      throw new UnauthorizedException("Agent ID ownership proof failed");
    }

    // Holder status is re-read after the signature: the link must be true now,
    // not only when the challenge was issued.
    const live = await this.holderStatus(cfg, challenge.holderAddress as Address);
    if (!live.has) {
      await this.security.log(pid, "agent.link_rejected", { reason: "holder_lost", challengeId: challenge.id });
      throw new ConflictException("Agent ID holder status is no longer valid");
    }
    await this.assertNoConflict(pid, challenge.holderAddress, challenge.agentContract);

    let link: AgentIdentityLink;
    try {
      link = await this.prisma.agentIdentityLink.create({
        data: {
          pid,
          chainId: cfg.chainId,
          chainNumber: challenge.chainNumber,
          agentContract: challenge.agentContract,
          holderAddress: challenge.holderAddress,
          reportedName: challenge.reportedName,
          commitment: stored.message.commitment,
          status: "proof_verified",
          holderVerifiedAt: new Date(),
          verifiedBlock: live.block,
        },
      });
    } catch (err) {
      if (isP2002(err)) throw new ConflictException("This identity or holder is already linked");
      throw err;
    }
    await this.security.log(pid, "agent.linked", {
      linkId: link.id,
      holder: link.holderAddress,
      chainId: cfg.chainNumber,
      registryTxHash: input.registryTxHash ?? null,
    });

    if (input.registryTxHash) {
      return this.checkRegistry(pid, link.id, input.registryTxHash).catch((err: unknown) => {
        // A pending hash is normal: the attachment stays proof_verified and the
        // UI can re-check. Definitive mismatches must surface, not be swallowed.
        if (err instanceof ConflictException && /pending/i.test(err.message)) return this.viewOf(link);
        throw err;
      });
    }
    return this.viewOf(link);
  }

  /** Re-check the on-chain commitment, e.g. after the holder tx confirms. */
  async checkRegistry(pid: string, linkId: string, txHash?: string): Promise<AgentLinkView> {
    const link = await this.prisma.agentIdentityLink.findFirst({ where: { id: linkId, pid } });
    if (!link) throw new NotFoundException("Agent link not found");
    if (link.status === "revoked") throw new ConflictException("Agent link is revoked");
    if (link.status === "active") return this.viewOf(link);
    const hash = txHash ?? link.registryTxHash;
    if (!hash) throw new BadRequestException("No registry transaction to verify");

    const cfg = await this.config();
    const evidence = await this.activationEvidence(cfg, link, hash as Hex);
    if (!evidence) {
      throw new ConflictException("Registry transaction is still pending confirmation");
    }
    const updated = await this.prisma.agentIdentityLink.updateMany({
      where: { id: link.id, pid, status: "proof_verified" },
      data: {
        status: "active",
        registryTxHash: hash.toLowerCase(),
        registryBlock: evidence.block,
        registryBlockHash: evidence.blockHash,
      },
    });
    if (updated.count === 0) {
      // Lost a race with another activation — the stored row is authoritative.
      return this.viewOf((await this.prisma.agentIdentityLink.findFirst({ where: { id: link.id, pid } })) ?? link);
    }
    return this.viewOf((await this.prisma.agentIdentityLink.findFirst({ where: { id: link.id, pid } })) ?? link);
  }

  async list(pid: string): Promise<AgentLinkView[]> {
    const links = await this.prisma.agentIdentityLink.findMany({
      where: { pid },
      orderBy: { createdAt: "desc" },
    });
    return links.map(link => this.viewOf(link));
  }

  /** Local revocation only: chain history (and any on-chain commitment) stays. */
  async unlink(pid: string, linkId: string): Promise<{ revoked: boolean }> {
    const result = await this.prisma.agentIdentityLink.updateMany({
      where: { id: linkId, pid, status: { not: "revoked" } },
      data: { status: "revoked", revokedAt: new Date() },
    });
    if (result.count === 0) throw new NotFoundException("Agent link not found");
    await this.security.log(pid, "agent.unlinked", { linkId });
    return { revoked: true };
  }

  // ---- internals -------------------------------------------------------

  private holderOrThrow(address: string): Address {
    const normalized = normalizeWalletAddress("evm", address);
    if (!normalized) throw new BadRequestException("Invalid EVM holder address");
    return normalized.toLowerCase() as Address;
  }

  /** The registered network must carry BOTH the official and our registry contract. */
  private async config(): Promise<AgentChainConfig> {
    const chains = await this.chains.activeChains();
    for (const chain of chains) {
      if (chain.namespace !== EIP155_NAMESPACE) continue;
      const agentContract = chain.contracts.find(c => c.type === AGENT_ID_CONTRACT)?.address;
      const registry = chain.contracts.find(c => c.type === AGENT_REGISTRY_CONTRACT)?.address;
      const chainNumber = Number(chain.reference);
      if (!agentContract || !registry || !Number.isInteger(chainNumber) || chainNumber <= 0) continue;
      return {
        chainId: chain.id,
        chainNumber,
        agentContract: agentContract as Address,
        registry: registry as Address,
        rpcUrl: this.chains.rpcUrlFor(chain),
      };
    }
    throw new ServiceUnavailableException("Agent ID integration is not configured on this network");
  }

  private client(rpcUrl: string): PublicClient {
    return createPublicClient({ transport: http(rpcUrl) });
  }

  private async holderStatus(
    cfg: AgentChainConfig,
    holder: Address,
  ): Promise<{ has: boolean; block: bigint }> {
    const client = this.client(cfg.rpcUrl);
    const block = await client.getBlockNumber({ cacheTime: 0 });
    const balance = await client.readContract({
      address: cfg.agentContract,
      abi: AGENT_ID_ABI,
      functionName: "balanceOf",
      args: [holder],
      blockNumber: block,
    });
    return { has: balance > 0n, block };
  }

  /** Fields the server must see unchanged; a rewritten row fails here first. */
  private assertChallengeBinding(
    stored: StoredAgentLinkTypedData,
    challenge: {
      holderAddress: string;
      agentContract: string;
      nonce: string;
      reportedName: string;
      chainNumber: number;
    },
    cfg: AgentChainConfig,
  ): void {
    const message = stored?.message;
    const domain = stored?.domain;
    const ok =
      !!message &&
      !!domain &&
      message.operation === "LINK" &&
      domain.chainId === challenge.chainNumber &&
      challenge.chainNumber === cfg.chainNumber &&
      domain.verifyingContract.toLowerCase() === cfg.registry.toLowerCase() &&
      message.holder.toLowerCase() === challenge.holderAddress.toLowerCase() &&
      message.nonce.toLowerCase() === challenge.nonce.toLowerCase() &&
      message.nameHash.toLowerCase() === agentNameHash(challenge.reportedName).toLowerCase() &&
      challenge.agentContract.toLowerCase() === cfg.agentContract.toLowerCase();
    if (!ok) throw new UnauthorizedException("Agent ID proof does not match the issued challenge");
  }

  private async assertNoConflict(pid: string, holder: string, agentContract: string): Promise<void> {
    const live = await this.prisma.agentIdentityLink.findMany({
      where: {
        status: { not: "revoked" },
        OR: [{ pid }, { holderAddress: holder, agentContract }],
      },
      select: { pid: true, holderAddress: true },
    });
    if (live.some(row => row.pid === pid)) {
      throw new ConflictException("This identity already has an active Agent ID link");
    }
    if (live.some(row => row.holderAddress.toLowerCase() === holder.toLowerCase())) {
      throw new ConflictException("This Agent ID holder is already linked to another identity");
    }
  }

  /** Registry receipt → confirmed event, or null while it is not final yet. */
  private async activationEvidence(
    cfg: AgentChainConfig,
    link: Pick<AgentIdentityLink, "holderAddress" | "commitment">,
    txHash: Hex,
  ): Promise<{ block: bigint; blockHash: string } | null> {
    const client = this.client(cfg.rpcUrl);
    // Not mined yet (or unknown) is pending, never proof.
    const receipt = await client.getTransactionReceipt({ hash: txHash }).catch(() => null);
    if (!receipt) return null;
    if (receipt.status !== "success") {
      throw new ConflictException("Registry transaction reverted");
    }
    const tip = await client.getBlockNumber({ cacheTime: 0 });
    if (tip - receipt.blockNumber + 1n < REGISTRY_CONFIRMATIONS) return null;

    const match = receipt.logs.some(log =>
      isRegistryLinkLog(log, {
        registry: cfg.registry,
        holder: link.holderAddress,
        commitment: link.commitment,
      }),
    );
    if (!match) {
      this.logger.warn(`registry tx ${txHash} carries no matching AgentLinked event`);
      throw new ConflictException("Registry transaction does not bind this link");
    }
    const block = await client.getBlock({ blockNumber: receipt.blockNumber });
    return { block: receipt.blockNumber, blockHash: block.hash };
  }

  private randomNonce(): Hex {
    return `0x${randomBytes(32).toString("hex")}`;
  }

  private viewOf(link: AgentIdentityLink): AgentLinkView {
    return {
      id: link.id,
      chainId: link.chainNumber,
      agentContract: link.agentContract,
      holderAddress: link.holderAddress,
      reportedName: link.reportedName,
      status: link.status,
      registryTxHash: link.registryTxHash,
      verifiedBlock: link.verifiedBlock?.toString() ?? null,
      createdAt: link.createdAt.toISOString(),
    };
  }
}
