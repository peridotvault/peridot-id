import { CODE_TTL_MS, decodeState, encodeState, isLoopbackReturnTo, isTopologySafeReturnTo, pkceS256Challenge, pkceVerifyS256, SsoCodeInvalidError, SsoService } from "../../../../../src/modules/identity/services/auth/sso.service";
import { PidAppsService } from "../../../../../src/modules/identity/services/auth/apps.service";
import { mockSecurity } from "../../../../fixtures/factories";


function setup(apps?: {
  findActive: (clientId: string) => Promise<Record<string, unknown> | null>;
  clientSecretValid?: (app: never, secret: string) => boolean;
}, extraConfig: Record<string, unknown> = {}) {
  const config = {
    get: jest.fn((key: string, def?: unknown) => {
      const values: Record<string, unknown> = {
        CLIENT_REDIRECT_ALLOWLIST: "https://live2dev.com, https://peridot.id",
        ...extraConfig,
      };
      return values[key] ?? def;
    }),
    getOrThrow: jest.fn((key: string) => (key === "JWT_ACCESS_SECRET" ? "test-secret" : key)),
  };
  const jwt = { signAsync: jest.fn(async () => "sso.jwt.token"), verifyAsync: jest.fn(async (): Promise<unknown> => null) };
  const security = mockSecurity();
  const rows = new Map<string, Record<string, unknown>>();
  const grants = new Map<string, Record<string, unknown>>();
  const devices = new Map<string, Record<string, unknown>>();
  const sessions = new Map<string, Record<string, unknown>>();
  const grantKey = (pid: string, origin: string) => `${pid}|${origin}`;
  const prisma: Record<string, any> = {
    device: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `dev_${devices.size + 1}`, authMethod: null, ...data };
        devices.set(row.id as string, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        Object.assign(devices.get(where.id) ?? {}, data);
        return devices.get(where.id);
      }),
    },
    session: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        sessions.set(data.id as string, { revokedAt: null, ...data });
        return sessions.get(data.id as string);
      }),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        const row = sessions.get(where.id);
        if (!row) return null;
        return { ...row, device: devices.get(row.deviceId as string) };
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        Object.assign(sessions.get(where.id) ?? {}, data);
        return sessions.get(where.id);
      }),
      updateMany: jest.fn(
        async ({ where, data }: { where: { id?: string; deviceId?: string; device?: { pid: string }; scope?: string | { in: string[] }; revokedAt?: null; expiresAt?: { gt: Date } }; data: Record<string, unknown> }) => {
          let count = 0;
          for (const [id, s] of sessions.entries()) {
            const matchesId = where.id ? id === where.id : true;
            const matchesDevice = where.deviceId ? s.deviceId === where.deviceId : true;
            const pid = (devices.get(s.deviceId as string) ?? {}).pid;
            const matchesPid = where.device ? pid === where.device.pid : true;
            const matchesScope = typeof where.scope === "string" ? s.scope === where.scope
              : where.scope && typeof where.scope === "object" ? where.scope.in.includes(s.scope as string) : true;
            const matchesRevoked = where.revokedAt === null ? s.revokedAt === null : true;
            const matchesExpiry = where.expiresAt ? (s.expiresAt as Date) > where.expiresAt.gt : true;
            if (matchesId && matchesDevice && matchesPid && matchesScope && matchesRevoked && matchesExpiry) {
              Object.assign(s, data);
              count++;
            }
          }
          return { count };
        },
      ),
    },
    ssoCode: {
      create: jest.fn(
        async ({ data }: { data: { code: string; pid: string; redirectTo: string; clientId?: string | null; expiresAt: Date } }) => {
          rows.set(data.code, { id: data.code, clientId: null, ...data, consumedAt: null });
          return rows.get(data.code);
        },
      ),
      findUnique: jest.fn(async ({ where }: { where: { code: string } }) => rows.get(where.code) ?? null),
      updateMany: jest.fn(async ({ where, data }: { where: { id: string; consumedAt: null }; data: { consumedAt: Date } }) => {
        const row = rows.get(where.id);
        if (row && !row.consumedAt) {
          row.consumedAt = data.consumedAt;
          return { count: 1 };
        }
        return { count: 0 };
      }),
    },
    profile: { findUnique: jest.fn(async () => ({ displayName: "Peridot", avatarUrl: null })) },
    identityCredential: { findMany: jest.fn(async () => [{ provider: "google", email: "a@b.com" }]) },
    pidApp: {
      findUnique: jest.fn(async ({ where }: { where: { clientId: string } }) => ({ clientId: where.clientId, isActive: true })),
    },
    $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    $executeRaw: jest.fn(async () => 1),
    ssoGrant: {
      upsert: jest.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { pid_origin: { pid: string; origin: string } };
          create: Record<string, unknown>;
          update: Record<string, unknown>;
        }) => {
          const key = grantKey(where.pid_origin.pid, where.pid_origin.origin);
          const existing = grants.get(key);
          if (existing) {
            Object.assign(existing, update);
            return existing;
          }
          const row = {
            id: `grant_${grants.size + 1}`,
            firstSeenAt: new Date(),
            lastUsedAt: new Date(),
            revokedAt: null,
            clientId: null,
            ...create,
          };
          grants.set(key, row);
          return row;
        },
      ),
      findUnique: jest.fn(
        async ({ where }: { where: { id?: string; pid_origin?: { pid: string; origin: string } } }) => {
          if (where.id) return [...grants.values()].find((g) => g.id === where.id) ?? null;
          const po = where.pid_origin as { pid: string; origin: string };
          return grants.get(grantKey(po.pid, po.origin)) ?? null;
        },
      ),
      findMany: jest.fn(async ({ where }: { where: { pid: string; revokedAt: null } }) =>
        [...grants.values()]
          .filter((g) => g.pid === where.pid && (where.revokedAt === null ? g.revokedAt === null : true))
          .sort((a, b) => (b.lastUsedAt as Date).getTime() - (a.lastUsedAt as Date).getTime()),
      ),
      updateMany: jest.fn(
        async ({ where, data }: { where: { id: string; pid: string }; data: Record<string, unknown> }) => {
          let count = 0;
          for (const g of grants.values()) {
            if (g.id === where.id && g.pid === where.pid) {
              Object.assign(g, data);
              count++;
            }
          }
          return { count };
        },
      ),
    },
  };
  const pidApps = {
    // Default mock: verified confidential client — PKCE optional, auto-issue allowed.
    findActive: jest.fn(async () => ({
      redirectUris: ["https://mygame.dev/callback"],
      allowedOrigins: ["https://mygame.dev"],
      isVerified: true,
      clientSecretHash: PidAppsService.hashSecret("pidsk_testsecret000000000000000000000000000001"),
    })),
    // Confidential-client secret check — always valid unless overridden per-test.
    clientSecretValid: jest.fn(() => true),
    ...apps,
  };
  const usage: any = { recordSuccessfulLogin: jest.fn(async () => undefined), recordAppLogin: jest.fn(async () => undefined) };
  const service = new SsoService(prisma as never, config as never, security as never, pidApps as never, jwt as never, usage as never);
  return { service, rows, security, usage, jwt, devices, sessions };
}

const DEV_SECRET = "pidsk_testsecret000000000000000000000000000001";
// Confidential + verified partner app: PKCE optional (secret authenticates),
// auto-issue allowed. Public/unverified variants are built per-test below.
const DEV_APP = {
  allowedOrigins: ["https://mygame.dev"],
  isVerified: true,
  clientSecretHash: PidAppsService.hashSecret(DEV_SECRET),
};

describe("SsoService", () => {
  it("only allows configured origins in the returnTo allowlist", () => {
    const { service } = setup();
    expect(service.isAllowedReturnTo("https://live2dev.com/auth/callback")).toBe(true);
    expect(service.isAllowedReturnTo("https://peridot.id/")).toBe(true);
    expect(service.isAllowedReturnTo("https://evil.com")).toBe(false);
    expect(service.isAllowedReturnTo("javascript:alert(1)")).toBe(false);
    expect(service.isAllowedReturnTo(undefined)).toBe(false);
  });

  it("always allows the first-party service URLs (ANT-193: no per-env maintenance)", () => {
    const { service } = setup();
    expect(service.allowlist()).toEqual(
      expect.arrayContaining(["http://localhost:3300", "http://localhost:3302", "https://live2dev.com"]),
    );
    expect(service.isAllowedReturnTo("http://localhost:3302/welcome")).toBe(true);
  });

  it("refuses a login method the app switched off (Integrations)", async () => {
    const { service } = setup({
      findActive: async () => ({ ...DEV_APP, loginMethods: ["google"] }),
      clientSecretValid: () => true,
    });
    await expect(
      service.issue("pid_1", "https://mygame.dev/callback", { clientId: "pidapp_abc", method: "passkey" }),
    ).rejects.toThrow("This login method is disabled for this app.");
    await expect(
      service.issue("pid_1", "https://mygame.dev/callback", { clientId: "pidapp_abc", method: "google" }),
    ).resolves.toEqual(expect.any(String));
  });

  it("rejects an app-bound code with no method context (session-reuse bypass)", async () => {
    const { service } = setup();
    await expect(
      service.issue("pid_1", "https://mygame.dev/callback", { clientId: "pidapp_abc" }),
    ).rejects.toThrow("method context is required");
  });

  it("issues a single-use code and consumes it into an identity payload", async () => {
    const { service } = setup();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback", { method: "google" });
    expect(code).toMatch(/^[A-Za-z0-9_-]{20,}$/);

    const identity = await service.consume(code, "https://live2dev.com/auth/callback");
    expect(identity.pid).toBe("pid_1");
    expect(identity.profile.displayName).toBe("Peridot");
    expect(identity.credentials[0].email).toBe("a@b.com");
    // RP backends need an app-scoped bearer for read APIs; TTL is seconds.
    expect(identity.accessToken).toBe("sso.jwt.token");
    expect(identity.expiresIn).toBeGreaterThan(0);
  });

  it("M3: exchange returns only the actual sign-in method credential, not every linked provider", async () => {
    const { service } = setup();
    const findMany = (service as unknown as { prisma: { identityCredential: { findMany: jest.Mock } } }).prisma.identityCredential.findMany;
    findMany.mockReset();
    findMany.mockImplementation(async ({ where }: { where: { provider: { in: string[] } } }) =>
      where.provider.in.includes("google") ? [{ provider: "google", email: "a@b.com" }] : [],
    );
    const googleCode = await service.issue("pid_1", "https://live2dev.com/auth/callback", { method: "google" });
    const googleIdentity = await service.consume(googleCode, "https://live2dev.com/auth/callback");
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ pid: "pid_1", provider: { in: ["google"] } }) }),
    );
    expect(googleIdentity.credentials).toEqual([{ provider: "google", email: "a@b.com" }]);

    findMany.mockClear();
    const passkeyCode = await service.issue("pid_1", "https://live2dev.com/auth/callback", { method: "passkey" });
    const passkeyIdentity = await service.consume(passkeyCode, "https://live2dev.com/auth/callback");
    expect(findMany).not.toHaveBeenCalled();
    expect(passkeyIdentity.credentials).toEqual([]);
  });

  it("mints the exchange bearer with issuer + sso audience and a 24h TTL", async () => {
    const { service } = setup();
    const jwt = (service as unknown as { jwt: { signAsync: jest.Mock } }).jwt;
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    const identity = await service.consume(code, "https://live2dev.com/auth/callback");
    expect(jwt.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({ sub: "pid_1", type: "access", scope: "read" }),
      expect.objectContaining({ issuer: "peridot-id", audience: "pid-sso" }),
    );
    // 24h cliff (ANT-227 item 7: was 30d).
    expect(identity.expiresIn).toBe(24 * 60 * 60);
  });

  it("also mints a sliding RP refresh session (scope rp_<host>, rotating 30d)", async () => {
    const { service, sessions, devices, jwt } = setup();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    const identity = await service.consume(code, "https://live2dev.com/auth/callback");
    expect(identity.refreshToken).toBeTruthy();
    expect(identity.refreshExpiresIn).toBe(30 * 24 * 60 * 60);
    const [session] = [...sessions.values()];
    expect(session.scope).toBe("rp_live2dev_com");
    expect((session.expiresAt as Date).getTime()).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000);
    expect(devices.size).toBe(1);
    // Its own token class — a browser refresh token can never validate as one.
    expect(jwt.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({ type: "refresh", sub: "pid_1" }),
      expect.objectContaining({ audience: "pid-rp-refresh" }),
    );
  });

  it("rotates an RP session on the same device and revokes the presented row", async () => {
    const { service, sessions, jwt } = setup();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    await service.consume(code, "https://live2dev.com/auth/callback");
    const old = [...sessions.values()][0];
    jwt.signAsync.mockClear();
    jwt.verifyAsync.mockResolvedValueOnce({ sub: "pid_1", jti: old.id, type: "refresh" });

    const out = await service.refreshRpSession("rp.refresh.jwt");

    expect(out).toMatchObject({ pid: "pid_1", identityId: "pid_1", expiresIn: 24 * 60 * 60, refreshExpiresIn: 30 * 24 * 60 * 60 });
    expect(jwt.signAsync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ audience: "pid-sso" }));
    expect(sessions.size).toBe(2);
    expect(sessions.get(old.id as string)?.revokedAt).toBeInstanceOf(Date);
    const fresh = [...sessions.values()].find((s) => s.id !== old.id)!;
    expect(fresh.deviceId).toBe(old.deviceId);
    expect(fresh.rotatedFrom).toBe(old.id);
    expect(fresh.scope).toBe("rp_live2dev_com");
  });

  it("never rotates a first-party session through the RP endpoint", async () => {
    const { service, sessions, jwt } = setup();
    sessions.set("sess_wallet", {
      id: "sess_wallet",
      deviceId: "dev_x",
      scope: null,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    jwt.verifyAsync.mockResolvedValueOnce({ sub: "pid_1", jti: "sess_wallet", type: "refresh" });
    await expect(service.refreshRpSession("wallet.refresh.jwt")).rejects.toThrow("Invalid refresh token");
  });

  it("replaying a rotated RP token revokes the app session family", async () => {
    const { service, sessions, security, jwt } = setup();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    await service.consume(code, "https://live2dev.com/auth/callback");
    const old = [...sessions.values()][0];
    old.revokedAt = new Date();
    jwt.verifyAsync.mockResolvedValueOnce({ sub: "pid_1", jti: old.id, type: "refresh" });

    await expect(service.refreshRpSession("rp.refresh.jwt")).rejects.toThrow("Refresh token revoked");
    expect(security.log).toHaveBeenCalledWith("pid_1", "refresh.reuse_detected", expect.anything());
  });

  it("disconnecting an app ends its RP sessions", async () => {
    const { service, sessions } = setup();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    await service.consume(code, "https://live2dev.com/auth/callback");
    const [grant] = await service.listGrants("pid_1");

    await service.revokeGrant("pid_1", grant.id as string);

    expect([...sessions.values()].every((s) => s.revokedAt instanceof Date)).toBe(true);
  });

  it("rejects reusing the same code (single-use)", async () => {
    const { service } = setup();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    await service.consume(code, "https://live2dev.com/auth/callback");
    await expect(service.consume(code, "https://live2dev.com/auth/callback")).rejects.toThrow("sso_code_invalid");
  });

  // ANT-368: pid_code TTL is <=60s; code valid immediately, rejected after
  // expiry, replay still rejected (single-use intact).
  it("enforces a <=60s TTL: valid at issue, rejected after expiry, replay rejected", async () => {
    expect(CODE_TTL_MS).toBeLessThanOrEqual(60 * 1000);
    const { service, rows } = setup();
    const before = Date.now();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    const after = Date.now();
    // (a) expiry lands within TTL of issue time, and the fresh code exchanges.
    const stored = rows.get(code) as unknown as { expiresAt: Date };
    expect(stored.expiresAt.getTime()).toBeGreaterThan(before);
    // Bound against `after`, not `before`: expiresAt is stamped inside issue(),
    // so `expiresAt - before` includes issue() execution time and flakes by 1ms
    // on loaded runners. `expiresAt <= after + TTL` holds by construction.
    expect(stored.expiresAt.getTime()).toBeLessThanOrEqual(after + 60 * 1000);
    await expect(service.consume(code, "https://live2dev.com/auth/callback")).resolves.toMatchObject({ pid: "pid_1" });
    // (c) replay of the consumed code is rejected.
    await expect(service.consume(code, "https://live2dev.com/auth/callback")).rejects.toThrow("sso_code_invalid");
    // (b) an un-consumed code past its expiry is rejected.
    const code2 = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    (rows.get(code2) as unknown as { expiresAt: Date }).expiresAt = new Date(Date.now() - 1000);
    await expect(service.consume(code2, "https://live2dev.com/auth/callback")).rejects.toThrow("sso_code_invalid");
  });

  it("rejects an unknown or expired code", async () => {
    const { service } = setup();
    await expect(service.consume("missing-code-000000000000", "https://live2dev.com/auth/callback")).rejects.toThrow("sso_code_invalid");
  });

  it("round-trips returnTo (+ clientId) through the opaque Google state", () => {
    expect(decodeState(encodeState("https://live2dev.com"))).toEqual({ returnTo: "https://live2dev.com" });
    const withApp = encodeState("https://mygame.dev/callback", "pidapp_abc");
    expect(decodeState(withApp)).toEqual({ returnTo: "https://mygame.dev/callback", clientId: "pidapp_abc" });
    // M5: the PKCE challenge rides the same envelope for public-client logins.
    const withPkce = encodeState("https://mygame.dev/callback", "pidapp_abc", CHALLENGE);
    expect(decodeState(withPkce)).toEqual({
      returnTo: "https://mygame.dev/callback",
      clientId: "pidapp_abc",
      codeChallenge: CHALLENGE,
    });
    // legacy plain returnTo states keep working
    expect(decodeState("https://live2dev.com")).toEqual({ returnTo: "https://live2dev.com" });
  });

  it("resolveReturnTo accepts any path on the app's allowed origins", async () => {
    const { service } = setup({ findActive: async (id) => (id === "pidapp_abc" ? DEV_APP : null) });
    await expect(service.resolveReturnTo("https://mygame.dev/callback", "pidapp_abc")).resolves.toEqual({
      redirectTo: "https://mygame.dev/callback",
      clientId: "pidapp_abc",
      isVerified: true,
    });
    // exact return URL passed in code — any path on the origin works
    await expect(service.resolveReturnTo("https://mygame.dev/other/path?x=1", "pidapp_abc")).resolves.toEqual({
      redirectTo: "https://mygame.dev/other/path?x=1",
      clientId: "pidapp_abc",
      isVerified: true,
    });
    await expect(service.resolveReturnTo("https://evil.com/steal", "pidapp_abc")).resolves.toBeNull();
    await expect(service.resolveReturnTo("https://mygame.dev.evil.com/", "pidapp_abc")).resolves.toBeNull();
    await expect(service.resolveReturnTo("https://mygame.dev/callback", "pidapp_nope")).resolves.toBeNull();
  });

  it("resolveReturnTo validates a testnet app origin against the testnet registry", async () => {
    const fetchMock = jest.fn(async () => new Response(JSON.stringify({ name: "Live2Dev Testnet", isVerified: true }), { status: 200 }));
    const original = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;
    try {
      const { service } = setup({ findActive: async () => null }, { API_URL: "https://api.peridot.id" });
      await expect(service.resolveReturnTo("https://test.pro.live2dev.com", "pidapp_ts")).resolves.toEqual({
        redirectTo: "https://test.pro.live2dev.com",
        unboundClientId: "pidapp_ts",
        isVerified: true,
      });
      expect(fetchMock).toHaveBeenCalledWith(
        "https://testnet-api.peridot.id/v1/auth/app-info?clientId=pidapp_ts&origin=https%3A%2F%2Ftest.pro.live2dev.com",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );

      // Unknown client / origin not allowed for that app → 404 → rejected.
      fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));
      await expect(service.resolveReturnTo("https://evil.example", "pidapp_ts")).resolves.toBeNull();

      // Unverified testnet app stays unverified (consent needed).
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ isVerified: false }), { status: 200 }));
      await expect(service.resolveReturnTo("https://app.example.com", "pidapp_ts")).resolves.toMatchObject({ isVerified: false });

      // Loopback dev still works if the testnet stack is unreachable.
      fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
      await expect(service.resolveReturnTo("http://localhost:3000", "pidapp_ts")).resolves.toEqual({
        redirectTo: "http://localhost:3000",
        unboundClientId: "pidapp_ts",
        isVerified: true,
      });
    } finally {
      global.fetch = original;
    }
  });

  it("resolveReturnTo falls back to the global allowlist without a clientId", async () => {
    const { service } = setup();
    await expect(service.resolveReturnTo("https://live2dev.com")).resolves.toEqual({
      redirectTo: "https://live2dev.com",
      isVerified: true,
    });
    await expect(service.resolveReturnTo("https://evil.com")).resolves.toBeNull();
    await expect(service.resolveReturnTo(undefined)).resolves.toBeNull();
  });

  it("loopback return targets are always allowed (any port/path, ± clientId)", async () => {
    const { service } = setup({ findActive: async (id) => (id === "pidapp_known" ? DEV_APP : null) });
    await expect(service.resolveReturnTo("http://localhost:3000")).resolves.toEqual({
      redirectTo: "http://localhost:3000",
      clientId: undefined,
      isVerified: true,
    });
    await expect(service.resolveReturnTo("http://localhost:8081/auth/callback?x=1")).resolves.toMatchObject({
      redirectTo: "http://localhost:8081/auth/callback?x=1",
    });
    await expect(service.resolveReturnTo("http://127.0.0.1:4000/")).resolves.toMatchObject({
      redirectTo: "http://127.0.0.1:4000/",
    });
    // Known clientId recorded, no origin-registry check needed on loopback.
    // Loopback reports verified (safe by topology — H4 gate exempts dev).
    await expect(service.resolveReturnTo("http://localhost:3000", "pidapp_known")).resolves.toEqual({
      redirectTo: "http://localhost:3000",
      clientId: "pidapp_known",
      isVerified: true,
    });
    // ANT-284: unknown clientIds are rejected even on loopback — a code bound
    // to them could never be exchanged, so minting it only creates confusion.
    await expect(service.resolveReturnTo("http://localhost:3000", "pidapp_unregistered")).resolves.toBeNull();
  });

  it("isLoopbackReturnTo rejects lookalikes and non-http schemes", () => {
    expect(isLoopbackReturnTo("http://localhost:3000/x")).toBe(true);
    expect(isLoopbackReturnTo("https://127.0.0.1:8443/")).toBe(true);
    expect(isLoopbackReturnTo("http://[::1]:3000/")).toBe(true);
    expect(isLoopbackReturnTo("https://localhost.evil.com/")).toBe(false);
    expect(isLoopbackReturnTo("https://evillocalhost:3000/")).toBe(false);
    expect(isLoopbackReturnTo("ftp://localhost/x")).toBe(false);
    expect(isLoopbackReturnTo("not a url")).toBe(false);
  });

  it("isTopologySafeReturnTo covers the dev server on the LAN, literal addresses only", () => {
    // Testing the dapp from a phone against the dev machine.
    expect(isTopologySafeReturnTo("http://192.168.100.145:3001/cb")).toBe(true);
    expect(isTopologySafeReturnTo("http://10.0.0.7:3000")).toBe(true);
    expect(isTopologySafeReturnTo("http://172.20.1.4:5173")).toBe(true);
    expect(isTopologySafeReturnTo("http://[fd00::2]:3000/")).toBe(true);
    expect(isTopologySafeReturnTo("http://localhost:3000")).toBe(true);
    // Public hosts, hostnames that merely resolve to a private IP, and
    // out-of-range octets stay rejected. (`http://192.168.1` is not tested: the
    // URL parser expands it to 192.168.0.1, a real private address.)
    expect(isTopologySafeReturnTo("https://mygame.dev/cb")).toBe(false);
    expect(isTopologySafeReturnTo("http://172.32.0.1:3000")).toBe(false);
    expect(isTopologySafeReturnTo("http://192.169.1.1:3000")).toBe(false);
    expect(isTopologySafeReturnTo("http://192.168.1.999:3000")).toBe(false);
    expect(isTopologySafeReturnTo("http://dev.internal:3000")).toBe(false);
  });

  it("accepts a LAN return target without an app registration", async () => {
    const { service } = setup();
    await expect(service.resolveReturnTo("http://192.168.100.145:3001/cb")).resolves.toMatchObject({
      redirectTo: "http://192.168.100.145:3001/cb",
      isVerified: true,
    });
  });

  it("binds issued codes to the app: exchange requires the same client_id", async () => {
    const { service } = setup();
    const code = await service.issue("pid_1", "https://mygame.dev/callback", {
      clientId: "pidapp_abc",
      method: "passkey",
      codeChallenge: CHALLENGE,
    });
    await expect(service.consume(code, "https://mygame.dev/callback", "pidapp_abc", undefined, VERIFIER)).resolves.toMatchObject({
      pid: "pid_1",
    });

    const code2 = await service.issue("pid_1", "https://mygame.dev/callback", {
      clientId: "pidapp_abc",
      method: "passkey",
      codeChallenge: CHALLENGE,
    });
    await expect(service.consume(code2, "https://mygame.dev/callback", "pidapp_other", undefined, VERIFIER)).rejects.toThrow(
      "sso_code_invalid",
    );
    await expect(service.consume(code2, "https://mygame.dev/callback", undefined, undefined, VERIFIER)).rejects.toThrow(
      "sso_code_invalid",
    );
  });

  it("records an app grant when a code is exchanged", async () => {
    const { service } = setup();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    await service.consume(code, "https://live2dev.com/auth/callback");
    await expect(service.listGrants("pid_1")).resolves.toMatchObject([
      { origin: "https://live2dev.com", clientId: null, name: null },
    ]);
    await expect(service.isRevoked("pid_1", "https://live2dev.com/auth/callback")).resolves.toBe(false);
  });

  it("revoking hides the grant and flags the origin (authorize stays blocked)", async () => {
    const { service } = setup();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    await service.consume(code, "https://live2dev.com/auth/callback");
    const [grant] = await service.listGrants("pid_1");
    await service.revokeGrant("pid_1", grant.id as string);
    await expect(service.listGrants("pid_1")).resolves.toEqual([]);
    await expect(service.isRevoked("pid_1", "https://live2dev.com/other/path")).resolves.toBe(true);
    // unknown origins are not revoked
    await expect(service.isRevoked("pid_1", "https://evil.com/")).resolves.toBe(false);
  });

  it("revoke is identity-scoped and idempotent", async () => {
    const { service } = setup();
    const code = await service.issue("pid_2", "https://live2dev.com/auth/callback");
    await service.consume(code, "https://live2dev.com/auth/callback");
    const [grant] = await service.listGrants("pid_2");
    // another identity's revoke call touches nothing and never throws
    await service.revokeGrant("pid_1", grant.id as string);
    await expect(service.listGrants("pid_2")).resolves.toHaveLength(1);
    await service.revokeGrant("pid_2", "grant_missing");
    await expect(service.listGrants("pid_2")).resolves.toHaveLength(1);
  });

  it("a fresh full login heals a revoked grant (explicit re-consent)", async () => {
    const { service } = setup();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    await service.consume(code, "https://live2dev.com/auth/callback");
    const [grant] = await service.listGrants("pid_1");
    await service.revokeGrant("pid_1", grant.id as string);
    const code2 = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    await service.consume(code2, "https://live2dev.com/auth/callback");
    await expect(service.listGrants("pid_1")).resolves.toHaveLength(1);
    await expect(service.isRevoked("pid_1", "https://live2dev.com/")).resolves.toBe(false);
  });

  it("records the clientId and resolves the app name", async () => {
    const { service } = setup({
      findActive: async (id) => (id === "pidapp_abc" ? { ...DEV_APP, name: "My Game" } : null),
    });
    const code = await service.issue("pid_1", "https://mygame.dev/callback", {
      clientId: "pidapp_abc",
      method: "passkey",
      codeChallenge: CHALLENGE,
    });
    await service.consume(code, "https://mygame.dev/callback", "pidapp_abc", undefined, VERIFIER);
    await expect(service.listGrants("pid_1")).resolves.toMatchObject([
      { origin: "https://mygame.dev", clientId: "pidapp_abc", name: "My Game" },
    ]);
  });

  it("requires the app secret at exchange when one is set (uniform error)", async () => {
    const secret = "pidsk_testsecret000000000000000000000000000001";
    const withSecret = {
      ...DEV_APP,
      clientSecretHash: PidAppsService.hashSecret(secret),
      clientSecretValid: (app: { clientSecretHash: string }, s: string) =>
        PidAppsService.secretMatches(s, app.clientSecretHash),
    };
    const { service } = setup({ findActive: async () => withSecret, clientSecretValid: withSecret.clientSecretValid });
    const code = await service.issue("pid_1", "https://mygame.dev/callback", { clientId: "pidapp_abc", method: "passkey" });
    await expect(service.consume(code, "https://mygame.dev/callback", "pidapp_abc", secret)).resolves.toMatchObject({ pid: "pid_1" });

    const code2 = await service.issue("pid_1", "https://mygame.dev/callback", { clientId: "pidapp_abc", method: "passkey" });
    await expect(service.consume(code2, "https://mygame.dev/callback", "pidapp_abc", "wrong-secret")).rejects.toThrow("sso_code_invalid");
    // failed attempts don't consume the code — missing secret also rejected, same error
    await expect(service.consume(code2, "https://mygame.dev/callback", "pidapp_abc")).rejects.toThrow("sso_code_invalid");
  });

  it("requires the exact redirect_uri the code was issued for (M1)", async () => {
    const { service } = setup();
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    // Wrong redirect target: same uniform error, no oracle.
    await expect(service.consume(code, "https://evil.com/auth/callback")).rejects.toThrow("sso_code_invalid");
    // Missing redirect target: same uniform error.
    await expect(service.consume(code, "")).rejects.toThrow("sso_code_invalid");
    // Exact match still exchanges.
    await expect(service.consume(code, "https://live2dev.com/auth/callback")).resolves.toMatchObject({ pid: "pid_1" });
  });

  it("rejects redirect_uri drift even on app-bound codes (M1)", async () => {
    const { service } = setup();
    const code = await service.issue("pid_1", "https://mygame.dev/callback", {
      clientId: "pidapp_abc",
      method: "passkey",
      codeChallenge: CHALLENGE,
    });
    // Right client, wrong path on the same origin: still rejected (exact match, not origin match).
    await expect(service.consume(code, "https://mygame.dev/other", "pidapp_abc", undefined, VERIFIER)).rejects.toThrow(
      "sso_code_invalid",
    );
    await expect(service.consume(code, "https://mygame.dev/callback", "pidapp_abc", undefined, VERIFIER)).resolves.toMatchObject(
      {
        pid: "pid_1",
      },
    );
  });

  it("rejects an expired app secret at exchange (uniform error, code unconsumed)", async () => {
    const expired = {
      ...DEV_APP,
      clientSecretHash: "abcdef",
      clientSecretExpiresAt: new Date(Date.now() - 1000),
      clientSecretValid: () => false,
    };
    const { service } = setup({ findActive: async () => expired, clientSecretValid: expired.clientSecretValid });
    const code = await service.issue("pid_1", "https://mygame.dev/callback", { clientId: "pidapp_abc", method: "passkey" });
    await expect(service.consume(code, "https://mygame.dev/callback", "pidapp_abc", "any-secret")).rejects.toThrow("sso_code_invalid");
    // Failed attempts don't consume the code.
    await expect(service.consume(code, "https://mygame.dev/callback", "pidapp_abc", "any-secret")).rejects.toThrow("sso_code_invalid");
  });

  // PKCE S256 for public clients (ANT-284).
  const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const CHALLENGE = pkceS256Challenge(VERIFIER);

  it("pkceS256Challenge matches the RFC 7636 appendix-B vector", () => {
    expect(pkceS256Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("exchanges a challenged code only with its verifier (uniform error otherwise)", async () => {
    const { service } = setup();
    const code = await service.issue("pid_1", "http://localhost:3000/cb", { codeChallenge: CHALLENGE });
    // Missing verifier: same uniform error, no oracle.
    await expect(service.consume(code, "http://localhost:3000/cb")).rejects.toThrow("sso_code_invalid");
    // Wrong verifier: same uniform error.
    await expect(service.consume(code, "http://localhost:3000/cb", undefined, undefined, `${VERIFIER}XX`)).rejects.toThrow(
      "sso_code_invalid",
    );
    // Verifier on an unchallenged code: rejected too (confusion guard).
    const plain = await service.issue("pid_1", "http://localhost:3000/cb");
    await expect(service.consume(plain, "http://localhost:3000/cb", undefined, undefined, VERIFIER)).rejects.toThrow(
      "sso_code_invalid",
    );
    // Correct verifier exchanges.
    await expect(service.consume(code, "http://localhost:3000/cb", undefined, undefined, VERIFIER)).resolves.toMatchObject({
      pid: "pid_1",
    });
  });

  it("rejects non-S256 methods and malformed challenges at issue time", async () => {
    const { service } = setup();
    await expect(service.issue("pid_1", "http://localhost:3000/cb", { codeChallenge: "whatever", codeChallengeMethod: "plain" })).rejects.toThrow(
      "sso_pkce_invalid",
    );
    await expect(service.issue("pid_1", "http://localhost:3000/cb", { codeChallenge: "too-short" })).rejects.toThrow(
      "sso_pkce_invalid",
    );
    await expect(service.issue("pid_1", "http://localhost:3000/cb", { codeChallengeMethod: "S256" })).rejects.toThrow(
      "sso_pkce_invalid",
    );
    expect(pkceVerifyS256("short", CHALLENGE)).toBe(false);
  });

  // M5 (ANT-802) + H4 (ANT-799): PKCE is mandatory for public clients.
  // The default mock app is verified-confidential, so the fail-closed mint
  // and challengeless-consume pins live in the H4 block below
  // ("issue fails closed when a public client omits the PKCE challenge",
  // "consume rejects challengeless codes"); this one pins the complementary
  // confidential exemption against the default mock.
  it("still mints confidential-client codes without a challenge (secret at exchange instead)", async () => {
    const withSecret = {
      ...DEV_APP,
      clientSecretHash: "abcdef",
      clientSecretValid: () => true,
    };
    const { service } = setup({ findActive: async () => withSecret, clientSecretValid: withSecret.clientSecretValid });
    const code = await service.issue("pid_1", "https://mygame.dev/callback", { clientId: "pidapp_abc", method: "passkey" });
    await expect(service.consume(code, "https://mygame.dev/callback", "pidapp_abc", "any-secret")).resolves.toMatchObject({
      pid: "pid_1",
    });
  });

  // ANT-693: every exchange rejection carries a machine-readable reason for
  // the server log while the public message stays uniform (no oracle).
  it("tags exchange failures with a machine reason (public message stays uniform)", async () => {
    const { service } = setup();
    const take = async (p: Promise<unknown>): Promise<SsoCodeInvalidError> => {
      try {
        await p;
      } catch (e) {
        return e as SsoCodeInvalidError;
      }
      throw new Error("expected exchange to fail");
    };

    // Unknown code.
    const unknown = await take(service.consume("missing-code-000000000000", "https://live2dev.com/auth/callback"));
    expect(unknown).toBeInstanceOf(SsoCodeInvalidError);
    expect(unknown.message).toBe("sso_code_invalid");
    expect(unknown.reason).toBe("unknown_or_consumed");

    // Redirect drift on a live code.
    const code = await service.issue("pid_1", "https://live2dev.com/auth/callback");
    expect((await take(service.consume(code, "https://evil.com/auth/callback"))).reason).toBe("redirect_mismatch");

    // Successful exchange, then replay of the consumed code.
    await service.consume(code, "https://live2dev.com/auth/callback");
    expect((await take(service.consume(code, "https://live2dev.com/auth/callback"))).reason).toBe("unknown_or_consumed");

    // Client mismatch on an app-bound code (verifier supplied so the
    // failure asserted is the binding, not PKCE — PKCE runs first).
    const appCode = await service.issue("pid_1", "https://mygame.dev/callback", {
      clientId: "pidapp_abc",
      method: "passkey",
      codeChallenge: CHALLENGE,
    });
    expect((await take(service.consume(appCode, "https://mygame.dev/callback", "pidapp_other", undefined, VERIFIER))).reason).toBe(
      "client_mismatch",
    );
  });

  // H4 (ANT-799): isVerified gate + PKCE mandatory for public clients.
  const PUBLIC_APP = { allowedOrigins: ["https://mygame.dev"], isVerified: false };
  const UNVERIFIED_CONFIDENTIAL = {
    ...DEV_APP,
    isVerified: false,
  };

  it("resolveReturnTo exposes isVerified:false for unverified apps", async () => {
    const { service } = setup({ findActive: async (id) => (id === "pidapp_evil" ? PUBLIC_APP : null) });
    await expect(service.resolveReturnTo("https://mygame.dev/callback", "pidapp_evil")).resolves.toEqual({
      redirectTo: "https://mygame.dev/callback",
      clientId: "pidapp_evil",
      isVerified: false,
    });
  });

  it("requireVerifiedForAutoIssue blocks unverified apps, allows verified + loopback", async () => {
    const { service } = setup({ findActive: async (id) => (id === "pidapp_evil" ? PUBLIC_APP : null) });
    const unverified = await service.resolveReturnTo("https://mygame.dev/callback", "pidapp_evil");
    expect(() => service.requireVerifiedForAutoIssue(unverified!)).toThrow("sso_consent_required");
    // verified app passes
    const { service: s2 } = setup({ findActive: async () => DEV_APP });
    const verified = await s2.resolveReturnTo("https://mygame.dev/callback", "pidapp_abc");
    expect(() => s2.requireVerifiedForAutoIssue(verified!)).not.toThrow();
    // loopback with an unverified app passes (safe by topology — H4 dev exemption)
    const { service: s3 } = setup({ findActive: async () => PUBLIC_APP });
    const loopback = await s3.resolveReturnTo("http://localhost:3000/cb", "pidapp_evil");
    expect(() => s3.requireVerifiedForAutoIssue(loopback!)).not.toThrow();
  });

  it("issue fails closed when a public client omits the PKCE challenge", async () => {
    const { service } = setup({ findActive: async () => PUBLIC_APP });
    await expect(service.issue("pid_1", "https://mygame.dev/callback", { clientId: "pidapp_evil", method: "passkey" })).rejects.toThrow(
      "sso_pkce_invalid",
    );
    // with a challenge the mint succeeds
    const code = await service.issue("pid_1", "https://mygame.dev/callback", {
      clientId: "pidapp_evil",
      method: "passkey",
      codeChallenge: pkceS256Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    });
    expect(code).toMatch(/^[A-Za-z0-9_-]{20,}$/);
  });

  it("issue rejects unknown/disabled apps fail-closed", async () => {
    const { service } = setup({ findActive: async () => null });
    await expect(
      service.issue("pid_1", "https://mygame.dev/callback", {
        clientId: "pidapp_nope",
        codeChallenge: pkceS256Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
      }),
    ).rejects.toThrow("sso_app_unknown");
  });

  it("consume rejects challengeless codes for public and unverified apps", async () => {
    // Public app: mint WITH challenge, then strip it to simulate a pre-fix code.
    const pub = setup({ findActive: async () => ({ ...PUBLIC_APP, isVerified: true }) });
    const pubCode = await pub.service.issue("pid_1", "https://mygame.dev/callback", {
      clientId: "pidapp_evil",
      method: "passkey",
      codeChallenge: pkceS256Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    });
    (pub.rows.get(pubCode) as Record<string, unknown>).codeChallenge = null;
    await expect(pub.service.consume(pubCode, "https://mygame.dev/callback", "pidapp_evil")).rejects.toThrow(
      "sso_code_invalid",
    );
    // Unverified confidential app with a challengeless code: same uniform error.
    const unv = setup({ findActive: async () => UNVERIFIED_CONFIDENTIAL });
    const unvCode = await unv.service.issue("pid_1", "https://mygame.dev/callback", { clientId: "pidapp_abc", method: "passkey" });
    await expect(unv.service.consume(unvCode, "https://mygame.dev/callback", "pidapp_abc")).rejects.toThrow(
      "sso_code_invalid",
    );
  });

  it("encode/decode state round-trips the PKCE challenge", () => {
    expect(decodeState(encodeState("https://mygame.dev/cb", "pidapp_abc", CHALLENGE))).toEqual({
      returnTo: "https://mygame.dev/cb",
      clientId: "pidapp_abc",
      codeChallenge: CHALLENGE,
    });
    // legacy states without a challenge keep working
    expect(decodeState(encodeState("https://mygame.dev/cb", "pidapp_abc"))).toEqual({
      returnTo: "https://mygame.dev/cb",
      clientId: "pidapp_abc",
      codeChallenge: undefined,
    });
  });
});


describe("app user login recording", () => {
  it("records only successful exchanges, never issue, failed exchange or replay", async () => {
    const { service, usage } = setup({ findActive: async () => DEV_APP,
      clientSecretValid: (app, secret) => PidAppsService.secretMatches(secret, (app as any).clientSecretHash) });
    const code = await service.issue("user@pid", "https://mygame.dev/callback", { clientId: "pidapp_abc", method: "passkey" });
    expect(usage.recordSuccessfulLogin).not.toHaveBeenCalled();
    await expect(service.consume(code, "https://mygame.dev/callback", "pidapp_abc", "wrong")).rejects.toThrow();
    expect(usage.recordSuccessfulLogin).not.toHaveBeenCalled();
    await service.consume(code, "https://mygame.dev/callback", "pidapp_abc", DEV_SECRET);
    expect(usage.recordSuccessfulLogin).toHaveBeenCalledWith("pidapp_abc", "user@pid", code, "passkey");
    await expect(service.consume(code, "https://mygame.dev/callback", "pidapp_abc", DEV_SECRET)).rejects.toThrow();
    expect(usage.recordSuccessfulLogin).toHaveBeenCalledTimes(1);
  });
});
