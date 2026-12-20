import { INestApplication, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { Test } from "@nestjs/testing";
import { ThrottlerModule, ThrottlerStorage } from "@nestjs/throttler";
import cookieParser from "cookie-parser";
import request from "supertest";
import { JwtStrategy } from "../../../../../src/modules/identity/services/auth/jwt.strategy";
import { JWT_AUD_SESSION, JWT_ISSUER } from "../../../../../src/shared/app-config";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { SecurityEventService } from "../../../../../src/shared/security/security-event.service";
import { ActivationService } from "../../../../../src/modules/money/services/account/activation.service";
import { AccountController } from "../../../../../src/modules/money/api/account/account.controller";
import { AccountService } from "../../../../../src/modules/money/services/account/account.service";
import { ChainRegistryService } from "../../../../../src/integrations/chain/chain-registry.service";
import { EvmActivationService } from "../../../../../src/modules/money/services/account/evm-activation.service";

const SECRET = "authz-test-access-secret-0123456789abcdef";
const PROGRAM_ID = "9LCZEdXdmLeEyU8Fik2721R28K4xWXTrVd76r4tczNZY";

function token(sub: string, extra: Record<string, unknown> = {}) {
  return new JwtService({}).signAsync({ sub, type: "access", ...extra }, { secret: SECRET, issuer: JWT_ISSUER, audience: JWT_AUD_SESSION });
}

describe("Account authorization & abuse cases (routes)", () => {
  let app: INestApplication;
  let storage: ThrottlerStorage;
  let state: { identities: Map<string, string>; chains: Map<string, Record<string, unknown>> };

  beforeAll(async () => {
    state = { identities: new Map(), chains: new Map() };
    const prisma = {
      identity: {
        findUnique: jest.fn(async ({ where }: { where: { pid: string } }) => {
          const status = state.identities.get(where.pid);
          return status ? { status } : null;
        }),
      },
      pidApp: { findUnique: jest.fn(async () => ({ isActive: true })) },
      chainAccount: {
        findFirst: jest.fn(async ({ where }: { where: { pid: string } }) => {
          const rows = [...state.chains.values()].filter((r) => r.pid === where.pid);
          return (rows[0] as Record<string, unknown> | undefined) ?? null;
        }),
        findMany: jest.fn(async ({ where }: { where: { pid: string } }) =>
          [...state.chains.values()].filter((r) => r.pid === where.pid),
        ),
        create: jest.fn(async ({ data }: { data: { pid: string } }) => {
          const row = {
            id: `chain-${data.pid}`,
            pid: data.pid,
            chainId: "chain-sol",
            chain: { namespace: "solana", reference: "ref", isTestnet: true },
            address: `addr-${data.pid}`,
            accountType: "smart_account",
            status: "active",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          state.chains.set(row.id, row);
          return row;
        }),
      },
      chain: {
        findUnique: jest.fn(async () => ({ id: "chain-sol" })),
      },
      // B1 (ANT-866): rows bind the claiming key — a registered passkey
      // seeds the Solana row; without one the wallet defers (404 until
      // a credential exists).
      authority: {
        findFirst: jest.fn(async () => ({
          publicKey: Buffer.from(
            "a5010203262001215820c728cac553ac9c7e6741694959adfbc1b5466df7071c8ea40fa05782c9628b8422582074d2fa89ce2b706497759bb98da015280bb379675f3476a378a6ce8a220ba639",
            "hex",
          ),
        })),
      },
      securityEvent: { create: jest.fn(async () => ({})) },
    };

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ name: "default", ttl: 60000, limit: 100 }])],
      controllers: [AccountController],
      providers: [
        AccountService,
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(),
            getOrThrow: jest.fn((key: string) => (key === "PID_PROGRAM_ID" ? PROGRAM_ID : SECRET)),
          },
        },
        { provide: PrismaService, useValue: prisma },
        { provide: SecurityEventService, useValue: { log: jest.fn(async () => undefined) } },
        {
          provide: ChainRegistryService,
          useValue: {
            activeChains: jest.fn(async () => []),
            deployableEvmChains: jest.fn(async () => []),
            deploymentFor: jest.fn(async () => null),
            chainByReference: jest.fn(async () => undefined),
            rpcUrlForReference: jest.fn(async () => "http://localhost:8545"),
            solanaChainIdOrThrow: jest.fn(async () => "chain-sol"),
            solanaChain: jest.fn(async () => undefined),
            solanaRpcUrl: jest.fn(async () => "https://api.devnet.solana.com"),
            solanaProgramId: jest.fn(async () => PROGRAM_ID),
            selectionFromReferenceOrThrow: jest.fn(async () => undefined),
            invalidate: jest.fn(),
          },
        },
        { provide: ActivationService, useValue: { activate: jest.fn(), viewOf: jest.fn(), poll: jest.fn() } },
        { provide: EvmActivationService, useValue: { activate: jest.fn(), viewOf: jest.fn(), poll: jest.fn() } },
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
    state.chains.clear();
    (storage as unknown as { storage: Map<unknown, unknown> }).storage.clear();
  });

  it("rejects a request with no access cookie", async () => {
    await request(app.getHttpServer()).get("/v1/account").expect(401);
  });

  it("rejects a token for an unknown PID", async () => {
    const t = await token("pid_does_not_exist");
    await request(app.getHttpServer()).get("/v1/account").set("Cookie", `pid_access=${t}`).expect(401);
  });

  it("creates the wallet with a smart_account chain row", async () => {
    state.identities.set("pid_a", "active");
    const t = await token("pid_a");

    // ANT-367: cookie-authed writes require an allowlisted Origin (browsers always send one).
    // localhost:3302 = this spec's mock WALLET_URL (cookieExtractor walletOrigin + CSRF allowlist).
    const res = await request(app.getHttpServer()).post("/v1/account").set("Cookie", `pid_access=${t}`).set("Origin", "http://localhost:3302").expect(200);

    expect(res.body).toHaveLength(1);
    expect(res.body[0].accountType).toBe("smart_account");
    expect(res.body[0]).not.toHaveProperty("pid");
  });

  it("rejects a machine (app) token on account writes (ANT-233 F1)", async () => {
    state.identities.set("pid_a", "active");
    const t = await token("pid_a", { app: "pidapp_x" });
    await request(app.getHttpServer()).post("/v1/account").set("Cookie", `pid_access=${t}`).set("Origin", "http://localhost:3302").expect(403);
  });

  it("never returns another PID's wallet (isolation by construction — no ids in routes)", async () => {
    state.identities.set("pid_a", "active");
    state.identities.set("pid_b", "active");
    const tA = await token("pid_a");
    const tB = await token("pid_b");

    await request(app.getHttpServer()).post("/v1/account").set("Cookie", `pid_access=${tA}`).set("Origin", "http://localhost:3302").expect(200);

    await request(app.getHttpServer()).get("/v1/account").set("Cookie", `pid_access=${tB}`).expect(404);
    const resA = await request(app.getHttpServer()).get("/v1/account").set("Cookie", `pid_access=${tA}`).expect(200);
    expect(resA.body).toHaveLength(1);
  });

  it("returns 404 when the PID has no wallet yet", async () => {
    state.identities.set("pid_a", "active");
    const t = await token("pid_a");

    await request(app.getHttpServer()).get("/v1/account").set("Cookie", `pid_access=${t}`).expect(404);
  });

  it("GET /v1/account/chains is scoped to the caller too", async () => {
    state.identities.set("pid_b", "active");
    const tB = await token("pid_b");

    await request(app.getHttpServer()).get("/v1/account/chains").set("Cookie", `pid_access=${tB}`).expect(404);
  });
});