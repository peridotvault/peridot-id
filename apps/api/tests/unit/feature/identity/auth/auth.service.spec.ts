import { ConflictException, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { accountRefreshCookieName, ACCESS_COOKIE } from "../../../../../src/shared/cookies";
import { AuthService, RefreshTokenPayload } from "../../../../../src/modules/identity/services/auth/auth.service";

function configMock(overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    JWT_ACCESS_SECRET: "access-secret-test",
    JWT_REFRESH_SECRET: "refresh-secret-test",
    ACCESS_TOKEN_TTL: "15m",
    REFRESH_TOKEN_TTL: "30d",
    COOKIE_SECURE: "false",
    COOKIE_DOMAIN: "localhost",
    COOKIE_SAMESITE: "lax",
    ...overrides,
  };
  return {
    get: jest.fn((key: string, def?: unknown) => values[key] ?? def),
    getOrThrow: jest.fn((key: string) => {
      if (!(key in values)) throw new Error(`Missing config: ${key}`);
      return values[key];
    }),
  };
}

interface StoredDevice {
  id: string;
  createdAt: Date;
  authMethod: string | null;
}

interface StoredSession {
  deviceId: string;
  scope: string | null;
  rotatedFrom: string | null;
  createdAt: Date;
  revokedAt: Date | null;
  expiresAt: Date;
}

function prismaMock() {
  const sessions = new Map<string, StoredSession>();
  const devices = new Map<string, StoredDevice>();
    const mocks: Record<string, unknown> = {
      identityCredential: {
        findUnique: jest.fn(async () => null),
        findFirst: jest.fn(async () => null),
        update: jest.fn(async (args: { data: { lastLoginAt: Date } }) => args.data),
        create: jest.fn(async (args: { data: unknown }) => args.data),
      },
      identity: {
        create: jest.fn(async (args: { data: { pid: string; status: string } }) => args.data),
        findUnique: jest.fn(async () => null),
      },
      profile: {
        create: jest.fn(async (args: { data: unknown }) => args.data),
        findUnique: jest.fn(async () => null),
      },
      device: {
        create: jest.fn(async (args: { data: { pid: string; userAgent: string | null; authMethod?: string | null } }) => {
          const device = { id: `device-${devices.size + 1}`, createdAt: new Date(), authMethod: args.data.authMethod ?? null, pid: args.data.pid };
          devices.set(device.id, device);
          return { ...device, ...args.data };
        }),
        update: jest.fn(async () => ({})),
      },
      session: {
        create: jest.fn(
          async (args: { data: { id: string; deviceId: string; scope?: string | null; expiresAt: Date; rotatedFrom: string | null } }) => {
            sessions.set(args.data.id, {
              deviceId: args.data.deviceId,
              scope: args.data.scope ?? null,
              rotatedFrom: args.data.rotatedFrom ?? null,
              createdAt: new Date(),
              revokedAt: null,
              expiresAt: args.data.expiresAt,
            });
            return args.data;
          },
        ),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
          const s = sessions.get(where.id);
          if (!s) return null;
          // live device reference: tests backdate createdAt to simulate family age
          const device = devices.get(s.deviceId) ?? { id: s.deviceId, createdAt: new Date(), authMethod: null };
          return { ...s, device };
        }),
        // Live stored reference (not a copy): tests backdate createdAt to
        // simulate a child born outside the rotation grace window.
        findFirst: jest.fn(
          async ({
            where,
          }: {
            where: { rotatedFrom?: string; revokedAt?: null; expiresAt?: { gt: Date }; createdAt?: { gt: Date } };
          }) => {
            for (const [id, s] of sessions.entries()) {
              if (where.rotatedFrom !== undefined && s.rotatedFrom !== where.rotatedFrom) continue;
              if (where.revokedAt === null && s.revokedAt !== null) continue;
              if (where.expiresAt && !(s.expiresAt > where.expiresAt.gt)) continue;
              if (where.createdAt && !(s.createdAt > where.createdAt.gt)) continue;
              const device = devices.get(s.deviceId) ?? { id: s.deviceId, createdAt: new Date(), authMethod: null };
              return Object.assign(s, { id, device });
            }
            return null;
          },
        ),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: { revokedAt: Date } }) => {
          const s = sessions.get(where.id);
          if (s) s.revokedAt = data.revokedAt;
          return s ?? null;
        }),
        updateMany: jest.fn(async ({ where, data }: { where: { id?: string; deviceId?: string; device?: { pid: string }; revokedAt?: null }; data: { revokedAt: Date } }) => {
          // Single session by id (Settings → per-session revoke) takes the exact
          // row; the device/pid filters below are the family/global paths.
          if (where.id) {
            const one = sessions.get(where.id);
            if (one) one.revokedAt = data.revokedAt;
            return { count: one ? 1 : 0 };
          }
          // Family-wide revocation (M2 fail-closed): revoke every session on the device.
          if (where.deviceId) {
            let count = 0;
            for (const s of sessions.values()) {
              if (s.deviceId === where.deviceId && !s.revokedAt) {
                s.revokedAt = data.revokedAt;
                count++;
              }
            }
            return { count };
          }
          // Global revoke (M6): every live session on every device owned by the pid.
          if (where.device?.pid) {
            let count = 0;
            for (const s of (sessions as Map<string, StoredSession & { deviceId: string }>).values()) {
              const device = devices.get(s.deviceId);
              if (device && (device as StoredDevice & { pid: string }).pid === where.device.pid && !s.revokedAt) {
                s.revokedAt = data.revokedAt;
                count++;
              }
            }
            return { count };
          }
          const s = where.id ? sessions.get(where.id) : undefined;
          if (s) s.revokedAt = data.revokedAt;
          return { count: s ? 1 : 0 };
        }),
        findMany: jest.fn(async ({ where }: { where: { device: { pid: string } } }) =>
          [...sessions.entries()]
            .filter(([, s]) => s.revokedAt === null && s.expiresAt > new Date())
            .map(([id, s]) => ({
              id,
              deviceId: s.deviceId,
              scope: s.scope,
              revokedAt: s.revokedAt,
              expiresAt: s.expiresAt,
              createdAt: new Date(),
              device: {
                id: s.deviceId,
                pid: where.device.pid,
                userAgent: "test-agent",
                lastSeenAt: new Date(),
                createdAt: new Date(),
              },
            })),
        ),
      },
    };
    mocks.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(mocks));
    mocks.$executeRaw = jest.fn(async () => 1);
    return mocks as any;
  }

function resMock() {
  return { cookie: jest.fn(), clearCookie: jest.fn() };
}

function setup(overrides: Record<string, unknown> = {}) {
  const prisma = prismaMock();
  const jwt = new JwtService({});
  const config = configMock(overrides);
  const security = { log: jest.fn(async () => undefined) };
  const service = new AuthService(prisma as never, jwt, config as never, security as never);
  return { service, prisma, config, res: resMock(), security };
}

function reqWithToken(token: string) {
  return { cookies: { pid_refresh: token }, headers: { "user-agent": "test-agent" } } as never;
}

describe("AuthService", () => {
  it("findGoogleIdentity returns null for an unknown credential (claim flow takes over)", async () => {
    const { service, prisma } = setup();

    await expect(service.findGoogleIdentity("google-new")).resolves.toBeNull();
    expect(prisma.identity.create).not.toHaveBeenCalled();
    expect(prisma.identityCredential.create).not.toHaveBeenCalled();
  });

  it("reports PID availability", async () => {
    const { service, prisma } = setup();
    await expect(service.isPidAvailable("ifal")).resolves.toEqual({ available: true, pid: "ifal@pid" });
    (prisma.identity.findUnique as jest.Mock).mockResolvedValue({ pid: "ifal@pid" });
    await expect(service.isPidAvailable("ifal")).resolves.toEqual({ available: false, pid: null });
    await expect(service.isPidAvailable("ab")).resolves.toEqual({ available: false, pid: null });
  });

  it("login with existing credential reuses the identity and bumps lastLoginAt", async () => {
    const { service, prisma } = setup();
    prisma.identityCredential.findUnique.mockResolvedValue({
      identity: { pid: "ifal@pid", status: "active" },
    });

    const identity = await service.findGoogleIdentity("google-1");

    expect(identity).toMatchObject({ pid: "ifal@pid" });
    expect(prisma.identityCredential.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ lastLoginAt: expect.any(Date) }) }),
    );
    expect(prisma.identity.create).not.toHaveBeenCalled();
  });

  it("returns the existing identity without an email-collision check on returning login", async () => {
    const { service, prisma } = setup();
    prisma.identityCredential.findUnique.mockResolvedValue({
      identity: { pid: "ifal@pid", status: "active" },
    });

    await service.findGoogleIdentity("google-1");

    expect(prisma.identityCredential.findFirst).not.toHaveBeenCalled();
  });

  it("findIdentityByEmail reconciles the same email across providers", async () => {
    const { service, prisma } = setup();
    prisma.identityCredential.findFirst.mockResolvedValue({
      id: "cred-google",
      identity: { pid: "ifal@pid", status: "active" },
    });

    const identity = await service.findIdentityByEmail("ifal@gmail.com");

    expect(identity).toMatchObject({ pid: "ifal@pid" });
    expect(prisma.identityCredential.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: { equals: "ifal@gmail.com", mode: "insensitive" } } }),
    );
    expect(prisma.identityCredential.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ lastLoginAt: expect.any(Date) }) }),
    );
  });

  it("findIdentityByEmail returns null when no credential owns the email", async () => {
    const { service, prisma } = setup();
    prisma.identityCredential.findFirst.mockResolvedValue(null);

    await expect(service.findIdentityByEmail("nobody@gmail.com")).resolves.toBeNull();
    expect(prisma.identityCredential.update).not.toHaveBeenCalled();
  });

  it("issueSession creates a session row and sets the active + per-identity cookies", async () => {
    const { service, prisma, res } = setup();
    const tokens = await service.issueSession(res as never, "identity-1", "test-agent");

    expect(tokens.accessToken).toBeTruthy();
    expect(tokens.refreshToken).toBeTruthy();
    expect(prisma.session.create).toHaveBeenCalled();
    const names = (res.cookie as jest.Mock).mock.calls.map(([n]) => n);
    expect(names).toEqual(["pid_access", "pid_refresh", accountRefreshCookieName("identity-1")]);
  });

  it("mints issuer + per-class audience on session tokens (ANT-227 item 1)", async () => {
    const { service, res } = setup();
    const tokens = await service.issueSession(res as never, "identity-1", "test-agent");
    expect(jwtPayload(tokens.accessToken)).toMatchObject({ iss: "peridot-id", aud: "pid-session", type: "access" });
    expect(jwtPayload(tokens.refreshToken)).toMatchObject({ iss: "peridot-id", aud: "pid-refresh", type: "refresh" });

    const app = await service.issueAppAccessToken("owner@pid", "pidapp_x");
    expect(jwtPayload(app.accessToken)).toMatchObject({ iss: "peridot-id", aud: "pid-app", type: "access" });
    expect(jwtPayload(app.accessToken)).not.toHaveProperty("scope");
  });

  it("embeds the fiat:transfer scope claim on scoped machine tokens (ANT-286b)", async () => {
    const { service } = setup();
    const scoped = await service.issueAppAccessToken("owner@pid", "pidapp_x", "fiat:transfer");
    expect(jwtPayload(scoped.accessToken)).toMatchObject({ app: "pidapp_x", scope: "fiat:transfer" });
  });

  it("rejects novel scopes service-side even if DTO validation is bypassed (Tobias residual #4)", async () => {
    const { service } = setup();
    await expect(service.issueAppAccessToken("owner@pid", "pidapp_x", "other")).rejects.toThrow("scope must be");
  });

  it("rejects a refresh token minted for another audience (cross-class confusion)", async () => {
    const { service, res } = setup();
    const jwt = new JwtService({});
    // Right secret, right subject — but the session audience, not the refresh one.
    const confused = await jwt.signAsync(
      { sub: "victim", jti: "does-not-exist", type: "refresh" },
      { secret: "refresh-secret-test", expiresIn: "30d", issuer: "peridot-id", audience: "pid-session" },
    );
    await expect(service.rotateSession(reqWithToken(confused), res as never)).rejects.toThrow(UnauthorizedException);
  });

  it("rotateSession revokes the old token and issues a new one", async () => {
    const { service, prisma, res } = setup();
    const first = await service.issueSession(res as never, "identity-1", "test-agent");
    const oldJti = jwtPayload(first.refreshToken).jti;

    await service.rotateSession(reqWithToken(first.refreshToken), res as never);

    const old = (await prisma.session.findUnique({ where: { id: oldJti } })) as StoredSession;
    expect(old.revokedAt).toBeInstanceOf(Date);
  });

  it("replay of a revoked token revokes the whole device family, logs anomaly, forces fresh login (M2)", async () => {
    const { service, res, security } = setup();
    const first = await service.issueSession(res as never, "identity-1", "test-agent");
    const oldJti = jwtPayload(first.refreshToken).jti;
    await service.rotateSession(reqWithToken(first.refreshToken), res as never);

    // Attacker (or stale tab) replays the superseded token: fail closed.
    const err = await service.rotateSession(reqWithToken(first.refreshToken), res as never).catch((e) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect(String(err.message)).toMatch(/compromised|sign in again/i);

    // Anomaly logged with device + token identity for SOC review.
    expect(security.log).toHaveBeenCalledWith(
      "identity-1",
      "refresh.reuse_detected",
      expect.objectContaining({ jti: oldJti }),
    );
    // F4: race-vs-theft triage fields — replay latency + request UA.
    expect(security.log).toHaveBeenCalledWith(
      "identity-1",
      "refresh.reuse_detected",
      expect.objectContaining({ revokedAgoMs: expect.any(Number), userAgent: expect.any(String) }),
    );
    // The winner's session died with the family: no live sessions remain.
    const sessions = await service.listSessions("identity-1", null);
    expect(sessions).toHaveLength(0);
  });

  it("replay mints no tokens and a second replay still fails closed (M2)", async () => {
    const { service, res, security } = setup();
    const first = await service.issueSession(res as never, "identity-1", "test-agent");
    await service.rotateSession(reqWithToken(first.refreshToken), res as never);

    const cookiesBefore = (res.cookie as jest.Mock).mock.calls.length;
    const err = await service.rotateSession(reqWithToken(first.refreshToken), res as never).catch((e) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    // No Set-Cookie on the fail-closed path: nothing new was issued.
    expect((res.cookie as jest.Mock).mock.calls.length).toBe(cookiesBefore);
    expect(security.log).toHaveBeenCalledWith("identity-1", "refresh.reuse_detected", expect.anything());
  });

  it("pins HS256 for refresh verification (an HS512 token with the same secret is rejected)", async () => {
    const { service, res } = setup();
    const { sign } = await import("jsonwebtoken");
    const forged = sign(
      { sub: "ifal@pid", jti: "jti-x", type: "refresh" },
      "refresh-secret-test",
      { issuer: "peridot-id", audience: "pid-refresh", algorithm: "HS512", expiresIn: "1h" },
    );
    await expect(service.rotateSession(reqWithToken(forged), res as never)).rejects.toThrow("Invalid refresh token");
  });

  it("rejects a forged refresh token", async () => {
    const { service, res } = setup();
    const jwt = new JwtService({});
    const forged = await jwt.signAsync(
      { sub: "victim", jti: "does-not-exist", type: "refresh" },
      { secret: "refresh-secret-test", expiresIn: "30d" },
    );

    await expect(service.rotateSession(reqWithToken(forged), res as never)).rejects.toThrow(UnauthorizedException);
  });

  it("listSessions marks only the current refresh jti as current", async () => {
    const { service, res } = setup();
    const tokens = await service.issueSession(res as never, "identity-1", "test-agent");
    const currentJti = jwtPayload(tokens.refreshToken).jti;

    const sessions = await service.listSessions("identity-1", currentJti);

    expect(sessions).toHaveLength(1);
    expect(sessions[0].isCurrent).toBe(true);
    expect(sessions[0].id).toBe(currentJti);
  });

  it("revokeOtherSessions keeps the current session and revokes the rest", async () => {
    const { service, prisma, res } = setup();
    const tokens = await service.issueSession(res as never, "identity-1", "test-agent");
    const currentJti = jwtPayload(tokens.refreshToken).jti;

    await service.revokeOtherSessions("identity-1", currentJti);

    expect(prisma.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ device: { pid: "identity-1" }, id: { not: currentJti } }),
        data: { revokedAt: expect.any(Date) },
      }),
    );
  });

  it("currentSessionJti returns null for a bad token", async () => {
    const { service } = setup();
    expect(await service.currentSessionJti(undefined)).toBeNull();
    expect(await service.currentSessionJti("not-a-jwt")).toBeNull();
  });

  it("records the login method on the device", async () => {
    const { service, prisma, res } = setup();
    await service.issueSession(res as never, "identity-1", "test-agent", undefined, "passkey");
    expect(prisma.device.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authMethod: "passkey" }) }),
    );
  });

  it("rejects rotation past the 365-day google family cap with step_up_required", async () => {
    const { service, prisma, res } = setup();
    const first = await service.issueSession(res as never, "identity-1", "test-agent", undefined, "google");
    const oldJti = jwtPayload(first.refreshToken).jti;
    const stored = (await prisma.session.findUnique({ where: { id: oldJti } })) as unknown as {
      device: { createdAt: Date };
    };
    stored.device.createdAt = new Date(Date.now() - 366 * 24 * 60 * 60 * 1000);

    const err = await service.rotateSession(reqWithToken(first.refreshToken), res as never).catch((e) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect(err.getResponse()).toMatchObject({ code: "step_up_required" });
  });

  it("lets google families rotate inside 365 days", async () => {
    const { service, prisma, res } = setup();
    const first = await service.issueSession(res as never, "identity-1", "test-agent", undefined, "google");
    const oldJti = jwtPayload(first.refreshToken).jti;
    const stored = (await prisma.session.findUnique({ where: { id: oldJti } })) as unknown as {
      device: { createdAt: Date };
    };
    stored.device.createdAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);

    await service.rotateSession(reqWithToken(first.refreshToken), res as never);
  });

  it("uses the hardcoded 365d google family cap (ANT-184: no env override)", async () => {
    // 8 days < 365d cap → rotation succeeds even when a stale env override is present.
    const { service, prisma, res } = setup({ GOOGLE_FAMILY_MAX_AGE: "7d" });
    const first = await service.issueSession(res as never, "identity-1", "test-agent", undefined, "google");
    const oldJti = jwtPayload(first.refreshToken).jti;
    const stored = (await prisma.session.findUnique({ where: { id: oldJti } })) as unknown as {
      device: { createdAt: Date };
    };
    stored.device.createdAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);

    await service.rotateSession(reqWithToken(first.refreshToken), res as never);
  });

  it("step-ups past the hardcoded 365d cap", async () => {
    const { service, prisma, res } = setup();
    const first = await service.issueSession(res as never, "identity-1", "test-agent", undefined, "google");
    const oldJti = jwtPayload(first.refreshToken).jti;
    const stored = (await prisma.session.findUnique({ where: { id: oldJti } })) as unknown as {
      device: { createdAt: Date };
    };
    stored.device.createdAt = new Date(Date.now() - 366 * 24 * 60 * 60 * 1000);

    const err = await service.rotateSession(reqWithToken(first.refreshToken), res as never).catch((e) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect(err.getResponse()).toMatchObject({ code: "step_up_required" });
  });

  it("treats pre-existing (method-less) devices as google families", async () => {
    const { service, prisma, res } = setup();
    const first = await service.issueSession(res as never, "identity-1", "test-agent");
    const oldJti = jwtPayload(first.refreshToken).jti;
    const stored = (await prisma.session.findUnique({ where: { id: oldJti } })) as unknown as {
      device: { createdAt: Date };
    };
    stored.device.createdAt = new Date(Date.now() - 366 * 24 * 60 * 60 * 1000);

    await expect(service.rotateSession(reqWithToken(first.refreshToken), res as never)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("lets passkey families rotate inside a year but not past 365 days", async () => {
    const { service, prisma, res } = setup();
    const first = await service.issueSession(res as never, "identity-1", "test-agent", undefined, "passkey");
    const oldJti = jwtPayload(first.refreshToken).jti;
    const stored = (await prisma.session.findUnique({ where: { id: oldJti } })) as unknown as {
      device: { createdAt: Date };
    };
    stored.device.createdAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await service.rotateSession(reqWithToken(first.refreshToken), res as never);

    const refreshCalls = (res.cookie as jest.Mock).mock.calls.filter(([name]) => name === "pid_refresh");
    const fresh = refreshCalls[refreshCalls.length - 1][1] as string;
    stored.device.createdAt = new Date(Date.now() - 366 * 24 * 60 * 60 * 1000);
    const err = await service.rotateSession(reqWithToken(fresh), res as never).catch((e) => e);
    expect(err).toBeInstanceOf(UnauthorizedException);
    expect(err.getResponse()).toMatchObject({ code: "step_up_required" });
  });
});

describe("AuthService app sessions (per-first-party logout isolation)", () => {
  const A = "ifal@pid";

  it("grantAppSession issues scoped cookies and never touches the wallet's unscoped ones", async () => {
    const { service, res } = setup();
    await service.grantAppSession(res as never, A, "web", "ua");
    const names = (res.cookie as jest.Mock).mock.calls.map(([n]) => n);
    expect(names).toContain("pid_access_web");
    expect(names).toContain("pid_refresh_web");
    expect(names).not.toContain("pid_access");
    expect(names).not.toContain("pid_refresh");
  });

  it("grantApprovalSession signs another signed-in identity in an access-only scope", async () => {
    const { service, res } = setup();
    const a = await service.issueSession(resMock() as never, A, "ua");
    const res2 = resMock();

    await service.grantApprovalSession(res2 as never, A, "approval", {
      [accountRefreshCookieName(A)]: a.refreshToken,
    });

    const names = (res2.cookie as jest.Mock).mock.calls.map(([n]) => n);
    expect(names).toContain("pid_access_approval");
    // No refresh row/cookie: the approval scope dies with its access token.
    expect(names).not.toContain("pid_refresh_approval");
    const access = (res2.cookie as jest.Mock).mock.calls.find(([n]) => n === "pid_access_approval")![1] as string;
    const payload = JSON.parse(Buffer.from(access.split(".")[1], "base64url").toString()) as { sub: string };
    expect(payload.sub).toBe(A);
  });

  it("grantApprovalSession refuses an identity this browser holds no session for", async () => {
    const { service, res } = setup();
    await expect(
      service.grantApprovalSession(res as never, "nobody@pid", "approval", {}),
    ).rejects.toThrow(UnauthorizedException);
  });

  it("issueSession rejects a scope outside SCOPE_RE (fail-closed for future callers)", async () => {
    const { service, res } = setup();
    await expect(service.issueSession(res as never, A, "ua", undefined, undefined, "_evil")).rejects.toThrow(
      "invalid scope",
    );
  });

  it("scoped logout clears only the app session, never the wallet's", async () => {
    const { service, res } = setup();
    const wallet = await service.issueSession(res as never, A, "ua");
    await service.grantAppSession(res as never, A, "web", "ua");
    const appRefresh = (res.cookie as jest.Mock).mock.calls.filter(([n]) => n === "pid_refresh_web").pop()[1] as string;

    const res2 = resMock();
    const req = { cookies: { pid_refresh: wallet.refreshToken, pid_refresh_web: appRefresh } } as never;
    await service.logout(req, res2 as never, "web");

    const cleared = (res2.clearCookie as jest.Mock).mock.calls.map(([n]) => n);
    expect(cleared).toContain("pid_access_web");
    expect(cleared).toContain("pid_refresh_web");
    expect(cleared).not.toContain("pid_access");
    expect(cleared).not.toContain("pid_refresh");

    // The wallet session survives the app's logout.
    const still = await service.listAccounts({ cookies: { pid_refresh: wallet.refreshToken } } as never);
    expect(still.map((x) => x.pid)).toEqual([A]);
  });

  it("wallet logout leaves the app's scoped session live", async () => {
    const { service, res } = setup();
    const wallet = await service.issueSession(res as never, A, "ua");
    await service.grantAppSession(res as never, A, "web", "ua");
    const appRefresh = (res.cookie as jest.Mock).mock.calls.filter(([n]) => n === "pid_refresh_web").pop()[1] as string;

    await service.logout(
      { cookies: { pid_refresh: wallet.refreshToken }, headers: {} } as never,
      resMock() as never,
      null,
    );

    // The app's refresh token still resolves to a live session.
    const accounts = await service.listAccounts({
      cookies: { pid_refresh: appRefresh, pid_refresh_web: appRefresh },
    } as never);
    expect(accounts.map((x) => x.pid)).toContain(A);
  });

  it("a relying-party origin can never log the wallet out (unscoped logout is first-party only)", async () => {
    const { service, res } = setup();
    const wallet = await service.issueSession(res as never, A, "ua");

    const rpRes = resMock();
    await service.logout(
      { cookies: { pid_refresh: wallet.refreshToken }, headers: { origin: "https://game.example" } } as never,
      rpRes as never,
      null,
    );

    // Nothing cleared, nothing revoked: the wallet session stays live.
    expect(rpRes.clearCookie).not.toHaveBeenCalled();
    const accounts = await service.listAccounts({ cookies: { pid_refresh: wallet.refreshToken } } as never);
    expect(accounts.map((x) => x.pid)).toEqual([A]);
  });

  it("the wallet origin still signs out (unscoped)", async () => {
    const { service, res } = setup({ WALLET_URL: "https://peridot.id" });
    const wallet = await service.issueSession(res as never, A, "ua");

    const walletRes = resMock();
    await service.logout(
      { cookies: { pid_refresh: wallet.refreshToken }, headers: { origin: "https://peridot.id" } } as never,
      walletRes as never,
      null,
    );

    const cleared = (walletRes.clearCookie as jest.Mock).mock.calls.map(([n]) => n);
    expect(cleared).toContain("pid_refresh");
    const accounts = await service.listAccounts({ cookies: { pid_refresh: wallet.refreshToken } } as never);
    expect(accounts).toEqual([]);
  });

  it("labels app sessions with their scope and revokes just that one", async () => {
    const { service, res } = setup();
    await service.issueSession(res as never, A, "ua");
    await service.grantAppSession(res as never, A, "dashboard", "ua");

    const list = await service.listSessions(A, null);
    expect(list.map((s) => String(s.scope)).sort()).toEqual(["dashboard", "null"]);

    const appSession = list.find((s) => s.scope === "dashboard")!;
    await expect(service.revokeSession(A, appSession.id)).resolves.toEqual({ scope: "dashboard" });
    const after = await service.listSessions(A, null);
    expect(after.map((s) => s.scope)).toEqual([null]);
  });
});

describe("AuthService global revoke (M6: log out everywhere)", () => {
  const A = "ifal@pid";

  it("revokeAllSessions revokes every session on every device owned by the pid", async () => {
    const { service, prisma, res } = setup();
    // Two sessions on two devices (separate logins), plus a scoped app session.
    const first = await service.issueSession(res as never, A, "ua");
    const second = await service.issueSession(res as never, A, "other-ua");
    await service.grantAppSession(res as never, A, "web", "ua");
    const appRefresh = (res.cookie as jest.Mock).mock.calls.filter(([n]) => n === "pid_refresh_web").pop()[1] as string;

    const { revoked } = await service.revokeAllSessions(A);
    expect(revoked).toBe(3);
    expect(prisma.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ device: { pid: A } }) }),
    );

    // Every refresh token is now dead — no live accounts, no rotation.
    const accounts = await service.listAccounts({
      cookies: {
        pid_refresh: second.refreshToken,
        [accountRefreshCookieName(A)]: first.refreshToken,
        pid_refresh_web: appRefresh,
      },
    } as never);
    expect(accounts).toEqual([]);
    await expect(service.rotateSession(reqWithToken(second.refreshToken), res as never)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("revokeAllSessions is scoped to the pid and a no-op when nothing is live", async () => {
    const { service, res } = setup();
    const B = "kupuakz@pid";
    const b = await service.issueSession(res as never, B, "ua");
    await expect(service.revokeAllSessions(A)).resolves.toEqual({ revoked: 0 });
    // B's session survives A's global revoke.
    const accounts = await service.listAccounts({ cookies: { pid_refresh: b.refreshToken } } as never);
    expect(accounts.map((x) => x.pid)).toEqual([B]);
  });
});

function jwtPayload(token: string): RefreshTokenPayload {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()) as RefreshTokenPayload;
}

describe("AuthService account switcher", () => {
  const A = "ifal@pid";
  const B = "kupuakz@pid";

  it("issueSession records a per-identity refresh cookie", async () => {
    const { service, res } = setup();
    await service.issueSession(res as never, A, "ua");
    const names = (res.cookie as jest.Mock).mock.calls.map(([n]) => n);
    expect(names).toContain(accountRefreshCookieName(A));
  });

  it("lists linked identities with the active one first", async () => {
    const { service, res } = setup();
    const a = await service.issueSession(res as never, A, "ua");
    const b = await service.issueSession(res as never, B, "ua");
    const req = {
      cookies: {
        pid_refresh: b.refreshToken,
        [accountRefreshCookieName(A)]: a.refreshToken,
        [accountRefreshCookieName(B)]: b.refreshToken,
      },
    } as never;

    const accounts = await service.listAccounts(req);

    expect(accounts.map((x) => x.pid)).toEqual([B, A]);
    expect(accounts[0].isActive).toBe(true);
    expect(accounts[1].isActive).toBe(false);
  });

  it("switches the active cookies from the target identity's own refresh cookie", async () => {
    const { service, res } = setup();
    const a = await service.issueSession(res as never, A, "ua", undefined, "google");
    const req = { cookies: { pid_refresh: a.refreshToken, [accountRefreshCookieName(A)]: a.refreshToken } } as never;

    await service.switchAccount(req, res as never, A);

    const activeRefresh = (res.cookie as jest.Mock).mock.calls.filter(([n]) => n === "pid_refresh").pop()[1];
    expect(activeRefresh).toBe(a.refreshToken);
  });

  it("refuses to switch a legacy session with no recorded method (never guesses google)", async () => {
    const { service, res } = setup();
    const a = await service.issueSession(res as never, A, "ua");
    const req = { cookies: { pid_refresh: a.refreshToken, [accountRefreshCookieName(A)]: a.refreshToken } } as never;

    await expect(service.switchAccount(req, res as never, A)).rejects.toThrow(/no login method/);
  });

  it("keeps the identity's login method on the switched access token (consent mints from it)", async () => {
    const { service, res } = setup();
    const a = await service.issueSession(res as never, A, "ua", undefined, "passkey");
    const req = { cookies: { pid_refresh: a.refreshToken, [accountRefreshCookieName(A)]: a.refreshToken } } as never;

    await service.switchAccount(req, res as never, A);

    const access = (res.cookie as jest.Mock).mock.calls.filter(([n]) => n === ACCESS_COOKIE).pop()[1];
    const payload = JSON.parse(Buffer.from(access.split(".")[1], "base64url").toString()) as {
      sub: string;
      type: string;
      method?: string;
    };
    // `POST /v1/auth/authorize` reads `user.method` and fails closed without it.
    expect(payload).toMatchObject({ sub: A, type: "access", method: "passkey" });
  });

  it("rejects switching to an identity with no stored session", async () => {
    const { service, res } = setup();
    await expect(service.switchAccount({ cookies: {} } as never, res as never, "nobody@pid")).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("signs out one identity and leaves the rest signed in", async () => {
    const { service, res } = setup();
    const a = await service.issueSession(res as never, A, "ua");
    const b = await service.issueSession(res as never, B, "ua");
    const req = {
      cookies: {
        pid_refresh: b.refreshToken,
        [accountRefreshCookieName(A)]: a.refreshToken,
        [accountRefreshCookieName(B)]: b.refreshToken,
      },
    } as never;

    await service.signOutAccount(req, res as never, A);

    (res.clearCookie as jest.Mock).mock.calls.forEach(([n]) => {
      if (typeof n === "string" && n.startsWith("pid_refresh__")) {
        expect(n).toBe(accountRefreshCookieName(A));
      }
    });
    const remaining = await service.listAccounts({
      cookies: { pid_refresh: b.refreshToken, [accountRefreshCookieName(B)]: b.refreshToken },
    } as never);
    expect(remaining.map((x) => x.pid)).toEqual([B]);
  });
});
