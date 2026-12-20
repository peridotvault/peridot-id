// M1/M4: RP refresh rotation, family revoke and app disable are serialized on
// the identity row; disabling an app ends its RP refresh sessions (including
// an in-flight successor). Deterministic forced-interleaving fake store.
import { JwtService } from "@nestjs/jwt";
import { SsoService } from "../../../../../src/modules/identity/services/auth/sso.service";
import { PidAppsService } from "../../../../../src/modules/identity/services/auth/apps.service";
import { rpScope } from "../../../../../src/shared/rp-scope";
import { JWT_AUD_RP_REFRESH, JWT_ISSUER } from "../../../../../src/shared/app-config";
import { mockSecurity } from "../../../../fixtures/factories";

const PID = "ifal@pid";
const OWNER = "owner@pid";
const APP_ID = "pidapp_app";
const ORIGIN = "https://app.example";
const REFRESH_SECRET = "sso-refresh-race-secret";

function matches(row: Record<string, any>, where: Record<string, any>, devices: Map<string, any>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (key === "device") {
      const dev = devices.get(row.deviceId);
      if (!matches(dev ?? {}, cond as Record<string, any>, devices)) return false;
      continue;
    }
    const value = row[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      if ("gt" in cond && !(value > cond.gt)) return false;
      if ("lt" in cond && !(value < cond.lt)) return false;
      if ("in" in cond && !cond.in.includes(value)) return false;
    } else if (value !== cond) {
      return false;
    }
  }
  return true;
}

function fakeStore() {
  const devices = new Map<string, any>();
  const sessions = new Map<string, any>();
  const apps = new Map<string, any>();
  const grants = new Map<string, any>();
  const locks = new Map<string, { held: boolean; waiters: Array<() => void> }>();
  const hooks: { onSessionCreate?: () => Promise<void> | void } = {};
  let seq = 0;

  const lockState = (key: string) => {
    let st = locks.get(key);
    if (!st) {
      st = { held: false, waiters: [] };
      locks.set(key, st);
    }
    return st;
  };
  const acquire = async (key: string) => {
    const st = lockState(key);
    if (!st.held) {
      st.held = true;
      return;
    }
    await new Promise<void>((resolve) => st.waiters.push(resolve));
  };
  const release = (key: string) => {
    const st = lockState(key);
    const next = st.waiters.shift();
    if (next) next();
    else st.held = false;
  };

  const delegates: Record<string, any> = {
    pidApp: {
      findUnique: async ({ where }: any) => {
        const row = [...apps.values()].find((a) => (where.clientId ? a.clientId === where.clientId : a.id === where.id));
        return row ? { ...row, providerSettings: [] } : null;
      },
      findFirst: async ({ where }: any) => {
        const row = apps.get(where.id);
        return row && row.ownerPid === where.ownerPid ? { ...row, providerSettings: [] } : null;
      },
      update: async ({ where, data }: any) => {
        const row = [...apps.values()].find((a) => (where.id ? a.id === where.id : a.clientId === where.clientId));
        if (!row) throw new Error("app not found");
        Object.assign(row, data);
        return { ...row, providerSettings: [] };
      },
    },
    ssoGrant: {
      findMany: async ({ where }: any) => [...grants.values()].filter((g) => matches(g, where, devices)).map((g) => ({ ...g })),
      findUnique: async ({ where }: any) => grants.get(where.id) ?? null,
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const g of grants.values()) {
          if (matches(g, where, devices)) {
            Object.assign(g, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    device: {
      create: async ({ data }: any) => {
        seq += 1;
        const row = { id: `dev-${seq}`, createdAt: new Date(), lastSeenAt: new Date(), authMethod: null, ...data };
        devices.set(row.id, row);
        return { ...row };
      },
      update: async ({ where, data }: any) => {
        const row = devices.get(where.id);
        if (row) Object.assign(row, data);
        return row;
      },
    },
    session: {
      create: async ({ data }: any) => {
        await hooks.onSessionCreate?.();
        const row = { revokedAt: null, createdAt: new Date(), ...data };
        sessions.set(row.id, row);
        return { ...row };
      },
      findUnique: async ({ where }: any) => {
        const row = sessions.get(where.id);
        if (!row) return null;
        const device = devices.get(row.deviceId);
        return { ...row, device: device ? { ...device } : null };
      },
      findMany: async ({ where, select }: any) => {
        const rows = [...sessions.values()].filter((s) => matches(s, where, devices));
        if (select?.device) return rows.map((s) => ({ device: { pid: devices.get(s.deviceId)?.pid } }));
        return rows;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of sessions.values()) {
          if (matches(row, where, devices)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      },
    },
  };

  const prisma: Record<string, any> = {
    ...delegates,
    $transaction: jest.fn(async (fn: (tx: any) => Promise<unknown>) => {
      const held: string[] = [];
      const tx = {
        ...delegates,
        $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
          const key = String(values[0]);
          await acquire(key);
          held.push(key);
          return 1;
        },
      };
      try {
        return await fn(tx);
      } finally {
        for (const key of held.reverse()) release(key);
      }
    }),
  };
  return { prisma, devices, sessions, apps, grants, locks, hooks, nextId: () => `id-${++seq}` };
}

function setup() {
  const store = fakeStore();
  const values: Record<string, unknown> = {
    JWT_ACCESS_SECRET: "sso-race-access-secret",
    JWT_REFRESH_SECRET: REFRESH_SECRET,
    ACCESS_TOKEN_TTL: "15m",
    REFRESH_TOKEN_TTL: "30d",
    SSO_EXCHANGE_TOKEN_TTL: "24h",
    SSO_REFRESH_TOKEN_TTL: "30d",
    COOKIE_SECURE: "false",
    COOKIE_DOMAIN: "localhost",
    COOKIE_SAMESITE: "lax",
    API_URL: "http://localhost:3300",
    WALLET_URL: "http://localhost:3302",
  };
  const config = {
    get: jest.fn((key: string, def?: unknown) => values[key] ?? def),
    getOrThrow: jest.fn((key: string) => {
      if (!(key in values)) throw new Error(`Missing config: ${key}`);
      return values[key];
    }),
  };
  const security = mockSecurity();
  const jwt = new JwtService({});
  const usage = { recordSuccessfulLogin: jest.fn(async () => undefined), recordAppLogin: jest.fn(async () => undefined) };
  const apps = new PidAppsService(store.prisma as never, config as never, security as never);
  const service = new SsoService(store.prisma as never, config as never, security as never, apps as never, jwt as never, usage as never);
  return { service, apps, store, jwt, security };
}

function seedApp(store: ReturnType<typeof fakeStore>, active = true) {
  const app = {
    id: APP_ID,
    clientId: "pidapp_client",
    ownerPid: OWNER,
    name: "App",
    isActive: active,
    allowedOrigins: [ORIGIN],
    isVerified: false,
    clientSecretHash: PidAppsService.hashSecret("pidsk_secret_1234567890"),
    loginMethods: [],
  };
  store.apps.set(APP_ID, app);
  return app;
}

function seedRpSession(
  store: ReturnType<typeof fakeStore>,
  jwt: JwtService,
  opts: { pid?: string; clientId?: string; origin?: string; scope?: string } = {},
) {
  const pid = opts.pid ?? PID;
  const id = store.nextId();
  const jti = `session-${id}`;
  const deviceId = `device-${id}`;
  store.devices.set(deviceId, { id: deviceId, pid, authMethod: "google", createdAt: new Date(), lastSeenAt: new Date() });
  const scope = opts.scope ?? rpScope(opts.origin ?? ORIGIN);
  store.sessions.set(jti, {
    id: jti,
    deviceId,
    scope,
    rotatedFrom: null,
    revokedAt: null,
    expiresAt: new Date(Date.now() + 24 * 3600_000),
    createdAt: new Date(),
  });
  const token = jwt.sign(
    { sub: pid, jti, type: "refresh", ...(opts.clientId ? { app: opts.clientId } : {}) },
    { secret: REFRESH_SECRET, issuer: JWT_ISSUER, audience: JWT_AUD_RP_REFRESH, expiresIn: "30d" },
  );
  return { token, jti, deviceId };
}

function liveSessions(store: ReturnType<typeof fakeStore>) {
  const now = new Date();
  return [...store.sessions.values()].filter((s) => !s.revokedAt && s.expiresAt > now);
}

describe("M1/M4: RP refresh rotation and app disable atomicity", () => {
  it("two concurrent rotations of the same RP refresh token never leave two live branches", async () => {
    const { service, store, jwt } = setup();
    seedApp(store);
    const { token, jti } = seedRpSession(store, jwt, { clientId: "pidapp_client" });

    const results = await Promise.allSettled([
      service.refreshRpSession(token),
      service.refreshRpSession(token),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect([...store.sessions.values()].filter((s) => s.rotatedFrom === jti)).toHaveLength(1);
    expect(liveSessions(store)).toHaveLength(0);
  });

  it("a disabled app cannot rotate an existing RP refresh token (session revoked)", async () => {
    const { service, store, jwt } = setup();
    seedApp(store, false);
    const { token } = seedRpSession(store, jwt, { clientId: "pidapp_client" });
    await expect(service.refreshRpSession(token)).rejects.toThrow("Refresh token revoked");
    expect(liveSessions(store)).toHaveLength(0);
  });

  it("disable vs in-flight refresh: the successor is revoked after the lock releases", async () => {
    const { service, apps, store, jwt } = setup();
    seedApp(store);
    const { token } = seedRpSession(store, jwt, { clientId: "pidapp_client" });

    let releasePause!: () => void;
    const paused = new Promise<void>((resolve) => {
      releasePause = resolve;
    });
    let reached!: () => void;
    const atCreate = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let pausedOnce = false;
    store.hooks.onSessionCreate = async () => {
      if (pausedOnce) return;
      pausedOnce = true;
      reached();
      await paused;
    };

    const refreshPromise = service.refreshRpSession(token);
    await atCreate;
    let disableDone = false;
    const disablePromise = apps.update(OWNER, APP_ID, { isActive: false }).then((r) => {
      disableDone = true;
      return r;
    });
    // Give the disable transaction time to reach the identity lock, then
    // verify it is blocked behind the in-flight rotation.
    await new Promise((r) => setTimeout(r, 100));
    expect(disableDone).toBe(false);
    releasePause();
    await refreshPromise;
    const updated = await disablePromise;
    expect(updated.isActive).toBe(false);
    expect(liveSessions(store)).toHaveLength(0);
  });

  it("disabling an app revokes its RP sessions for every user and leaves other apps alone", async () => {
    const { apps, store, jwt } = setup();
    seedApp(store);
    const mine = seedRpSession(store, jwt, { clientId: "pidapp_client" });
    const other = seedRpSession(store, jwt, { pid: "other@pid", clientId: "pidapp_client" });
    const unrelated = seedRpSession(store, jwt, { pid: "third@pid", scope: rpScope("https://unrelated.example") });

    await apps.update(OWNER, APP_ID, { isActive: false });
    expect(store.sessions.get(mine.jti).revokedAt).not.toBeNull();
    expect(store.sessions.get(other.jti).revokedAt).not.toBeNull();
    expect(store.sessions.get(unrelated.jti).revokedAt).toBeNull();
  });

  it("grant revoke during an in-flight refresh still ends the successor session", async () => {
    const { service, store, jwt } = setup();
    seedApp(store);
    const { token } = seedRpSession(store, jwt, { clientId: "pidapp_client" });
    const grant = { id: "grant-1", pid: PID, origin: ORIGIN, clientId: "pidapp_client", revokedAt: null };
    store.grants.set(grant.id, grant);

    let releasePause!: () => void;
    const paused = new Promise<void>((resolve) => {
      releasePause = resolve;
    });
    let reached!: () => void;
    const atCreate = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let pausedOnce = false;
    store.hooks.onSessionCreate = async () => {
      if (pausedOnce) return;
      pausedOnce = true;
      reached();
      await paused;
    };

    const refreshPromise = service.refreshRpSession(token);
    await atCreate;
    let revokeDone = false;
    const revokePromise = service.revokeGrant(PID, grant.id).then(() => {
      revokeDone = true;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(revokeDone).toBe(false);
    releasePause();
    await refreshPromise;
    await revokePromise;
    expect(liveSessions(store)).toHaveLength(0);
    expect(store.grants.get(grant.id).revokedAt).not.toBeNull();
  });
});
