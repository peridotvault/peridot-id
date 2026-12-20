// O1: identity lifecycle cleanup serialized with MCP credential issuance.
// Deterministic overlap tests against a fake transactional store with a real
// identity-row lock (unlocked code paths would interleave and leave rows behind).
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { createHash } from "node:crypto";
import { OAuthService } from "../../../../../src/modules/identity/services/oauth/oauth.service";
import { IdentityService } from "../../../../../src/modules/identity/services/identity/identity.service";
import { pkceS256Challenge } from "../../../../../src/modules/identity/services/auth/sso.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { SecurityEventService } from "../../../../../src/shared/security/security-event.service";

const PID = "ifal@pid";
const VERIFIER = "a".repeat(43) + "b".repeat(10);
const CHALLENGE = pkceS256Challenge(VERIFIER);
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CLIENTS = JSON.stringify([{ clientId: "claude", name: "Claude", redirectUris: [REDIRECT] }]);
const RESOURCE = "https://api.peridot.id/mcp";
const RAW_CODE = "one-time-code";
const RAW_REFRESH = "refresh-token";
const REQUEST_ID = "req-1";

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function matches(row: Record<string, any>, where: Record<string, any>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    const value = row[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      if ("gt" in cond) {
        if (!(value > cond.gt)) return false;
      } else if ("in" in cond) {
        if (!cond.in.includes(value)) return false;
      } else if (value && typeof value === "object") {
        if (!matches(value, cond)) return false;
      } else {
        return false;
      }
    } else if (value !== cond) {
      return false;
    }
  }
  return true;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

interface TxCtx {
  ops: string[];
  lockedPid: string | null;
  views: Map<Map<string, any>, { base: Map<string, any>; staged: Map<string, any | undefined> }>;
}

interface View {
  get(id: string): any;
  set(id: string, row: any): void;
  delete(id: string): void;
  entries(): Array<[string, any]>;
}

/** Fake Prisma with READ COMMITTED-style transaction staging (writes become
 *  visible only on commit, discarded on rollback), a per-pid FOR UPDATE lock
 *  released on commit/rollback, pause-before-commit and lock-wait hooks. */
function fakeStore() {
  let seq = 1000;
  const identities = new Map<string, any>();
  const codes = new Map<string, any>();
  const grants = new Map<string, any>();
  const refresh = new Map<string, any>();
  const requests = new Map<string, any>();
  const locks = new Map<string, { held: boolean; waiters: Array<() => void> }>();
  const chainAccounts = new Map<string, any>([["acc-1", { id: "acc-1", pid: PID, chain: { namespace: "eip155" } }]]);

  const lockState = (pid: string) => {
    let state = locks.get(pid);
    if (!state) {
      state = { held: false, waiters: [] };
      locks.set(pid, state);
    }
    return state;
  };
  const acquire = async (pid: string) => {
    const state = lockState(pid);
    if (!state.held) {
      state.held = true;
      return;
    }
    fake.onLockWait?.(pid);
    await new Promise<void>((resolve) => state.waiters.push(resolve));
  };
  const release = (pid: string) => {
    const state = lockState(pid);
    const next = state.waiters.shift();
    if (next) next();
    else state.held = false;
  };

  const getView = (ctx: TxCtx | null, map: Map<string, any>): View => {
    if (!ctx) {
      return {
        get: (id) => map.get(id),
        set: (id, row) => {
          map.set(id, row);
        },
        delete: (id) => {
          map.delete(id);
        },
        entries: () => [...map.entries()],
      };
    }
    const existing = ctx.views.get(map);
    if (existing) {
      const { base, staged } = existing;
      return {
        get: (id) => (staged.has(id) ? staged.get(id) : base.get(id)),
        set: (id, row) => {
          staged.set(id, row);
        },
        delete: (id) => {
          staged.set(id, undefined);
        },
        entries: () => {
          const ids = new Set([...base.keys(), ...staged.keys()]);
          const rows: Array<[string, any]> = [];
          for (const id of ids) {
            const row = staged.has(id) ? staged.get(id) : base.get(id);
            if (row !== undefined) rows.push([id, row]);
          }
          return rows;
        },
      };
    }
    const entry = { base: map, staged: new Map<string, any | undefined>() };
    ctx.views.set(map, entry);
    return getView(ctx, map);
  };

  const updateRows = (view: View, where: Record<string, any>, data: Record<string, any>) => {
    let count = 0;
    for (const [id, row] of view.entries()) {
      if (!matches(row, where)) continue;
      view.set(id, { ...row, ...data });
      count += 1;
    }
    return { count };
  };

  const buildDelegates = (ctx: TxCtx | null) => {
    const note = (op: string) => {
      ctx?.ops.push(op);
    };
    const failIf = (op: string) => {
      if (fake.failOn === op) {
        fake.failOn = null;
        throw new Error(`injected failure: ${op}`);
      }
    };
    const v = (map: Map<string, any>) => getView(ctx, map);
    return {
      identity: {
        findUnique: async ({ where }: any) => {
          note("identity.findUnique");
          const row = v(identities).get(where.pid);
          return row ? { ...row } : null;
        },
        update: async ({ where, data }: any) => {
          note("identity.update");
          const view = v(identities);
          const row = view.get(where.pid);
          if (!row) throw new Error("identity not found");
          const next = { ...row, ...data };
          view.set(where.pid, next);
          return { ...next };
        },
      },
      session: {
        updateMany: async () => {
          note("session.updateMany");
          return { count: 0 };
        },
      },
      mcpOAuthCode: {
        findUnique: async ({ where }: any) => {
          note("code.findUnique");
          const row = v(codes)
            .entries()
            .find(([, c]) => c.codeHash === where.codeHash)?.[1];
          return row ? { ...row } : null;
        },
        create: async ({ data }: any) => {
          note("code.create");
          failIf("code.create");
          seq += 1;
          const id = `code-${seq}`;
          const view = v(codes);
          const row = { id, consumedAt: null, createdAt: new Date(), ...data };
          view.set(id, row);
          return { ...row };
        },
        updateMany: async ({ where, data }: any) => {
          note("code.updateMany");
          return updateRows(v(codes), where, data);
        },
      },
      mcpOAuthGrant: {
        findMany: async ({ where }: any) => {
          note("grant.findMany");
          return v(grants)
            .entries()
            .map(([, g]) => g)
            .filter((g) => matches(g, where))
            .map((g) => ({ ...g }));
        },
        create: async ({ data }: any) => {
          note("grant.create");
          failIf("grant.create");
          seq += 1;
          const id = `grant-${seq}`;
          const row = {
            id,
            status: "active",
            accountIds: [],
            lastUsedAt: null,
            revokedAt: null,
            createdAt: new Date(),
            ...data,
          };
          v(grants).set(id, row);
          return { ...row };
        },
        update: async ({ where, data }: any) => {
          note("grant.update");
          const view = v(grants);
          const row = view.get(where.id);
          if (!row) throw new Error("grant not found");
          const next = { ...row, ...data };
          view.set(where.id, next);
          return { ...next };
        },
        updateMany: async ({ where, data }: any) => {
          note("grant.updateMany");
          return updateRows(v(grants), where, data);
        },
      },
      mcpOAuthRefreshToken: {
        findUnique: async ({ where }: any) => {
          note("refresh.findUnique");
          const row = v(refresh)
            .entries()
            .map(([, r]) => r)
            .find((r) => r.tokenHash === where.tokenHash);
          if (!row) return null;
          const grant = v(grants).get(row.grantId);
          return { ...row, grant: grant ? { ...grant } : null };
        },
        create: async ({ data }: any) => {
          note("refresh.create");
          failIf("refresh.create");
          seq += 1;
          const id = `rt-${seq}`;
          const row = {
            id,
            rotatedAt: null,
            revokedAt: null,
            createdAt: new Date(),
            ...data,
          };
          v(refresh).set(id, row);
          return { ...row };
        },
        updateMany: async ({ where, data }: any) => {
          note("refresh.updateMany");
          return updateRows(v(refresh), where, data);
        },
      },
      mcpOAuthRequest: {
        findUnique: async ({ where }: any) => {
          note("request.findUnique");
          const row = v(requests).get(where.id);
          return row ? { ...row } : null;
        },
        updateMany: async ({ where, data }: any) => {
          note("request.updateMany");
          return updateRows(v(requests), where, data);
        },
      },
      chainAccount: {
        findMany: async ({ where }: any) => {
          note("chainAccount.findMany");
          return [...chainAccounts.values()].filter((a) => matches(a, where)).map((a) => ({ ...a }));
        },
      },
    };
  };

  const runTransaction = async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
    const ctx: TxCtx = { ops: [], lockedPid: null, views: new Map() };
    const tx = {
      ...buildDelegates(ctx),
      $executeRaw: async (_strings: TemplateStringsArray, ...values: any[]) => {
        ctx.ops.push("lock");
        const pid = String(values[0]);
        await acquire(pid);
        ctx.lockedPid = pid;
        return 1;
      },
    };
    try {
      const result = await fn(tx);
      if (fake.beforeCommit) await fake.beforeCommit(ctx);
      for (const { base, staged } of ctx.views.values()) {
        for (const [id, row] of staged) {
          if (row === undefined) base.delete(id);
          else base.set(id, row);
        }
      }
      if (ctx.lockedPid) release(ctx.lockedPid);
      return result;
    } catch (err) {
      // Rollback: staged writes were never applied to the base maps.
      if (ctx.lockedPid) release(ctx.lockedPid);
      throw err;
    }
  };

  const root = buildDelegates(null);
  const db: any = {
    ...root,
    $transaction: jest.fn((fn: (tx: any) => Promise<any>) => runTransaction(fn)),
  };

  const fake = {
    db,
    state: { identities, codes, grants, refresh, requests, chainAccounts },
    beforeCommit: null as ((ctx: TxCtx) => Promise<void> | void) | null,
    onLockWait: null as ((pid: string) => void) | null,
    failOn: null as string | null,
    seedIdentity(status = "active") {
      const row = { pid: PID, status, deletedAt: null, role: "user", createdAt: new Date(), updatedAt: new Date() };
      identities.set(PID, row);
      return row;
    },
    seedCode() {
      const row = {
        id: "code-1",
        codeHash: sha256(RAW_CODE),
        pid: PID,
        clientId: "claude",
        redirectUri: REDIRECT,
        resource: RESOURCE,
        scopes: ["wallet:read"],
        accountIds: ["acc-1"],
        codeChallenge: CHALLENGE,
        expiresAt: new Date(Date.now() + 60_000),
        consumedAt: null,
        createdAt: new Date(),
      };
      codes.set(row.id, row);
    },
    seedGrantAndRefresh() {
      const grant = {
        id: "grant-1",
        pid: PID,
        clientId: "claude",
        resource: RESOURCE,
        scopes: ["wallet:read"],
        accountIds: ["acc-1"],
        status: "active",
        lastUsedAt: null,
        revokedAt: null,
        createdAt: new Date(),
      };
      grants.set(grant.id, grant);
      const rt = {
        id: "rt-1",
        tokenHash: sha256(RAW_REFRESH),
        grantId: grant.id,
        expiresAt: new Date(Date.now() + 60_000),
        rotatedAt: null,
        revokedAt: null,
        createdAt: new Date(),
      };
      refresh.set(rt.id, rt);
    },
    seedRequest() {
      const req = {
        id: REQUEST_ID,
        clientId: "claude",
        redirectUri: REDIRECT,
        resource: RESOURCE,
        scopes: ["wallet:read"],
        state: "st-1",
        codeChallenge: CHALLENGE,
        status: "pending",
        viewedPid: PID,
        viewedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
        consumedAt: null,
        createdAt: new Date(),
      };
      requests.set(req.id, req);
    },
  };
  fake.seedIdentity();
  fake.seedRequest();
  return fake;
}

function services(fake: ReturnType<typeof fakeStore>) {
  const config = {
    get: jest.fn((key: string, def?: unknown) => {
      if (key === "MCP_OAUTH_CLIENTS") return CLIENTS;
      if (key === "API_URL") return "https://api.peridot.id";
      if (key === "WALLET_URL") return "https://peridot.id";
      return def;
    }),
    getOrThrow: jest.fn((key: string) => (key === "JWT_ACCESS_SECRET" ? "access-secret" : "x")),
  };
  const security = { log: jest.fn(async () => undefined) };
  const jwt = { signAsync: jest.fn(async () => "signed.jwt") };
  const oauth = new OAuthService(
    fake.db as unknown as PrismaService,
    config as unknown as ConfigService,
    security as unknown as SecurityEventService,
    jwt as unknown as JwtService,
  );
  const identity = new IdentityService(fake.db as unknown as PrismaService);
  return { oauth, identity };
}

function exchange(oauth: OAuthService) {
  return oauth.token({
    grant_type: "authorization_code",
    code: RAW_CODE,
    redirect_uri: REDIRECT,
    client_id: "claude",
    code_verifier: VERIFIER,
  });
}

function rotate(oauth: OAuthService) {
  return oauth.token({ grant_type: "refresh_token", refresh_token: RAW_REFRESH });
}

describe("O1: identity lifecycle cleanup serialized with MCP credential issuance", () => {
  it("delete wins first: code exchange waits for the lock and creates no grant/refresh", async () => {
    const fake = fakeStore();
    fake.seedCode();
    const { oauth, identity } = services(fake);
    const deletePaused = deferred();
    const releaseDelete = deferred();
    fake.beforeCommit = async (ctx) => {
      if (ctx.ops.includes("identity.update")) {
        deletePaused.resolve();
        await releaseDelete.promise;
      }
    };
    const deleting = identity.deleteAccount(PID);
    await deletePaused.promise;

    const lockWaited = deferred();
    fake.onLockWait = () => lockWaited.resolve();
    const exchanging = exchange(oauth);
    await lockWaited.promise;
    let settled = false;
    void exchanging.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);

    releaseDelete.resolve();
    await deleting;
    await expect(exchanging).rejects.toMatchObject({ code: "invalid_grant" });
    expect(fake.state.grants.size).toBe(0);
    expect(fake.state.refresh.size).toBe(0);
    expect(fake.state.identities.get(PID).status).toBe("deleted");
  });

  it("exchange wins first: delete waits for the lock and revokes the freshly created grant and refresh", async () => {
    const fake = fakeStore();
    fake.seedCode();
    const { oauth, identity } = services(fake);
    const exchangePaused = deferred();
    const releaseExchange = deferred();
    fake.beforeCommit = async (ctx) => {
      if (ctx.ops.includes("grant.create")) {
        exchangePaused.resolve();
        await releaseExchange.promise;
      }
    };
    const exchanging = exchange(oauth);
    await exchangePaused.promise;

    const lockWaited = deferred();
    fake.onLockWait = () => lockWaited.resolve();
    const deleting = identity.deleteAccount(PID);
    await lockWaited.promise;

    releaseExchange.resolve();
    const tokens = await exchanging;
    expect(tokens.access_token).toBe("signed.jwt");
    await deleting;

    const grants = [...fake.state.grants.values()].filter((g) => g.pid === PID);
    const refreshes = [...fake.state.refresh.values()];
    expect(grants.length).toBeGreaterThan(0);
    expect(refreshes.length).toBeGreaterThan(0);
    expect(grants.every((g) => g.status === "revoked" && g.revokedAt instanceof Date)).toBe(true);
    expect(refreshes.every((r) => r.revokedAt instanceof Date)).toBe(true);
    expect([...fake.state.identities.values()].every((i) => i.status === "deleted")).toBe(true);
  });

  it("rotate wins first: delete revokes the replacement refresh; delete wins first: rotation creates none", async () => {
    // Rotate first.
    {
      const fake = fakeStore();
      fake.seedGrantAndRefresh();
      const { oauth, identity } = services(fake);
      const rotatePaused = deferred();
      const releaseRotate = deferred();
      fake.beforeCommit = async (ctx) => {
        if (ctx.ops.includes("refresh.create")) {
          rotatePaused.resolve();
          await releaseRotate.promise;
        }
      };
      const rotating = rotate(oauth);
      await rotatePaused.promise;
      const lockWaited = deferred();
      fake.onLockWait = () => lockWaited.resolve();
      const deleting = identity.deleteAccount(PID);
      await lockWaited.promise;
      releaseRotate.resolve();
      await rotating;
      await deleting;
      const refreshes = [...fake.state.refresh.values()];
      expect(refreshes.length).toBe(2);
      expect(refreshes.every((r) => r.revokedAt instanceof Date)).toBe(true);
      expect(fake.state.grants.get("grant-1").status).toBe("revoked");
    }

    // Delete first.
    {
      const fake = fakeStore();
      fake.seedGrantAndRefresh();
      const { oauth, identity } = services(fake);
      const deletePaused = deferred();
      const releaseDelete = deferred();
      fake.beforeCommit = async (ctx) => {
        if (ctx.ops.includes("identity.update")) {
          deletePaused.resolve();
          await releaseDelete.promise;
        }
      };
      const deleting = identity.deleteAccount(PID);
      await deletePaused.promise;
      const lockWaited = deferred();
      fake.onLockWait = () => lockWaited.resolve();
      const rotating = rotate(oauth);
      await lockWaited.promise;
      releaseDelete.resolve();
      await deleting;
      await expect(rotating).rejects.toMatchObject({ code: "invalid_grant" });
      // Delete revoked the pre-existing family; rotation added nothing.
      expect(fake.state.refresh.size).toBe(1);
      expect(fake.state.refresh.get("rt-1").revokedAt instanceof Date).toBe(true);
      expect(fake.state.refresh.get("rt-1").rotatedAt).toBeNull();
    }
  });

  it("consent approve serialized with delete: whichever commits first leaves no usable code/grant", async () => {
    // Consent first: code exists but delete consumes it and revokes grants.
    {
      const fake = fakeStore();
      const { oauth, identity } = services(fake);
      const consentPaused = deferred();
      const releaseConsent = deferred();
      fake.beforeCommit = async (ctx) => {
        if (ctx.ops.includes("code.create")) {
          consentPaused.resolve();
          await releaseConsent.promise;
        }
      };
      const approving = oauth.consent(PID, REQUEST_ID, "approve", ["acc-1"]);
      await consentPaused.promise;
      const lockWaited = deferred();
      fake.onLockWait = () => lockWaited.resolve();
      const deleting = identity.deleteAccount(PID);
      await lockWaited.promise;
      releaseConsent.resolve();
      const { redirectTo } = await approving;
      expect(new URL(redirectTo).searchParams.get("code")).toBeTruthy();
      await deleting;
      const codes = [...fake.state.codes.values()];
      expect(codes.length).toBe(1);
      expect(codes[0].consumedAt instanceof Date).toBe(true);
    }

    // Delete first: consent waits and rejects; no code is minted.
    {
      const fake = fakeStore();
      const { oauth, identity } = services(fake);
      const deletePaused = deferred();
      const releaseDelete = deferred();
      fake.beforeCommit = async (ctx) => {
        if (ctx.ops.includes("identity.update")) {
          deletePaused.resolve();
          await releaseDelete.promise;
        }
      };
      const deleting = identity.deleteAccount(PID);
      await deletePaused.promise;
      const lockWaited = deferred();
      fake.onLockWait = () => lockWaited.resolve();
      const approving = oauth.consent(PID, REQUEST_ID, "approve", ["acc-1"]);
      await lockWaited.promise;
      releaseDelete.resolve();
      await deleting;
      await expect(approving).rejects.toMatchObject({ status: 403 });
      expect(fake.state.codes.size).toBe(0);
      expect(fake.state.requests.get(REQUEST_ID).status).toBe("denied");
    }
  });

  it("rolls back all writes when issuance fails mid-transaction", async () => {
    const fake = fakeStore();
    fake.seedCode();
    const { oauth } = services(fake);
    fake.failOn = "refresh.create";
    await expect(exchange(oauth)).rejects.toThrow("injected failure");
    // Code not consumed, no grant left behind.
    expect(fake.state.codes.get("code-1").consumedAt).toBeNull();
    expect(fake.state.grants.size).toBe(0);
  });
});
