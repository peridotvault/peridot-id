// Agent ID proof primitives (docs/plan/07-agent-integration.md S1).
//
// Pure functions only: no Nest, no DB, no RPC. The typed data is stored verbatim
// in AgentLinkChallenge and rebuilt here for verification, so the signature is
// always checked against exactly what the wallet was offered.
//
// The proof binds three things and nothing more: this PID (via an opaque
// commitment), the holder address, and a short deadline. It grants no spending
// authority and never becomes a login credential.
import { hashTypedData, keccak256, toEventSelector, toHex, type Address, type Hex } from "viem";

export const AGENT_LINK_DOMAIN_NAME = "PeridotID Agent Link";
export const AGENT_LINK_DOMAIN_VERSION = "1";

/** Domain + message shape the holder signs. Keep in sync with the stored JSON. */
export const AGENT_LINK_TYPES = {
  AgentLink: [
    { name: "operation", type: "string" },
    { name: "commitment", type: "bytes32" },
    { name: "holder", type: "address" },
    { name: "nameHash", type: "bytes32" },
    { name: "nonce", type: "bytes32" },
    { name: "issuedAt", type: "uint256" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

/** JSON-safe form persisted in `agent_link_challenges.typed_data`. */
export interface StoredAgentLinkTypedData {
  domain: { name: string; version: string; chainId: number; verifyingContract: Address };
  types: typeof AGENT_LINK_TYPES;
  primaryType: "AgentLink";
  message: {
    operation: "LINK";
    commitment: Hex;
    holder: Address;
    nameHash: Hex;
    nonce: Hex;
    /** unix seconds, decimal string — JSON has no bigint */
    issuedAt: string;
    expiresAt: string;
  };
}

export interface AgentLinkTypedDataInput {
  chainId: number;
  verifyingContract: Address;
  holder: Address;
  commitment: Hex;
  nameHash: Hex;
  nonce: Hex;
  issuedAt: Date;
  expiresAt: Date;
}

export function buildAgentLinkTypedData(input: AgentLinkTypedDataInput): StoredAgentLinkTypedData {
  return {
    domain: {
      name: AGENT_LINK_DOMAIN_NAME,
      version: AGENT_LINK_DOMAIN_VERSION,
      chainId: input.chainId,
      verifyingContract: input.verifyingContract,
    },
    types: AGENT_LINK_TYPES,
    primaryType: "AgentLink",
    message: {
      operation: "LINK",
      commitment: input.commitment,
      holder: input.holder,
      nameHash: input.nameHash,
      nonce: input.nonce,
      issuedAt: String(Math.floor(input.issuedAt.getTime() / 1000)),
      expiresAt: String(Math.floor(input.expiresAt.getTime() / 1000)),
    },
  };
}

/** Rebuild the exact EIP-712 payload (bigint timestamps) for signing/verifying. */
export function signingAgentLinkTypedData(stored: StoredAgentLinkTypedData) {
  return {
    domain: stored.domain,
    types: { AgentLink: [...AGENT_LINK_TYPES.AgentLink] },
    primaryType: "AgentLink" as const,
    message: {
      ...stored.message,
      issuedAt: BigInt(stored.message.issuedAt),
      expiresAt: BigInt(stored.message.expiresAt),
    },
  };
}

export function agentLinkDigest(stored: StoredAgentLinkTypedData): Hex {
  return hashTypedData(signingAgentLinkTypedData(stored));
}

/**
 * Opaque PID binding published on chain (and inside the signed message).
 * Salted with the challenge nonce so the public commitment is not a reversible
 * PID hash and two links never share a value.
 */
export function agentCommitment(pid: string, holder: string, nonce: Hex): Hex {
  return keccak256(toHex(`PID|AGENT|v1|${pid}|${holder.toLowerCase()}|${nonce}`));
}

/** Owner-reported name, lowercased. Never presented as a resolved name. */
export function agentNameHash(reportedName: string): Hex {
  return keccak256(toHex(reportedName.trim().toLowerCase()));
}

/**
 * Normalize the signature artifact to `0x || r || s || v`.
 *
 * Binance Developer Mode returns `signature` as 64 bytes of hex (no `0x`) with
 * the recovery id in a separate `signatureRecovery` byte (`"00"|"01"`), while a
 * browser wallet returns one 65-byte `0x…` blob. Both are accepted; a 64-byte
 * blob without its recovery byte cannot be verified and is rejected.
 */
export function agentProofSignature(signature: string, recovery?: string): Hex {
  const body = signature.replace(/^0x/i, "").toLowerCase();
  if (body.length === 130) return `0x${body}` as Hex;
  if (body.length !== 128) throw new Error("signature must be 64 or 65 bytes of hex");
  const v = (recovery ?? "").replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{2}$/.test(v)) throw new Error("signatureRecovery must be one byte (00 or 01)");
  return `0x${body}${v}` as Hex;
}

/** `AgentLinked(address,bytes32)` — kept derived from the signature, not a literal. */
export const AGENT_LINKED_TOPIC = toEventSelector("AgentLinked(address,bytes32)");

export interface RegistryLog {
  address: string;
  topics: readonly string[];
}

/**
 * True only for this registry, this holder and this commitment. The holder is an
 * indexed address topic, so its 20-byte suffix is compared instead of parsing.
 */
export function isRegistryLinkLog(
  log: RegistryLog,
  expect: { registry: string; holder: string; commitment: string },
): boolean {
  const [topic0, holderTopic, commitmentTopic] = log.topics;
  if (log.address.toLowerCase() !== expect.registry.toLowerCase()) return false;
  if (!topic0 || topic0.toLowerCase() !== AGENT_LINKED_TOPIC.toLowerCase()) return false;
  if (!holderTopic || !holderTopic.toLowerCase().endsWith(expect.holder.replace(/^0x/i, "").toLowerCase())) return false;
  return !!commitmentTopic && commitmentTopic.toLowerCase() === expect.commitment.toLowerCase();
}
