import { BadRequestException, NotFoundException } from "@nestjs/common";
import { IdentityService } from "../../../../../src/modules/identity/services/identity/identity.service";

function prismaMock() {
  const mocks: Record<string, unknown> = {
    identityCredential: {
      findFirst: jest.fn(async () => null),
      count: jest.fn(async () => 0),
      delete: jest.fn(async () => ({})),
    },
    wallet: {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async () => ({})),
    },
  };
  mocks.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(mocks));
  mocks.$executeRaw = jest.fn(async () => 1);
  return mocks as any;
}

function setup() {
  const prisma = prismaMock();
  const service = new IdentityService(prisma as never);
  return { service, prisma };
}

describe("IdentityService", () => {
  it("listCredentials selects providerCode so the wallet labels MetaMask, not \"EVM wallet\"", async () => {
    const { service, prisma } = setup();
    prisma.identityCredential.findMany = jest.fn(async () => []);

    await service.listCredentials("pid_01HASH");

    expect(prisma.identityCredential.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ providerCode: true }) }),
    );
  });

  it("unlinkCredential deletes only the credential row and never touches the wallet", async () => {
    const { service, prisma } = setup();
    prisma.identityCredential.findFirst.mockResolvedValue({ id: "cred-1" });
    prisma.identityCredential.count.mockResolvedValue(2);

    await service.unlinkCredential("pid_01HASH", "cred-1");

    expect(prisma.identityCredential.delete).toHaveBeenCalledWith({ where: { id: "cred-1" } });
    expect(prisma.wallet.findUnique).not.toHaveBeenCalled();
    expect(prisma.wallet.create).not.toHaveBeenCalled();
  });

  it("unlinkCredential rejects when it would remove the last credential", async () => {
    const { service, prisma } = setup();
    prisma.identityCredential.findFirst.mockResolvedValue({ id: "cred-1" });
    prisma.identityCredential.count.mockResolvedValue(1);

    await expect(service.unlinkCredential("pid_01HASH", "cred-1")).rejects.toThrow(BadRequestException);
    expect(prisma.identityCredential.delete).not.toHaveBeenCalled();
  });

  it("unlinkCredential rejects an unknown credential", async () => {
    const { service, prisma } = setup();

    await expect(service.unlinkCredential("pid_01HASH", "cred-missing")).rejects.toThrow(NotFoundException);
    expect(prisma.identityCredential.delete).not.toHaveBeenCalled();
  });

  it("unlink-then-relogin: removing Google (with another credential present) keeps the wallet (PRD §3)", async () => {
    const creds = new Map([
      ["cred-google", { id: "cred-google", pid: "pid_01HASH", provider: "google" }],
      ["cred-other", { id: "cred-other", pid: "pid_01HASH", provider: "discord" }],
    ]);
    const wallets = new Map([
      ["pid_01HASH", { id: "wallet-1", chain: "solana", address: "addr-1", status: "active" }],
    ]);
    const prisma: Record<string, any> = {
      identityCredential: {
        findFirst: jest.fn(async ({ where }: { where: { id: string; pid: string } }) =>
          [...creds.values()].find((c) => c.id === where.id && c.pid === where.pid) ?? null,
        ),
        count: jest.fn(async ({ where }: { where: { pid: string } }) =>
          [...creds.values()].filter((c) => c.pid === where.pid).length,
        ),
        delete: jest.fn(async ({ where }: { where: { id: string } }) => {
          creds.delete(where.id);
          return { id: where.id };
        }),
      },
      wallet: {
        findUnique: jest.fn(async ({ where }: { where: { pid: string } }) => wallets.get(where.pid) ?? null),
        create: jest.fn(async () => ({})),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
      $executeRaw: jest.fn(async () => 1),
    };
    const service = new IdentityService(prisma as never);

    await service.unlinkCredential("pid_01HASH", "cred-google");

    expect(creds.has("cred-google")).toBe(false);
    expect(creds.has("cred-other")).toBe(true);
    expect(await prisma.wallet.findUnique({ where: { pid: "pid_01HASH" } })).toEqual({
      id: "wallet-1",
      chain: "solana",
      address: "addr-1",
      status: "active",
    });
  });

  it("deleteAccount revokes all sessions, revokes MCP grants/refresh/codes/requests, and soft-deletes the identity", async () => {
    const updated: Array<Record<string, unknown>> = [];
    const prisma: Record<string, unknown> = {
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
      session: {
        updateMany: jest.fn(async ({ where, data }: { where: unknown; data: unknown }) => {
          updated.push({ op: "session.updateMany", where, data });
          return { count: 2 };
        }),
      },
      identity: {
        update: jest.fn(async ({ where, data }: { where: unknown; data: unknown }) => {
          updated.push({ op: "identity.update", where, data });
          return { pid: "pid_01HASH", ...(data as Record<string, unknown>) };
        }),
      },
      mcpOAuthGrant: {
        findMany: jest.fn(async () => [{ id: "grant-1" }, { id: "grant-2" }]),
        updateMany: jest.fn(async ({ where, data }: { where: unknown; data: unknown }) => {
          updated.push({ op: "mcpOAuthGrant.updateMany", where, data });
          return { count: 1 };
        }),
      },
      mcpOAuthRefreshToken: {
        updateMany: jest.fn(async ({ where, data }: { where: unknown; data: unknown }) => {
          updated.push({ op: "mcpOAuthRefreshToken.updateMany", where, data });
          return { count: 3 };
        }),
      },
      mcpOAuthCode: {
        updateMany: jest.fn(async ({ where, data }: { where: unknown; data: unknown }) => {
          updated.push({ op: "mcpOAuthCode.updateMany", where, data });
          return { count: 1 };
        }),
      },
      mcpOAuthRequest: {
        updateMany: jest.fn(async ({ where, data }: { where: unknown; data: unknown }) => {
          updated.push({ op: "mcpOAuthRequest.updateMany", where, data });
          return { count: 1 };
        }),
      },
      $executeRaw: jest.fn(async () => 1),
    };
    const service = new IdentityService(prisma as never);

    await service.deleteAccount("pid_01HASH");

    expect(updated.map((u) => u.op)).toEqual([
      "session.updateMany",
      "identity.update",
      "mcpOAuthGrant.updateMany",
      "mcpOAuthRefreshToken.updateMany",
      "mcpOAuthCode.updateMany",
      "mcpOAuthRequest.updateMany",
    ]);
    expect(updated[0]).toEqual(
      expect.objectContaining({ op: "session.updateMany", where: { device: { pid: "pid_01HASH" } }, data: { revokedAt: expect.any(Date) } }),
    );
    expect(updated[1]).toEqual(
      expect.objectContaining({
        op: "identity.update",
        where: { pid: "pid_01HASH" },
        data: expect.objectContaining({ status: "deleted", deletedAt: expect.any(Date) }),
      }),
    );
    expect(updated[2]).toEqual(
      expect.objectContaining({
        op: "mcpOAuthGrant.updateMany",
        where: { id: { in: ["grant-1", "grant-2"] }, status: "active" },
        data: { status: "revoked", revokedAt: expect.any(Date) },
      }),
    );
    expect(updated[3]).toEqual(
      expect.objectContaining({
        op: "mcpOAuthRefreshToken.updateMany",
        where: { grantId: { in: ["grant-1", "grant-2"] }, revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      }),
    );
    expect(updated[4]).toEqual(
      expect.objectContaining({
        op: "mcpOAuthCode.updateMany",
        where: { pid: "pid_01HASH", consumedAt: null },
        data: { consumedAt: expect.any(Date) },
      }),
    );
    expect(updated[5]).toEqual(
      expect.objectContaining({
        op: "mcpOAuthRequest.updateMany",
        where: { viewedPid: "pid_01HASH", status: "pending", consumedAt: null },
        data: { status: "denied", consumedAt: expect.any(Date) },
      }),
    );
  });
});
