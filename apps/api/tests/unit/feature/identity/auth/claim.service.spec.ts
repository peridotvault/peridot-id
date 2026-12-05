import { BadRequestException, ConflictException, GoneException, UnauthorizedException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ClaimService, isUnverifiedEmailError, UNVERIFIED_EMAIL_CODE } from "../../../../../src/modules/identity/services/auth/claim.service";

const PROFILE = { id: "google-1", displayName: "New User", emails: [{ value: "new@example.com", verified: true }], photos: [{ value: "http://pic" }] };

function setup() {
  const prisma: Record<string, any> = {
    claimTicket: {
      create: jest.fn(async (args: { data: Record<string, unknown> }) => ({ id: "ct_x", ...args.data })),
      findUnique: jest.fn(async () => null),
      update: jest.fn(async () => ({})),
    },
    identity: {
      create: jest.fn(async (args: { data: { pid: string } }) => ({ ...args.data, status: "active" })),
      findUnique: jest.fn(async () => null),
      findFirst: jest.fn(async () => null),
    },
    profile: { create: jest.fn(async (args: { data: unknown }) => args.data) },
    identityCredential: {
      findUnique: jest.fn(async () => null),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async (args: { data: unknown }) => args.data),
    },
    bootstrapAdminLock: {
      create: jest.fn(async (args: { data: { id: string; pid: string } }) => args.data),
    },
  };
  prisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma));
  const security = { log: jest.fn(async () => undefined) };
  const config = { get: (_k: string, d?: string) => d ?? "" };
  const service = new ClaimService(prisma as never, security as never, config as never);
  return { service, prisma, security, config };
}

function liveTicket(overrides: Record<string, unknown> = {}) {
  return {
    id: "ct_x",
    provider: "google",
    providerUserId: "google-1",
    email: "new@example.com",
    displayName: "New User",
    avatarUrl: "http://pic",
    redirectTo: null,
    clientId: null,
    consumedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    ...overrides,
  };
}

describe("ClaimService", () => {
  it("mints a ticket from a verified Google profile", async () => {
    const { service, prisma } = setup();
    const id = await service.mint(PROFILE);

    expect(id).toMatch(/^ct_/);
    expect(prisma.claimTicket.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ provider: "google", providerUserId: "google-1", email: "new@example.com" }),
      }),
    );
  });

  it("tags the unverified-email mint rejection with a stable code, matched by predicate only (F2)", async () => {
    const { service, prisma } = setup();
    const err = await service
      .mint({ id: "google-2", emails: [{ value: "unverified@example.com", verified: false }] })
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({ code: UNVERIFIED_EMAIL_CODE });
    expect(String((err as BadRequestException).message)).toMatch(/not verified/);
    expect(isUnverifiedEmailError(err)).toBe(true);
    // A future mint() 400 without the code must NOT be mislabeled email_unverified.
    expect(isUnverifiedEmailError(new BadRequestException("Some new validation failure"))).toBe(false);
    expect(isUnverifiedEmailError(new UnauthorizedException("nope"))).toBe(false);
    expect(isUnverifiedEmailError(new Error("boom"))).toBe(false);
    expect(prisma.claimTicket.create).not.toHaveBeenCalled();
  });

  it("refuses to mint when the Google profile carries no email at all (M4)", async () => {
    const { service, prisma } = setup();
    await expect(service.mint({ id: "google-4", emails: [] })).rejects.toThrow(BadRequestException);
    await expect(service.mint({ id: "google-5" })).rejects.toThrow(BadRequestException);
    expect(prisma.claimTicket.create).not.toHaveBeenCalled();
  });

  it("reports status for a live ticket, null otherwise", async () => {
    const { service, prisma } = setup();
    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket());

    await expect(service.status("ct_x")).resolves.toMatchObject({ email: "new@example.com", displayName: "New User" });
    await expect(service.status(undefined)).resolves.toBeNull();

    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket({ consumedAt: new Date() }));
    await expect(service.status("ct_x")).resolves.toBeNull();

    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket({ expiresAt: new Date(Date.now() - 1000) }));
    await expect(service.status("ct_x")).resolves.toBeNull();
  });

  it("claims a fresh PID in one transaction and consumes the ticket", async () => {
    const { service, prisma, security } = setup();
    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket());

    const res = await service.claim("ct_x", "IFAL");

    expect(res).toMatchObject({ pid: "ifal@pid", redirectTo: null });
    expect(prisma.identity.create).toHaveBeenCalledWith({ data: { pid: "ifal@pid", status: "active", role: "user" } });
    expect(prisma.claimTicket.update).toHaveBeenCalledWith({ where: { id: "ct_x" }, data: { consumedAt: expect.any(Date) } });
    // Audit must join the claim transaction: the root client cannot see the
    // uncommitted identity row (P2003 + full rollback — see issue log).
    expect(security.log).toHaveBeenCalledWith("ifal@pid", "identity.claimed", { provider: "google" }, prisma);
  });

  it("grants admin to a bootstrap PID only when no admin exists yet (one-time)", async () => {
    const { service, prisma, config } = setup();
    config.get = (_k: string, d?: string) => (_k === "PID_BOOTSTRAP_ADMIN_PID" ? "ifal@pid, ops@pid" : (d ?? ""));
    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket());
    prisma.identity.findFirst.mockResolvedValue(null);
    await service.claim("ct_x", "IFAL");
    expect(prisma.identity.create).toHaveBeenCalledWith({ data: { pid: "ifal@pid", status: "active", role: "admin" } });
  });

  it("never escalates a bootstrap PID once an admin exists (re-login safe)", async () => {
    const { service, prisma, config } = setup();
    config.get = (_k: string, d?: string) => (_k === "PID_BOOTSTRAP_ADMIN_PID" ? "ifal@pid, ops@pid" : (d ?? ""));
    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket());
    // An admin already exists (e.g. from the earlier bootstrap) — the same
    // bootstrap PID claiming again (or re-logging in) stays a plain user.
    prisma.identity.findFirst.mockResolvedValue({ pid: "ops@pid" });
    await service.claim("ct_x", "IFAL");
    expect(prisma.identity.create).toHaveBeenCalledWith({ data: { pid: "ifal@pid", status: "active", role: "user" } });
  });

  it("rejects an invalid handle", async () => {
    const { service, prisma } = setup();
    await expect(service.claim("ct_x", "ab")).rejects.toThrow(BadRequestException);
    expect(prisma.identity.create).not.toHaveBeenCalled();
  });

  it("rejects a taken PID", async () => {
    const { service, prisma } = setup();
    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket());
    prisma.identity.findUnique.mockResolvedValue({ pid: "ifal@pid" });

    await expect(service.claim("ct_x", "ifal")).rejects.toThrow(ConflictException);
    await expect(service.claim("ct_x", "ifal")).rejects.toThrow("PID already taken");
  });

  it("rejects consumed or expired tickets with 410", async () => {
    const { service, prisma } = setup();
    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket({ consumedAt: new Date() }));
    await expect(service.claim("ct_x", "ifal")).rejects.toThrow(GoneException);

    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket({ expiresAt: new Date(Date.now() - 1000) }));
    await expect(service.claim("ct_x", "ifal")).rejects.toThrow("sign in again");
  });

  it("rejects an already-linked credential or email (case-insensitive)", async () => {
    const { service, prisma } = setup();
    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket());
    prisma.identityCredential.findUnique.mockResolvedValue({ id: "cred" });
    await expect(service.claim("ct_x", "ifal")).rejects.toThrow("already linked");

    prisma.identityCredential.findUnique.mockResolvedValue(null);
    prisma.identityCredential.findFirst.mockResolvedValue({ id: "cred-other" });
    await expect(service.claim("ct_x", "ifal")).rejects.toThrow("Email is already linked");
    // Same guard as findIdentityByEmail: case-variant emails 409, never slip
    // through to the global email index.
    expect(prisma.identityCredential.findFirst).toHaveBeenCalledWith({
      where: { email: { equals: "new@example.com", mode: "insensitive" } },
      select: { id: true },
    });
  });

  it("rejects a case-variant email owned by another account", async () => {
    const { service, prisma } = setup();
    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket({ email: "NEW@Example.COM" }));
    prisma.identityCredential.findFirst.mockResolvedValue({ id: "cred-other" });
    await expect(service.claim("ct_x", "ifal")).rejects.toThrow("Email is already linked");
    expect(prisma.identityCredential.findFirst).toHaveBeenCalledWith({
      where: { email: { equals: "NEW@Example.COM", mode: "insensitive" } },
      select: { id: true },
    });
  });

  it("carries the SSO targets through to the caller", async () => {
    const { service, prisma } = setup();
    prisma.claimTicket.findUnique.mockResolvedValue(
      liveTicket({ redirectTo: "https://live2dev.com/auth/callback", clientId: "pidapp_abc" }),
    );

    const res = await service.claim("ct_x", "ifal");
    expect(res).toMatchObject({ pid: "ifal@pid", redirectTo: "https://live2dev.com/auth/callback", clientId: "pidapp_abc" });
  });

  it("maps a concurrent-claim unique violation to 409, never 500 (ANT-233 F3)", async () => {
    const { service, prisma } = setup();
    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket());
    prisma.identityCredential.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" }),
    );
    await expect(service.claim("ct_x", "ifal")).rejects.toThrow(ConflictException);
    await expect(service.claim("ct_x", "ifal")).rejects.toThrow("just claimed");
  });

  it("loses the bootstrap race as a plain user when the lock is taken (ANT-233 F4)", async () => {
    const { service, prisma, config } = setup();
    config.get = (_k: string, d?: string) => (_k === "PID_BOOTSTRAP_ADMIN_PID" ? "ifal@pid" : (d ?? ""));
    prisma.claimTicket.findUnique.mockResolvedValue(liveTicket());
    prisma.identity.findFirst.mockResolvedValue(null);
    prisma.bootstrapAdminLock.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" }),
    );
    await service.claim("ct_x", "IFAL");
    expect(prisma.identity.create).toHaveBeenCalledWith({ data: { pid: "ifal@pid", status: "active", role: "user" } });
  });

  it("abandon consumes a live ticket and ignores the rest", async () => {
    const { service, prisma } = setup();
    prisma.claimTicket.updateMany = jest.fn(async () => ({ count: 1 }));

    await expect(service.abandon("ct_x")).resolves.toBeUndefined();
    expect(prisma.claimTicket.updateMany).toHaveBeenCalledWith({
      where: { id: "ct_x", consumedAt: null, expiresAt: { gt: expect.any(Date) } },
      data: { consumedAt: expect.any(Date) },
    });

    await expect(service.abandon(undefined)).resolves.toBeUndefined();
  });
});
