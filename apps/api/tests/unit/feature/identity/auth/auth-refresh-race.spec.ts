// M1: refresh rotation + logout/global revoke are transactional under the
// identity-row lock. Deterministic forced-interleaving tests against an
// in-memory store with the same per-identity FOR UPDATE semantics.
import { UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { AuthService } from "../../../../../src/modules/identity/services/auth/auth.service";

const PID = "ifal@pid";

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
      findMany: async ({ where }: any) => [...sessions.values()].filter((s) => matches(s, where, devices)),
    },
  };

  const prisma: Record<string, any> = {
    ...delegates,
    $transaction: jest.fn(async (fn: (tx: any) => Promise<unknown>) => {
      let lockedKey: string | null = null;
      const tx = {
        ...delegates,
        $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
          lockedKey = String(values[0]);
          await acquire(lockedKey);
          return 1;
        },
      };
      try {
        return await fn(tx);
      } finally {
        if (lockedKey) release(lockedKey);
      }
    }),
  };
  return { prisma, devices, sessions, hooks };
}

function setup() {
  const store = fakeStore();
  const values: Record<string, unknown> = {
    JWT_ACCESS_SECRET: "access-secret-test",
    JWT_REFRESH_SECRET: "refresh-secret-test",
    ACCESS_TOKEN_TTL: "15m",
    REFRESH_TOKEN_TTL: "30d",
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
  const security = { log: jest.fn(async () => undefined) };
  const service = new AuthService(store.prisma as never, new JwtService({}), config as never, security as never);
  const res = () => ({ cookie: jest.fn(), clearCookie: jest.fn() });
  return { service, store, security, res };
}

function reqWithToken(token: string) {
  return { cookies: { pid_refresh: token }, headers: { "user-agent": "test-agent" } } as never;
}

function liveSessions(store: ReturnType<typeof fakeStore>) {
  const now = new Date();
  return [...store.sessions.values()].filter((s) => !s.revokedAt && s.expiresAt > now);
}

describe("M1: atomic refresh rotation and revocation (AuthService)", () => {
  it("two concurrent rotations of the same refresh token never produce two live branches", async () => {
    const { service, store, res } = setup();
    const first = await service.issueSession(res() as never, PID, "ua", undefined, "google");
    const oldJti = [...store.sessions.keys()][0];

    const results = await Promise.allSettled([
      service.rotateSession(reqWithToken(first.refreshToken), res() as never),
      service.rotateSession(reqWithToken(first.refreshToken), res() as never),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const successors = [...store.sessions.values()].filter((s) => s.rotatedFrom === oldJti);
    expect(successors).toHaveLength(1);
    // The loser is treated as reuse → the device family is revoked.
    expect(liveSessions(store)).toHaveLength(0);
  });

  it("a delayed rotation committing before logout: logout kills the in-flight successor", async () => {
    const { service, store, res } = setup();
    const first = await service.issueSession(res() as never, PID, "ua", undefined, "google");
    // Pause the rotation while it holds the identity lock (after inserting successor
    // is not yet visible? The hook runs inside session.create while the tx is open).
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

    const rotatePromise = service.rotateSession(reqWithToken(first.refreshToken), res() as never);
    await atCreate;
    let logoutDone = false;
    const logoutPromise = service.logout(reqWithToken(first.refreshToken), res() as never).then(() => {
      logoutDone = true;
    });
    await new Promise((r) => setTimeout(r, 0));
    // Logout must be waiting on the identity lock — it cannot finish before rotation commits.
    expect(logoutDone).toBe(false);
    releasePause();
    await rotatePromise;
    await logoutPromise;
    expect(liveSessions(store)).toHaveLength(0);
  });

  it("global revoke concurrent with an in-flight rotation leaves no live successor", async () => {
    const { service, store, res } = setup();
    const first = await service.issueSession(res() as never, PID, "ua", undefined, "passkey");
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

    const rotatePromise = service.rotateSession(reqWithToken(first.refreshToken), res() as never);
    await atCreate;
    let revokeDone = false;
    const revokePromise = service.revokeAllSessions(PID).then((r) => {
      revokeDone = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(revokeDone).toBe(false);
    releasePause();
    await rotatePromise;
    const { revoked } = await revokePromise;
    expect(revoked).toBeGreaterThanOrEqual(1);
    expect(liveSessions(store)).toHaveLength(0);
  });

  it("logout first then presenting the old refresh fails closed", async () => {
    const { service, store, res } = setup();
    const first = await service.issueSession(res() as never, PID, "ua", undefined, "google");
    await service.logout(reqWithToken(first.refreshToken), res() as never);
    expect(liveSessions(store)).toHaveLength(0);
    await expect(service.rotateSession(reqWithToken(first.refreshToken), res() as never)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(liveSessions(store)).toHaveLength(0);
  });
});
