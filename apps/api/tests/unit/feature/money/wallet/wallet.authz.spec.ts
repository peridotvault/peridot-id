import { INestApplication, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { Test } from "@nestjs/testing";
import { ThrottlerModule, ThrottlerStorage } from "@nestjs/throttler";
import cookieParser from "cookie-parser";
import request from "supertest";
import { JwtStrategy } from "../../../../../src/modules/identity/services/auth/jwt.strategy";
import { JWT_AUD_REFRESH, JWT_AUD_SESSION, JWT_ISSUER } from "../../../../../src/shared/app-config";
import { ChainRegistryService } from "../../../../../src/integrations/chain/chain-registry.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { SecurityEventService } from "../../../../../src/shared/security/security-event.service";
import { SponsoredWithdrawService } from "../../../../../src/modules/money/services/wallet/sponsored-withdraw.service";
import { AgentPaymentDispatchGate } from "../../../../../src/modules/money/services/agent-payments/agent-payment-dispatch.gate";
import { RotateService } from "../../../../../src/modules/money/services/wallet/rotate.service";
import { WalletController } from "../../../../../src/modules/money/api/wallet/wallet.controller";
import { WalletService } from "../../../../../src/modules/money/services/wallet/wallet.service";
import { SwapService } from "../../../../../src/modules/money/services/wallet/swap.service";
import { EvmSwapService } from "../../../../../src/modules/money/services/wallet/evm-swap.service";
import { RebalancePreferenceService } from "../../../../../src/modules/money/services/wallet/rebalance-preference.service";
import { RelayerIdempotencyService } from "../../../../../src/modules/money/services/relayer/relayer-idempotency.service";
import { CircuitBreakerService } from "../../../../../src/modules/money/services/relayer/circuit-breaker.service";
import { RevocationMonitor } from "../../../../../src/shared/revocation-monitor.service";
import { mockIdempotency, mockBreaker, mockRevocations } from "../../../../fixtures/factories";

// SponsoredWithdrawService lazily requires pid-solana at runtime; stub it so route tests
// that reach the service don't try to load the real @solana/web3.js graph in Jest.
jest.mock("@peridotvault/pid-solana", () => ({
  Keypair: { fromSecretKey: jest.fn(() => ({ publicKey: { toBase58: () => "relayer" } })) },
  PublicKey: class { toBase58() { return "x"; } },
  SolanaAdapter: jest.fn(),
  SolanaRpc: jest.fn(),
  fromHex: jest.fn((s: string) => Uint8Array.from(Buffer.from(s, "hex"))),
}));

const SECRET = "authz-test-access-secret-0123456789abcdef";
const PUBLIC_FIELDS = ["id", "chain", "address", "status", "createdAt"];

type WalletRow = Record<string, unknown> & { address: string };

function pick<T extends Record<string, unknown>>(row: T, select?: Record<string, boolean>): T {
  if (!select) return row;
  return Object.fromEntries(Object.entries(select).map(([k, v]) => [k, v ? row[k] : undefined])) as T;
}

describe("Wallet authorization & abuse cases (routes)", () => {
  let app: INestApplication;
  let storage: ThrottlerStorage;
  let state: { identities: Map<string, string>; wallets: Map<string, WalletRow> };

  const token = (sub: string, extra: Record<string, unknown> = {}) =>
    new JwtService({}).signAsync({ sub, type: "access", ...extra }, { secret: SECRET, issuer: JWT_ISSUER, audience: JWT_AUD_SESSION });

  beforeAll(async () => {
    state = { identities: new Map(), wallets: new Map() };
    const prisma = {
      identity: {
        findUnique: jest.fn(async ({ where }: { where: { pid: string } }) => {
          const status = state.identities.get(where.pid);
          return status ? { status } : null;
        }),
      },
      pidApp: { findUnique: jest.fn(async () => ({ isActive: true })) },
      pidAccount: {
        findFirst: jest.fn(async ({ where }: { where: { pid: string; status?: string } }) => {
          const row = state.wallets.get(where.pid);
          if (!row) return null;
          return {
            id: `acc-${where.pid}`,
            pid: where.pid,
            status: "active",
            version: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
            chainAccounts: [{ ...row, id: row.id, accountId: `acc-${where.pid}`, chain: row.chain }],
          };
        }),
        create: jest.fn(async ({ data }: { data: { pid: string } }) => ({
          id: `acc-${data.pid}`,
          pid: data.pid,
          status: "active",
          version: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
      },
      chainAccount: {
        findFirst: jest.fn(async ({ where }: { where: { pid: string; accountType: string } }) => {
          const row = state.wallets.get(where.pid);
          return row || null;
        }),
        create: jest.fn(
          async ({ data, select }: { data: { pid: string; chainId: string; address: string; accountType: string }; select: Record<string, boolean> }) => {
            const row: WalletRow = {
              id: `w-${data.pid}`,
              pid: data.pid,
              chain: { namespace: "solana" },
              address: data.address,
              status: "active",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
            state.wallets.set(data.pid, row);
            return pick(row, select);
          },
        ),
      },
      chain: {
        findUnique: jest.fn(async () => ({ id: "chain-sol" })),
      },
    };

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ name: "default", ttl: 60000, limit: 100 }])],
      controllers: [WalletController],
      providers: [
        WalletService,
        SponsoredWithdrawService,
        { provide: RotateService, useValue: {} },
        { provide: SwapService, useValue: {} },
        { provide: EvmSwapService, useValue: {} },
        { provide: RebalancePreferenceService, useValue: {} },
        { provide: RelayerIdempotencyService, useValue: mockIdempotency() },
        { provide: CircuitBreakerService, useValue: mockBreaker() },
        { provide: AgentPaymentDispatchGate, useValue: {} },
        { provide: RevocationMonitor, useValue: mockRevocations() },
        JwtStrategy,
        {
          provide: ChainRegistryService,
          useValue: {
            solanaChainIdOrThrow: jest.fn(async () => "chain-sol"),
            solanaChain: jest.fn(async () => undefined),
            solanaRpcUrl: jest.fn(async () => "https://api.devnet.solana.com"),
            solanaProgramId: jest.fn(async () => "CiwLJ1hMNjSRdZj2yMVt9BseRTjVd4pjz7Mxr9yXf6NT"),
            selectionFromReferenceOrThrow: jest.fn(async () => undefined),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(), getOrThrow: jest.fn(() => SECRET) },
        },
        { provide: PrismaService, useValue: prisma },
        { provide: SecurityEventService, useValue: { log: jest.fn(async () => undefined) } },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    storage = app.get(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    state.identities.clear();
    state.wallets.clear();
    (storage as unknown as { storage: Map<unknown, unknown> }).storage.clear();
  });

  it("rejects a request with no access cookie", async () => {
    await request(app.getHttpServer()).get("/v1/wallet/me").expect(401);
  });

  it("rejects a forged access token", async () => {
    await request(app.getHttpServer())
      .get("/v1/wallet/me")
      .set("Cookie", "pid_access=forged.token.value")
      .expect(401);
  });

  it("rejects an expired access token", async () => {
    state.identities.set("pid_a", "active");
    const t = await token("pid_a", { exp: Math.floor(Date.now() / 1000) - 60 });
    await request(app.getHttpServer()).get("/v1/wallet/me").set("Cookie", `pid_access=${t}`).expect(401);
  });

  it("rejects a refresh-typed token on wallet routes", async () => {
    state.identities.set("pid_a", "active");
    // Fully-formed claims (iss + refresh aud): exercises the validate()
    // belt-and-braces type check, not just the passport-jwt aud layer.
    const t = await new JwtService({}).signAsync(
      { sub: "pid_a", type: "refresh" },
      { secret: SECRET, issuer: JWT_ISSUER, audience: JWT_AUD_REFRESH },
    );
    await request(app.getHttpServer()).get("/v1/wallet/me").set("Cookie", `pid_access=${t}`).expect(401);
  });

  it("rejects a token for a suspended PID", async () => {
    state.identities.set("pid_a", "suspended");
    const t = await token("pid_a");
    await request(app.getHttpServer()).get("/v1/wallet/me").set("Cookie", `pid_access=${t}`).expect(401);
  });

  it("rejects a token for a deleted PID", async () => {
    state.identities.set("pid_a", "deleted");
    const t = await token("pid_a");
    await request(app.getHttpServer()).get("/v1/wallet/me").set("Cookie", `pid_access=${t}`).expect(401);
  });

  it("rejects a token for an unknown PID", async () => {
    const t = await token("pid_does_not_exist");
    await request(app.getHttpServer()).get("/v1/wallet/me").set("Cookie", `pid_access=${t}`).expect(401);
  });

  it("returns 404 for a valid token with no wallet", async () => {
    state.identities.set("pid_a", "active");
    const t = await token("pid_a");
    await request(app.getHttpServer()).get("/v1/wallet/me").set("Cookie", `pid_access=${t}`).expect(404);
  });

  it("returns only public wallet fields for the authenticated PID", async () => {
    state.identities.set("pid_a", "active");
    state.wallets.set("pid_a", {
      id: "w1",
      pid: "pid_a",
      chain: { namespace: "solana" },      address: "addr-1",
      status: "active",
      createdAt: "2026-08-10T12:00:00.000Z",
      updatedAt: "2026-08-10T12:00:00.000Z",
    });
    const t = await token("pid_a");

    const res = await request(app.getHttpServer()).get("/v1/wallet/me").set("Cookie", `pid_access=${t}`).expect(200);

    expect(Object.keys(res.body).sort()).toEqual([...PUBLIC_FIELDS].sort());
    expect(res.body).toEqual({ id: "w1", chain: "solana", address: "addr-1", status: "active", createdAt: "2026-08-10T12:00:00.000Z" });
  });

  it("never returns another PID's wallet (no IDOR)", async () => {
    state.identities.set("pid_a", "active");
    state.identities.set("pid_b", "active");
    state.wallets.set("pid_a", {
      id: "w1",
      chain: { namespace: "solana" },      address: "addr-1",
      status: "active",
      createdAt: "2026-08-10T12:00:00.000Z",
    });
    const tB = await token("pid_b");

    await request(app.getHttpServer()).get("/v1/wallet/me").set("Cookie", `pid_access=${tB}`).expect(404);
  });

  it("creates a wallet for the authenticated PID only", async () => {
    state.identities.set("pid_a", "active");
    const t = await token("pid_a");

    const res = await request(app.getHttpServer())
      .post("/v1/wallet")
      .set("Cookie", `pid_access=${t}`)
      // ANT-367: cookie-authed writes require an allowlisted Origin (browsers always send one).
      // localhost:3302 = this spec's mock WALLET_URL (cookieExtractor walletOrigin + CSRF allowlist).
      .set("Origin", "http://localhost:3302")
      .send({ address: "addr-new" })
      .expect(200);

    expect(res.body.chain).toBe("solana");
    expect(res.body.address).toBe("addr-new");
    expect(res.body).not.toHaveProperty("pid");
    expect(state.wallets.get("pid_a")?.address).toBe("addr-new");
  });

  it("rejects a machine (app) token on user-wallet writes (ANT-233 F1)", async () => {
    state.identities.set("pid_a", "active");
    const t = await token("pid_a", { app: "pidapp_x" });
    await request(app.getHttpServer())
      .post("/v1/wallet")
      .set("Cookie", `pid_access=${t}`)
      // ANT-367: cookie-authed writes require an allowlisted Origin (browsers always send one).
      // localhost:3302 = this spec's mock WALLET_URL (cookieExtractor walletOrigin + CSRF allowlist).
      .set("Origin", "http://localhost:3302")
      .send({ address: "addr-new" })
      .expect(403);
  });

  it("returns the existing wallet on a duplicate create (no replay beyond cardinality)", async () => {
    state.identities.set("pid_a", "active");
    state.wallets.set("pid_a", {
      id: "w1",
      chain: { namespace: "solana" },      address: "addr-1",
      status: "active",
      createdAt: "2026-08-10T12:00:00.000Z",
    });
    const t = await token("pid_a");

    const res = await request(app.getHttpServer())
      .post("/v1/wallet")
      .set("Cookie", `pid_access=${t}`)
      // ANT-367: cookie-authed writes require an allowlisted Origin (browsers always send one).
      // localhost:3302 = this spec's mock WALLET_URL (cookieExtractor walletOrigin + CSRF allowlist).
      .set("Origin", "http://localhost:3302")
      .send({ address: "addr-2" })
      .expect(200);

    expect(res.body.id).toBe("w1");
    expect(res.body.address).toBe("addr-1");
  });

  it("rejects an empty address with 400", async () => {
    state.identities.set("pid_a", "active");
    const t = await token("pid_a");

    await request(app.getHttpServer())
      .post("/v1/wallet")
      .set("Cookie", `pid_access=${t}`)
      // ANT-367: cookie-authed writes require an allowlisted Origin (browsers always send one).
      // localhost:3302 = this spec's mock WALLET_URL (cookieExtractor walletOrigin + CSRF allowlist).
      .set("Origin", "http://localhost:3302")
      .send({ address: "" })
      .expect(400);
  });

  it("returns 400 (not 500) when the sponsored-withdraw body is missing the assertion", async () => {
    // Regression: `whitelist: true` strips undecorated fields; a missing assertion used
    // to reach the service as `undefined` and throw a 500 TypeError.
    state.identities.set("pid_a", "active");
    const t = await token("pid_a");

    const res = await request(app.getHttpServer())
      .post("/v1/wallet/withdraw")
      .set("Cookie", `pid_access=${t}`)
      // ANT-367: cookie-authed writes require an allowlisted Origin (browsers always send one).
      // localhost:3302 = this spec's mock WALLET_URL (cookieExtractor walletOrigin + CSRF allowlist).
      .set("Origin", "http://localhost:3302")
      .send({
        asset: "SOL",
        to: "DeSt1111111111111111111111111111111111111",
        amount: "1000000",
        nonce: "0",
        expiry: 4100000000,
        quotedNetworkFeeLamports: "7500",
        feePolicyVersion: 1,
      })
      .expect(400);
    expect(JSON.stringify(res.body)).toMatch(/assertion/);
  });

  it("accepts a well-formed sponsored-withdraw body (validation passes through)", async () => {
    state.identities.set("pid_a", "active");
    const t = await token("pid_a");
    // Mock prisma so the service gets past account resolution — we only assert validation
    // succeeds (the request is neither a 400 for the shape nor a raw TypeError).
    await request(app.getHttpServer())
      .post("/v1/wallet/withdraw")
      .set("Cookie", `pid_access=${t}`)
      // ANT-367: cookie-authed writes require an allowlisted Origin (browsers always send one).
      // localhost:3302 = this spec's mock WALLET_URL (cookieExtractor walletOrigin + CSRF allowlist).
      .set("Origin", "http://localhost:3302")
      .send({
        asset: "SOL",
        to: "DeSt1111111111111111111111111111111111111",
        amount: "1000000",
        nonce: "0",
        expiry: 4100000000,
        feePolicyVersion: 2,
        quotedNetworkFeeLamports: "7500",
        maxTotalFeeLamports: "15000",
        assertion: { id: "cred-1", signature: "A".repeat(86), authenticatorData: "B".repeat(50), clientDataJSON: "C".repeat(60) },
      })
      .expect(404); // reaches the service; mock has no account → NotFound, not a validation 400.
  });

  it("returns 400 when the sponsored-withdraw body is missing maxTotalFee (no silent default)", async () => {
    // Spec edge case 2: an intent without maxTotalFee is rejected, never defaulted.
    state.identities.set("pid_a", "active");
    const t = await token("pid_a");
    const res = await request(app.getHttpServer())
      .post("/v1/wallet/withdraw")
      .set("Cookie", `pid_access=${t}`)
      .set("Origin", "http://localhost:3302")
      .send({
        asset: "SOL",
        to: "DeSt1111111111111111111111111111111111111",
        amount: "1000000",
        nonce: "0",
        expiry: 4100000000,
        feePolicyVersion: 2,
        quotedNetworkFeeLamports: "7500",
        assertion: { id: "cred-1", signature: "A".repeat(86), authenticatorData: "B".repeat(50), clientDataJSON: "C".repeat(60) },
      })
      .expect(400);
    expect(JSON.stringify(res.body)).toMatch(/Max total fee/);
  });

  it("rejects rotate without an access cookie and validates the rotate body", async () => {
    await request(app.getHttpServer()).post("/v1/wallet/rotate").expect(401);
    state.identities.set("pid_a", "active");
    const t = await token("pid_a");
    const res = await request(app.getHttpServer())
      .post("/v1/wallet/rotate")
      .set("Cookie", `pid_access=${t}`)
      // ANT-367: cookie-authed writes require an allowlisted Origin (browsers always send one).
      // localhost:3302 = this spec's mock WALLET_URL (cookieExtractor walletOrigin + CSRF allowlist).
      .set("Origin", "http://localhost:3302")
      .send({
        oldCredentialId: "cred-old",
        newCredentialId: "cred-new",
        nonce: "0",
        expiry: 4100000000,
      })
      .expect(400);
    expect(JSON.stringify(res.body)).toMatch(/assertion/);
  });
});
