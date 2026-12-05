import { BadRequestException, ConflictException, GoneException, NotFoundException, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import type { Address, Hex } from "viem";
import { ChainRegistryService } from "../../../../../src/integrations/chain/chain-registry.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { SecurityEventService } from "../../../../../src/shared/security/security-event.service";
import {
  agentCommitment,
  agentLinkDigest,
  agentNameHash,
  buildAgentLinkTypedData,
  isRegistryLinkLog,
  AGENT_LINKED_TOPIC,
  type StoredAgentLinkTypedData,
} from "../../../../../src/modules/identity/services/agent/agent-link";
import { AgentLinkService } from "../../../../../src/modules/identity/services/agent/agent-link.service";

jest.mock("viem", () => ({
  ...jest.requireActual("viem"),
  createPublicClient: jest.fn(),
}));

const { createPublicClient } = jest.requireMock("viem") as { createPublicClient: jest.Mock };

const PID = "ifal@pid";
const HOLDER = "0x1111111111111111111111111111111111111111" as Address;
const REGISTRY = "0x2222222222222222222222222222222222222222" as Address;
const AGENT_CONTRACT = "0x3333333333333333333333333333333333333333" as Address;
const NONCE = `0x${"ab".repeat(32)}` as Hex;
const SIGNATURE = `0x${"cd".repeat(65)}` as Hex;

/** A challenge exactly as `start` would have persisted it. */
function storedTypedData(): StoredAgentLinkTypedData {
  return buildAgentLinkTypedData({
    chainId: 56,
    verifyingContract: REGISTRY,
    holder: HOLDER,
    commitment: agentCommitment(PID, HOLDER, NONCE),
    nameHash: agentNameHash("ifal.ai"),
    nonce: NONCE,
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
  });
}

function challengeRow(overrides: Record<string, unknown> = {}) {
  const typedData = storedTypedData();
  return {
    id: "ch-1",
    pid: PID,
    chainId: "chain-1",
    chainNumber: 56,
    agentContract: AGENT_CONTRACT.toLowerCase(),
    holderAddress: HOLDER,
    reportedName: "ifal.ai",
    nonce: NONCE,
    typedData,
    digest: agentLinkDigest(typedData),
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    createdAt: new Date(),
    ...overrides,
  };
}

function setup(readHolder: bigint = 1n) {
  const prisma = {
    agentLinkChallenge: {
      create: jest.fn(async ({ data }: any) => ({ id: "ch-1", ...data })),
      findFirst: jest.fn(async () => challengeRow() as any),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    agentIdentityLink: {
      create: jest.fn(async ({ data }: any) => ({
        id: "link-1",
        createdAt: new Date(),
        revokedAt: null,
        registryTxHash: null,
        registryBlock: null,
        registryBlockHash: null,
        ...data,
      })),
      findMany: jest.fn(async () => [] as any),
      findFirst: jest.fn(async () => null as any),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const security = { log: jest.fn(async () => undefined) };
  const chains = {
    activeChains: jest.fn(async () => [
      {
        id: "chain-1",
        namespace: "eip155",
        reference: "56",
        name: "BNB Smart Chain",
        nativeSymbol: "BNB",
        decimals: 18,
        rpcUrls: ["http://rpc.invalid"],
        explorerUrl: null,
        logoUrl: null,
        isTestnet: false,
        contracts: [
          { type: "agent_id", address: AGENT_CONTRACT, versionLabel: null },
          { type: "agent_registry", address: REGISTRY, versionLabel: null },
        ],
      },
    ]),
    rpcUrlFor: jest.fn(() => "http://rpc.invalid"),
  };
  const client = {
    getBlockNumber: jest.fn(async () => 100n),
    readContract: jest.fn(async () => readHolder),
    verifyTypedData: jest.fn(async () => true),
    getTransactionReceipt: jest.fn(async () => null),
    getBlock: jest.fn(async () => ({ hash: `0x${"ef".repeat(32)}` })),
  };
  createPublicClient.mockReturnValue(client);
  const service = new AgentLinkService(
    prisma as unknown as PrismaService,
    security as unknown as SecurityEventService,
    chains as unknown as ChainRegistryService,
  );
  return { service, prisma, security, chains, client };
}

describe("agent link primitives", () => {
  it("binds the same input to one digest and any field to another", () => {
    const a = storedTypedData();
    expect(agentLinkDigest(a)).toBe(agentLinkDigest(structuredClone(a)));
    const b = { ...a, message: { ...a.message, holder: "0x9999999999999999999999999999999999999999" as Address } };
    expect(agentLinkDigest(b)).not.toBe(agentLinkDigest(a));
  });

  it("salts the commitment so it is not a reversible pid hash", () => {
    const one = agentCommitment(PID, HOLDER, NONCE);
    const other = agentCommitment(PID, HOLDER, `0x${"cd".repeat(32)}` as Hex);
    expect(one).not.toBe(other);
    expect(one.toLowerCase()).not.toContain("ifal");
    expect(agentCommitment(PID, HOLDER, NONCE)).toBe(one);
  });

  it("lowercases the reported name before hashing", () => {
    expect(agentNameHash(" Ifal.AI ")).toBe(agentNameHash("ifal.ai"));
  });

  it("matches a registry link log only for its own registry, holder and commitment", () => {
    const log = {
      address: REGISTRY,
      topics: [AGENT_LINKED_TOPIC, `0x${"0".repeat(24)}${HOLDER.slice(2)}`, agentCommitment(PID, HOLDER, NONCE)],
    } as { address: string; topics: string[] };
    const expectMatch = { registry: REGISTRY, holder: HOLDER, commitment: agentCommitment(PID, HOLDER, NONCE) };
    expect(isRegistryLinkLog(log, expectMatch)).toBe(true);
    expect(isRegistryLinkLog({ ...log, address: AGENT_CONTRACT }, expectMatch)).toBe(false);
    expect(isRegistryLinkLog(log, { ...expectMatch, holder: "0x4444444444444444444444444444444444444444" })).toBe(false);
    expect(isRegistryLinkLog({ ...log, topics: [AGENT_LINKED_TOPIC, log.topics[1]] }, expectMatch)).toBe(false);
  });
});

describe("AgentLinkService", () => {
  it("issues a challenge bound to the live holder status", async () => {
    const { service, prisma, client } = setup();
    const view = await service.start(PID, { holderAddress: HOLDER, reportedName: "ifal.ai" });

    expect(view.challengeId).toBe("ch-1");
    expect(view.chainId).toBe(56);
    expect(view.registry).toBe(REGISTRY);
    expect(view.holderAddress).toBe(HOLDER);
    expect(view.typedData.message.commitment).toBe(agentCommitment(PID, HOLDER, view.typedData.message.nonce));
    expect(client.readContract).toHaveBeenCalledWith(expect.objectContaining({ blockNumber: 100n }));
    expect(prisma.agentLinkChallenge.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ pid: PID, chainNumber: 56, digest: view.digest }),
    });
  });

  it("refuses to issue a challenge for a non-holder and records why", async () => {
    const { service, security, prisma } = setup(0n);
    await expect(service.start(PID, { holderAddress: HOLDER, reportedName: "ifal.ai" })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(security.log).toHaveBeenCalledWith(PID, "agent.link_rejected", expect.objectContaining({ reason: "not_holder" }));
    expect(prisma.agentLinkChallenge.create).not.toHaveBeenCalled();
  });

  it("rejects a reported name that could be mistaken for a PID", async () => {
    const { service } = setup();
    await expect(service.start(PID, { holderAddress: HOLDER, reportedName: "bad@pid" })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.start(PID, { holderAddress: HOLDER, reportedName: "two words.ai" })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("fails closed when no network carries both Agent ID contracts", async () => {
    const { service, chains } = setup();
    (chains.activeChains as jest.Mock).mockResolvedValue([
      {
        id: "chain-1",
        namespace: "eip155",
        reference: "56",
        contracts: [{ type: "agent_id", address: AGENT_CONTRACT, versionLabel: null }],
      },
    ]);
    await expect(service.start(PID, { holderAddress: HOLDER, reportedName: "ifal.ai" })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it("creates a proof_verified link for a valid signature", async () => {
    const { service, prisma, client } = setup();
    const view = await service.finish(PID, { challengeId: "ch-1", signature: SIGNATURE });

    expect(client.verifyTypedData).toHaveBeenCalledWith(
      expect.objectContaining({ address: HOLDER, signature: SIGNATURE, primaryType: "AgentLink" }),
    );
    expect(prisma.agentIdentityLink.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ pid: PID, status: "proof_verified", holderAddress: HOLDER, chainNumber: 56 }),
    });
    expect(view.status).toBe("proof_verified");
  });

  it("consumes the challenge atomically and refuses a replay", async () => {
    const { service, prisma } = setup();
    prisma.agentLinkChallenge.updateMany.mockResolvedValue({ count: 0 } as any);
    await expect(service.finish(PID, { challengeId: "ch-1", signature: SIGNATURE })).rejects.toBeInstanceOf(GoneException);
    expect(prisma.agentIdentityLink.create).not.toHaveBeenCalled();
  });

  it("refuses an expired challenge without consuming it", async () => {
    const { service, prisma } = setup();
    prisma.agentLinkChallenge.findFirst.mockResolvedValue(
      challengeRow({ expiresAt: new Date(Date.now() - 1000) }) as any,
    );
    await expect(service.finish(PID, { challengeId: "ch-1", signature: SIGNATURE })).rejects.toBeInstanceOf(GoneException);
    expect(prisma.agentLinkChallenge.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a signature that does not verify, or a row rewritten after issue", async () => {
    const failing = setup();
    failing.client.verifyTypedData.mockResolvedValue(false);
    await expect(failing.service.finish(PID, { challengeId: "ch-1", signature: SIGNATURE })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(failing.prisma.agentIdentityLink.create).not.toHaveBeenCalled();

    const tampered = setup();
    const row = challengeRow();
    tampered.prisma.agentLinkChallenge.findFirst.mockResolvedValue({
      ...row,
      typedData: { ...row.typedData, message: { ...row.typedData.message, holder: "0x9999999999999999999999999999999999999999" } },
    } as any);
    await expect(tampered.service.finish(PID, { challengeId: "ch-1", signature: SIGNATURE })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it("re-checks holder status after the signature", async () => {
    const { service, prisma, client } = setup(0n);
    await expect(service.finish(PID, { challengeId: "ch-1", signature: SIGNATURE })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(client.verifyTypedData).toHaveBeenCalled();
    expect(prisma.agentIdentityLink.create).not.toHaveBeenCalled();
  });

  it("refuses a holder already linked to another identity", async () => {
    const { service, prisma } = setup();
    prisma.agentIdentityLink.findMany.mockResolvedValue([{ pid: "other@pid", holderAddress: HOLDER }] as any);
    await expect(service.finish(PID, { challengeId: "ch-1", signature: SIGNATURE })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it("returns 404 for an unknown or foreign link", async () => {
    const { service, prisma } = setup();
    prisma.agentIdentityLink.updateMany.mockResolvedValue({ count: 0 } as any);
    await expect(service.unlink(PID, "0b6a1f36-1a1f-4b0e-9d2e-2b1f3c4d5e6f")).rejects.toBeInstanceOf(NotFoundException);
  });
});
