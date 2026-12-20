// Auth-audit hardening H1/H3/H4: WebAuthn verified===true, challenge-kind
// binding + enrollment recheck under lock, and atomic last-authority/unlink
// guard. Deterministic forced-interleaving tests against an in-memory store
// with the same per-identity FOR UPDATE lock the production SQL takes.
import { BadRequestException, ConflictException } from "@nestjs/common";
import { CredentialService } from "../../../../../src/modules/identity/services/credentials/credential.service";
import { IdentityService } from "../../../../../src/modules/identity/services/identity/identity.service";
import { WalletAuthService } from "../../../../../src/modules/identity/services/auth/wallet/wallet-auth.service";
import { mockRevocations, mockSecurity } from "../../../../fixtures/factories";

jest.mock("@simplewebauthn/server", () => {
  const actual = jest.requireActual("@simplewebauthn/server") as object;
  return { ...actual, verifyAuthenticationResponse: jest.fn(), verifyRegistrationResponse: jest.fn() };
});

const PID = "ifal@pid";
const COSE_KEY = Buffer.concat([
  Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
  Buffer.alloc(32, 0x11),
  Buffer.from([0x22, 0x58, 0x20]),
  Buffer.alloc(32, 0x22),
]);

function matches(row: Record<string, any>, where: Record<string, any>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    const value = row[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      if ("gt" in cond && !(value > cond.gt)) return false;
      if ("lt" in cond && !(value < cond.lt)) return false;
      if ("gte" in cond && !(value >= cond.gte)) return false;
      if ("in" in cond && !cond.in.includes(value)) return false;
    } else if (value !== cond) {
      return false;
    }
  }
  return true;
}

function fakeStore() {
  const identities = new Map<string, any>([[PID, { pid: PID, status: "active" }]]);
  const authorities = new Map<string, any>();
  const challenges = new Map<string, any>();
  const credentials = new Map<string, any>();
  const locks = new Map<string, { held: boolean; waiters: Array<() => void> }>();
  let seq = 0;

  const lockState = (key: string) => {
    let state = locks.get(key);
    if (!state) {
      state = { held: false, waiters: [] };
      locks.set(key, state);
    }
    return state;
  };
  const acquire = async (key: string) => {
    const state = lockState(key);
    if (!state.held) {
      state.held = true;
      return;
    }
    await new Promise<void>((resolve) => state.waiters.push(resolve));
  };
  const release = (key: string) => {
    const state = lockState(key);
    const next = state.waiters.shift();
    if (next) next();
    else state.held = false;
  };
  const stage = (row: Record<string, any>, data: Record<string, any>) => Object.assign(row, data);

  const delegates: Record<string, any> = {
    identity: {
      findUnique: async ({ where }: any) => {
        const row = identities.get(where.pid);
        return row ? { ...row } : null;
      },
    },
    profile: { findUnique: async () => ({ displayName: "Peridot" }) },
    authority: {
      findMany: async ({ where }: any) => [...authorities.values()].filter((a) => matches(a, where)).map((a) => ({ ...a })),
      findFirst: async ({ where }: any) => {
        const row = [...authorities.values()].find((a) => matches(a, where));
        return row ? { ...row } : null;
      },
      count: async ({ where }: any) => [...authorities.values()].filter((a) => matches(a, where)).length,
      create: async ({ data }: any) => {
        seq += 1;
        const row = { id: `auth-${seq}`, status: "active", createdAt: new Date(), lastUsedAt: null, ...data };
        authorities.set(row.id, row);
        return { ...row };
      },
      update: async ({ where, data }: any) => {
        const row = [...authorities.values()].find((a) => a.id === where.id);
        if (!row) throw new Error("authority not found");
        stage(row, data);
        return { ...row };
      },
    },
    credentialChallenge: {
      findFirst: async ({ where }: any) => {
        const row = [...challenges.values()].find((c) => matches(c, where));
        return row ? { ...row } : null;
      },
      create: async ({ data }: any) => {
        seq += 1;
        const row = { id: `ch-${seq}`, consumedAt: null, ...data };
        challenges.set(row.id, row);
        return { ...row };
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of challenges.values()) {
          if (matches(row, where)) {
            stage(row, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    identityCredential: {
      findFirst: async ({ where }: any) => {
        const row = [...credentials.values()].find((c) => matches(c, where));
        return row ? { ...row } : null;
      },
      findUnique: async ({ where }: any) => {
        const row = credentials.get(where.id);
        return row ? { ...row } : null;
      },
      count: async ({ where }: any) => [...credentials.values()].filter((c) => matches(c, where)).length,
      delete: async ({ where }: any) => {
        const row = credentials.get(where.id);
        credentials.delete(where.id);
        return row;
      },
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
  return { prisma, authorities, challenges, credentials };
}

function authService(store: ReturnType<typeof fakeStore>, security = mockSecurity()) {
  const config = { get: jest.fn((key: string) => (key === "WEBAUTHN_RP_ID" ? "localhost" : undefined)) };
  const service = new CredentialService(store.prisma as never, config as never, security as never, mockRevocations() as never);
  return { service, security };
}

function seedAuthority(store: ReturnType<typeof fakeStore>, id: string, credentialId = "cred-1") {
  store.authorities.set(id, {
    id,
    pid: PID,
    type: "secp256r1",
    publicKey: COSE_KEY,
    credentialId,
    status: "active",
    createdAt: new Date(),
    lastUsedAt: null,
  });
}

function seedChallenge(
  store: ReturnType<typeof fakeStore>,
  id: string,
  kind: "registration" | "authentication" | "login",
  overrides: Record<string, unknown> = {},
) {
  store.challenges.set(id, {
    id,
    pid: kind === "login" ? null : PID,
    kind,
    challenge: `challenge-${id}`,
    approvalChallenge: null,
    isAdditional: false,
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    ...overrides,
  });
}

const assertion = {
  id: "cred-1",
  rawId: "cred-1",
  response: { clientDataJSON: "y", authenticatorData: "a", signature: "s" },
};
const registration = {
  id: "new-cred",
  rawId: "new-cred",
  response: { clientDataJSON: "y", attestationObject: "z" },
};

async function verifyMocks() {
  const webauthn = await import("@simplewebauthn/server");
  return {
    verifyAuth: webauthn.verifyAuthenticationResponse as jest.Mock,
    verifyReg: webauthn.verifyRegistrationResponse as jest.Mock,
  };
}

describe("H1: resolved { verified: false } is rejected on every verification path", () => {
  beforeEach(async () => {
    const { verifyAuth, verifyReg } = await verifyMocks();
    verifyAuth.mockReset();
    verifyReg.mockReset();
  });

  it("loginFinish rejects verified:false with no authority write or success log", async () => {
    const store = fakeStore();
    seedAuthority(store, "auth-1");
    seedChallenge(store, "login-1", "login");
    const { verifyAuth } = await verifyMocks();
    verifyAuth.mockResolvedValue({ verified: false });
    const { service, security } = authService(store);

    await expect(
      service.loginFinish({ authenticationId: "login-1", credential: assertion }),
    ).rejects.toThrow("Authentication failed verification");
    expect(store.authorities.get("auth-1").lastUsedAt).toBeNull();
    expect(security.log).not.toHaveBeenCalledWith(PID, "credential.login.succeeded", expect.anything());
    expect(security.log).toHaveBeenCalledWith(PID, "credential.login.rejected", expect.objectContaining({ reason: "verification_failed" }));
  });

  it("authenticateFinish rejects verified:false with no authority write or success log", async () => {
    const store = fakeStore();
    seedAuthority(store, "auth-1");
    seedChallenge(store, "authn-1", "authentication");
    const { verifyAuth } = await verifyMocks();
    verifyAuth.mockResolvedValue({ verified: false });
    const { service, security } = authService(store);

    await expect(
      service.authenticateFinish(PID, { authenticationId: "authn-1", credential: assertion }),
    ).rejects.toThrow("Authentication failed verification");
    expect(store.authorities.get("auth-1").lastUsedAt).toBeNull();
    expect(security.log).not.toHaveBeenCalledWith(PID, "credential.authenticated", expect.anything());
  });

  it("additional-enrollment approval rejects verified:false with no authority created", async () => {
    const store = fakeStore();
    seedAuthority(store, "auth-1");
    seedChallenge(store, "reg-1", "registration", {
      isAdditional: true,
      approvalChallenge: "approval-1",
    });
    const { verifyAuth, verifyReg } = await verifyMocks();
    verifyAuth.mockResolvedValue({ verified: false });
    verifyReg.mockResolvedValue({ verified: true, registrationInfo: { credential: { publicKey: COSE_KEY } } });
    const { service, security } = authService(store);

    await expect(
      service.registerFinish(PID, { registrationId: "reg-1", credential: registration, approval: assertion }),
    ).rejects.toThrow("Credential approval failed verification");
    expect(store.authorities.size).toBe(1);
    expect(verifyReg).not.toHaveBeenCalled();
    expect(security.log).not.toHaveBeenCalledWith(PID, "credential.registered", expect.anything());
    expect(security.log).toHaveBeenCalledWith(PID, "credential.register.rejected", expect.objectContaining({ reason: "approval_verification_failed" }));
  });
});

describe("H3: challenge kind binding and enrollment recheck under lock", () => {
  beforeEach(async () => {
    const { verifyAuth, verifyReg } = await verifyMocks();
    verifyAuth.mockReset();
    verifyReg.mockReset();
    verifyReg.mockResolvedValue({ verified: true, registrationInfo: { credential: { publicKey: COSE_KEY } } });
  });

  it("an authentication challenge ID cannot be used as a registrationId", async () => {
    const store = fakeStore();
    seedAuthority(store, "auth-1");
    seedChallenge(store, "authn-1", "authentication");
    const { service } = authService(store);

    await expect(
      service.registerFinish(PID, { registrationId: "authn-1", credential: registration }),
    ).rejects.toThrow(BadRequestException);
    expect(store.authorities.size).toBe(1);
    const { verifyReg } = await verifyMocks();
    expect(verifyReg).not.toHaveBeenCalled();
  });

  it("a registration challenge ID cannot be used as an authenticationId", async () => {
    const store = fakeStore();
    seedAuthority(store, "auth-1");
    seedChallenge(store, "reg-1", "registration");
    const { service } = authService(store);

    await expect(
      service.authenticateFinish(PID, { authenticationId: "reg-1", credential: assertion }),
    ).rejects.toThrow(BadRequestException);
    expect(store.authorities.get("auth-1").lastUsedAt).toBeNull();
    const { verifyAuth } = await verifyMocks();
    expect(verifyAuth).not.toHaveBeenCalled();
  });

  it("a delayed first-registration start cannot add a second key without approval", async () => {
    const store = fakeStore();
    const { service } = authService(store);
    const started = await service.registerStart(PID);
    expect(started.isAdditional).toBe(false);
    // Another enrollment lands before this finish (simulates the concurrent first-enrollment).
    seedAuthority(store, "auth-other", "cred-other");

    await expect(
      service.registerFinish(PID, { registrationId: started.registrationId, credential: registration }),
    ).rejects.toThrow("Existing credential approval required");
    expect(store.authorities.size).toBe(1);
    const { verifyReg } = await verifyMocks();
    expect(verifyReg).not.toHaveBeenCalled();
  });

  it("concurrent finishes on the same registration challenge: exactly one wins", async () => {
    const store = fakeStore();
    seedChallenge(store, "reg-1", "registration");
    const { service } = authService(store);

    const results = await Promise.allSettled([
      service.registerFinish(PID, { registrationId: "reg-1", credential: { ...registration, id: "new-a", rawId: "new-a" } }),
      service.registerFinish(PID, { registrationId: "reg-1", credential: { ...registration, id: "new-b", rawId: "new-b" } }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(store.authorities.size).toBe(1);
  });
});

describe("H4: concurrent revocations/unlinks keep at least one active authority/login method", () => {
  it("concurrent revoke of the last two authorities: one succeeds, one remains", async () => {
    const store = fakeStore();
    seedAuthority(store, "auth-1");
    seedAuthority(store, "auth-2");
    const { service } = authService(store);

    const results = await Promise.allSettled([
      service.revoke(PID, "auth-1"),
      service.revoke(PID, "auth-2"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const active = [...store.authorities.values()].filter((a) => a.status === "active");
    expect(active).toHaveLength(1);
    // Afterward, registration still requires existing-credential approval.
    const started = await service.registerStart(PID);
    expect(started.isAdditional).toBe(true);
    expect(started.approval).not.toBeNull();
  });

  it("both credential unlink implementations share the identity lock (mixed concurrent unlinks leave one)", async () => {
    const store = fakeStore();
    store.credentials.set("c-wallet", { id: "c-wallet", pid: PID, provider: "solana", providerUserId: "Addr", providerCode: "phantom" });
    store.credentials.set("c-google", { id: "c-google", pid: PID, provider: "google", providerUserId: "g1" });
    const security = mockSecurity();
    const identity = new IdentityService(store.prisma as never);
    const wallet = new WalletAuthService(
      store.prisma as never,
      security as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const results = await Promise.allSettled([
      identity.unlinkCredential(PID, "c-google"),
      wallet.unlink(PID, "c-wallet"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(store.credentials.size).toBe(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(
      rejected.reason instanceof BadRequestException || rejected.reason instanceof ConflictException,
    ).toBe(true);
  });

  it("concurrent unlinkCredential calls leave at least one credential", async () => {
    const store = fakeStore();
    store.credentials.set("c-1", { id: "c-1", pid: PID, provider: "google", providerUserId: "g1" });
    store.credentials.set("c-2", { id: "c-2", pid: PID, provider: "email", providerUserId: "a@b.c" });
    const identity = new IdentityService(store.prisma as never);

    const results = await Promise.allSettled([
      identity.unlinkCredential(PID, "c-1"),
      identity.unlinkCredential(PID, "c-2"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(store.credentials.size).toBe(1);
  });
});
