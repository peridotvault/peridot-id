// M3/M4 HTTP resource-access matrix: a default `pid-sso` read token may read
// identity/profile only; balances, ledger and credential lists are denied.
// M4: app-bound tokens stop validating once the app is disabled.
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { sign } from "jsonwebtoken";
import request from "supertest";
import { THROTTLER_CONFIG } from "../../../../../src/app.module";
import { JwtStrategy } from "../../../../../src/modules/identity/services/auth/jwt.strategy";
import { IdentityController } from "../../../../../src/modules/identity/api/identity/identity.controller";
import { IdentityService } from "../../../../../src/modules/identity/services/identity/identity.service";
import { ProfileController } from "../../../../../src/modules/profile/api/profile/profile.controller";
import { ProfileService } from "../../../../../src/modules/profile/services/profile/profile.service";
import { CredentialController } from "../../../../../src/modules/identity/api/credentials/credential.controller";
import { CredentialService } from "../../../../../src/modules/identity/services/credentials/credential.service";
import { FiatLedgerController } from "../../../../../src/modules/money/api/fiat/fiat-ledger.controller";
import { FiatLedgerService } from "../../../../../src/modules/money/services/fiat/fiat-ledger.service";
import { FiatLedgerChainService } from "../../../../../src/modules/money/services/fiat/fiat-ledger-chain.service";
import { FiatLedgerEventsService } from "../../../../../src/modules/money/services/fiat/fiat-ledger-events.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { JWT_AUD_APP, JWT_AUD_SESSION, JWT_AUD_SSO, JWT_ISSUER } from "../../../../../src/shared/app-config";

const ACCESS_SECRET = "sso-matrix-test-access-secret";
const PID = "ifal@pid";
const APP = "pidapp_matrix";

function token(overrides: Record<string, unknown>) {
  return sign(
    { sub: PID, type: "access", iss: JWT_ISSUER, aud: JWT_AUD_SSO, ...overrides },
    ACCESS_SECRET,
    { expiresIn: "1h" },
  );
}

describe("M3/M4 HTTP resource-access matrix", () => {
  let app: INestApplication;
  let appActive = true;
  const config = {
    get: jest.fn((key: string, def?: unknown) => {
      const values: Record<string, unknown> = {
        JWT_ACCESS_SECRET: ACCESS_SECRET,
        WALLET_URL: "http://localhost:3302",
        API_URL: "http://localhost:3300",
      };
      return values[key] ?? def;
    }),
    getOrThrow: jest.fn((key: string) => {
      if (key === "JWT_ACCESS_SECRET") return ACCESS_SECRET;
      return undefined;
    }),
  };
  const prisma: Record<string, any> = {
    identity: { findUnique: jest.fn(async () => ({ status: "active", role: "user" })) },
    pidApp: {
      findUnique: jest.fn(async ({ where }: any) => ({
        clientId: where.clientId,
        isActive: where.clientId === APP ? appActive : false,
      })),
    },
  };

  beforeEach(async () => {
    appActive = true;
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_CONFIG), PassportModule.register({ session: false })],
      controllers: [IdentityController, ProfileController, CredentialController, FiatLedgerController],
      providers: [
        JwtStrategy,
        { provide: ConfigService, useValue: config },
        { provide: PrismaService, useValue: prisma },
        { provide: IdentityService, useValue: {
          getMe: jest.fn(async () => ({ pid: PID, status: "active", role: "user", createdAt: new Date() })),
          listCredentials: jest.fn(async () => []),
        } },
        { provide: ProfileService, useValue: { getMe: jest.fn(async () => ({ pid: PID, displayName: "Ifal" })) } },
        { provide: CredentialService, useValue: { list: jest.fn(async () => []) } },
        { provide: FiatLedgerService, useValue: {
          balance: jest.fn(async () => ({ balance: "1000" })),
          journal: jest.fn(async () => ({ entries: [] })),
        } },
        { provide: FiatLedgerChainService, useValue: {} },
        { provide: FiatLedgerEventsService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterEach(async () => app?.close());

  const get = (path: string, bearer: string) =>
    request(app.getHttpServer()).get(path).set("authorization", `Bearer ${bearer}`);

  it("default SSO read token: identity/profile allowed, financial and credential reads denied", async () => {
    const sso = token({ scope: "read", app: APP });
    for (const path of ["/v1/identity/me", "/v1/profile/me"]) {
      const res = await get(path, sso);
      expect(res.status).toBe(200);
    }
    for (const path of [
      "/v1/identity/credentials",
      "/v1/credentials",
      "/v1/fiat/balance",
      "/v1/fiat/ledger",
    ]) {
      const res = await get(path, sso);
      expect(res.status).toBe(403);
    }
    const write = await request(app.getHttpServer())
      .patch("/v1/profile")
      .set("authorization", `Bearer ${sso}`)
      .send({ displayName: "x" });
    expect(write.status).toBe(403);
  });

  it("first-party session and machine app tokens keep their existing financial reads", async () => {
    const session = token({ aud: JWT_AUD_SESSION });
    expect((await get("/v1/fiat/balance", session)).status).toBe(200);
    expect((await get("/v1/identity/credentials", session)).status).toBe(200);
    const machine = token({ aud: JWT_AUD_APP, app: APP });
    expect((await get("/v1/fiat/balance", machine)).status).toBe(200);
    expect((await get("/v1/fiat/ledger", machine)).status).toBe(200);
  });

  it("M4: disabling the app rejects its previously issued app-bound tokens", async () => {
    const sso = token({ scope: "read", app: APP });
    expect((await get("/v1/identity/me", sso)).status).toBe(200);
    appActive = false;
    const res = await get("/v1/identity/me", sso);
    expect(res.status).toBe(401);
    const machine = token({ aud: JWT_AUD_APP, app: APP });
    expect((await get("/v1/fiat/balance", machine)).status).toBe(401);
  });
});
