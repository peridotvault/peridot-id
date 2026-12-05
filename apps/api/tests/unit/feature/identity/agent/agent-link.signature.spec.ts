// Real-crypto check for the Agent ID proof (S0 in docs/plan/07-agent-integration.md).
//
// The service spec mocks `verifyTypedData`, so it proves ordering, not
// cryptography. This file signs the exact typed data the API issues with a real
// key and verifies the artifacts a wallet actually returns — including the
// Developer Mode shape (64 bytes of hex plus a separate recovery byte).
import { privateKeyToAccount } from "viem/accounts";
import { hashTypedData, verifyTypedData, type Address } from "viem";
import {
  AGENT_LINK_DOMAIN_NAME,
  AGENT_LINK_DOMAIN_VERSION,
  agentCommitment,
  agentLinkDigest,
  agentNameHash,
  agentProofSignature,
  buildAgentLinkTypedData,
  signingAgentLinkTypedData,
} from "../../../../../src/modules/identity/services/agent/agent-link";

const PID = "ifal@pid";
const AGENT_CONTRACT = "0x60b9262456de011f7d15a54cdd8c48baaa8b022f" as Address;

function challenge(holder: Address, chainId = 56) {
  return buildAgentLinkTypedData({
    chainId,
    verifyingContract: AGENT_CONTRACT,
    holder,
    commitment: agentCommitment(PID, holder, `0x${"ab".repeat(32)}`),
    nameHash: agentNameHash("ifal.ai"),
    nonce: `0x${"ab".repeat(32)}`,
    issuedAt: new Date("2026-12-02T00:00:00Z"),
    expiresAt: new Date("2026-12-02T00:05:00Z"),
  });
}

describe("Agent ID proof signature (real keys)", () => {
  const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
  const stored = challenge(account.address);

  it("issues the documented domain and binds it to the exact digest", () => {
    expect(stored.domain.name).toBe(AGENT_LINK_DOMAIN_NAME);
    expect(stored.domain.version).toBe(AGENT_LINK_DOMAIN_VERSION);
    expect(stored.domain.chainId).toBe(56);
    expect(agentLinkDigest(stored)).toBe(hashTypedData(signingAgentLinkTypedData(stored)));
  });

  it("verifies an EOA signature over the stored payload and rejects another holder", async () => {
    const signature = await account.signTypedData(signingAgentLinkTypedData(stored));
    await expect(
      verifyTypedData({ address: account.address, ...signingAgentLinkTypedData(stored), signature }),
    ).resolves.toBe(true);

    const other = privateKeyToAccount(`0x${"22".repeat(32)}`);
    await expect(
      verifyTypedData({ address: other.address, ...signingAgentLinkTypedData(stored), signature }),
    ).resolves.toBe(false);
  });

  it("accepts the Developer Mode artifact: 64 bytes of hex plus signatureRecovery", async () => {
    const signature = await account.signTypedData(signingAgentLinkTypedData(stored));
    const body = signature.slice(2, 130); // r || s
    const recovery = (parseInt(signature.slice(-2), 16) - 27).toString(16).padStart(2, "0");

    const normalized = agentProofSignature(body, recovery);
    expect(normalized).toHaveLength(132);
    await expect(
      verifyTypedData({ address: account.address, ...signingAgentLinkTypedData(stored), signature: normalized }),
    ).resolves.toBe(true);

    // A browser wallet's single 65-byte blob passes through unchanged.
    expect(agentProofSignature(signature)).toBe(signature);
  });

  it("fails closed when the recovery byte is missing or the message was altered", async () => {
    const signature = await account.signTypedData(signingAgentLinkTypedData(stored));
    const body = signature.slice(2, 130);
    expect(() => agentProofSignature(body)).toThrow("signatureRecovery");

    const altered = challenge(account.address, 97);
    await expect(
      verifyTypedData({ address: account.address, ...signingAgentLinkTypedData(altered), signature }),
    ).resolves.toBe(false);
  });
});
