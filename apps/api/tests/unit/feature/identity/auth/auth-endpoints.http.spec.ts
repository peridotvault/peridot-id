// H2 (confidential-client-only app tokens) + M2 (non-skippable auth throttle)
// driven over real HTTP through AuthController, real PidAppsService and
// real AuthService token issuance, with only persistence/side services stubbed.
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { Test } from "@nestjs/testing";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { APP_GUARD } from "@nestjs/core";
import { sign } from "jsonwebtoken";
import request from "supertest";
import { THROTTLER_CONFIG } from "../../../../../src/app.module";
import { AuthController } from "../../../../../src/modules/identity/api/auth/auth.controller";
import { AuthService } from "../../../../../src/modules/identity/services/auth/auth.service";
import { PidAppsService } from "../../../../../src/modules/identity/services/auth/apps.service";
import { SsoService } from "../../../../../src/modules/identity/services/auth/sso.service";
import { ClaimService } from "../../../../../src/modules/identity/services/auth/claim.service";
import { EmailOtpService } from "../../../../../src/modules/identity/services/auth/email/email-otp.service";
import { ProvidersService } from "../../../../../src/modules/identity/services/auth/providers.service";
import { UsageService } from "../../../../../src/modules/identity/services/usage/usage.service";
import { CredentialService } from "../../../../../src/modules/identity/services/credentials/credential.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { JWT_ACCESS_AUDIENCES, JWT_ISSUER } from "../../../../../src/shared/app-config";

const ACCESS_SECRET = "auth-endpoints-test-access-secret";
const OWNER = "owner@pid";
const SECRET = "pidsk_confidential_secret_value_123456";

function configValue(key: string, def?: unknown): unknown {
  const values: Record<string, unknown> = {
    JWT_ACCESS_SECRET: ACCESS_SECRET,
    JWT_REFRESH_SECRET: "auth-endpoints-test-refresh-secret",
    ACCESS_TOKEN_TTL: "15m",
    REFRESH_TOKEN_TTL: "30d",
    COOKIE_SECURE: "false",
    COOKIE_DOMAIN: "localhost",
    COOKIE_SAMESITE: "lax",
    API_URL: "http://localhost:3300",
    WALLET_URL: "http://localhost:3302",
  };
  return values[key] ?? def;
}

async function buildApp(opts: { apps: Record<string, any>[]; emailRequestLimit?: number }) {
  const apps = new Map<string, any>(opts.apps.map((a) => [a.clientId, { providerSettings: [], ...a }]));
  const emailRequest = jest.fn(async () => ({ ok: true as const }));
  const prisma: Record<string, any> = {
    pidApp: {
      findUnique: jest.fn(async ({ where }: any) => apps.get(where.clientId) ?? null),
      update: jest.fn(async ({ where, data }: any) => {
        const row = [...apps.values()].find((a) => a.id === where.clientId || a.clientId === where.clientId);
        if (row) Object.assign(row, data);
        return row;
      }),
    },
  };
  const config = { get: jest.fn((k: string, d?: unknown) => configValue(k, d)), getOrThrow: jest.fn((k: string) => configValue(k)) };
  const jwt = new JwtService({});
  const security = { log: jest.fn(async () => undefined) };
  const authService = new AuthService(prisma as never, jwt, config as never, security as never);
  const moduleRef = await Test.createTestingModule({
    imports: [ThrottlerModule.forRoot(THROTTLER_CONFIG)],
    controllers: [AuthController],
    providers: [
      { provide: ConfigService, useValue: config },
      { provide: PrismaService, useValue: prisma },
      { provide: AuthService, useValue: authService },
      { provide: JwtService, useValue: jwt },
      { provide: CredentialService, useValue: {} },
      { provide: SsoService, useValue: {} },
      { provide: ClaimService, useValue: {} },
      { provide: EmailOtpService, useValue: { request: emailRequest } },
      { provide: PidAppsService, useFactory: () => new PidAppsService(prisma as never, config as never) },
      { provide: ProvidersService, useValue: { assertUsable: jest.fn(async () => undefined) } },
      { provide: UsageService, useValue: {} },
      // Mirror production: throttling is the global APP_GUARD only (no double count).
      { provide: APP_GUARD, useClass: ThrottlerGuard },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return { app, prisma, emailRequest };
}

describe("H2: POST /v1/auth/token is confidential-client-only", () => {
  let app: INestApplication;
  let publicApp: Record<string, any>;
  let confidentialApp: Record<string, any>;
  let expiredApp: Record<string, any>;

  beforeEach(async () => {
    publicApp = {
      id: "a-public", clientId: "pidapp_publicsecretless", ownerPid: OWNER, name: "Public",
      isActive: true, allowedOrigins: ["https://public.example"], isVerified: false,
      clientSecretHash: null, clientSecretExpiresAt: null, prevClientSecretHash: null, prevClientSecretExpiresAt: null,
    };
    confidentialApp = {
      id: "a-conf", clientId: "pidapp_confidential", ownerPid: OWNER, name: "Conf",
      isActive: true, allowedOrigins: ["https://conf.example"], isVerified: false,
      clientSecretHash: PidAppsService.hashSecret(SECRET), clientSecretExpiresAt: new Date(Date.now() + 3600_000),
      prevClientSecretHash: null, prevClientSecretExpiresAt: null,
    };
    expiredApp = {
      ...confidentialApp, id: "a-exp", clientId: "pidapp_expired",
      clientSecretExpiresAt: new Date(Date.now() - 1000),
    };
    ({ app } = await buildApp({ apps: [publicApp, confidentialApp, expiredApp] }));
  });
  afterEach(async () => app?.close());

  it("rejects a real secret-less (public) app for both fiat scopes and unscoped tokens", async () => {
    for (const body of [
      { clientId: publicApp.clientId, scope: "fiat:transfer" },
      { clientId: publicApp.clientId, scope: "fiat:payment" },
      { clientId: publicApp.clientId },
      { clientId: publicApp.clientId, clientSecret: "", scope: "fiat:transfer" },
      { clientId: publicApp.clientId, clientSecret: "anything", scope: "fiat:transfer" },
    ]) {
      const res = await request(app.getHttpServer()).post("/v1/auth/token").send(body);
      expect(res.status).toBe(401);
      expect(res.body.message).toBe("Invalid client");
    }
  });

  it("still mints a scoped machine token for a confidential app with the right secret", async () => {
    const res = await request(app.getHttpServer())
      .post("/v1/auth/token")
      .send({ clientId: confidentialApp.clientId, clientSecret: SECRET, scope: "fiat:transfer" });
    expect(res.status).toBe(200);
    expect(typeof res.body.accessToken).toBe("string");
    const payload = JSON.parse(Buffer.from(res.body.accessToken.split(".")[1], "base64url").toString("utf8"));
    expect(payload).toMatchObject({ sub: OWNER, type: "access", app: confidentialApp.clientId, scope: "fiat:transfer", iss: JWT_ISSUER, aud: "pid-app" });
  });

  it("rejects missing/wrong secret and expired secrets with the same uniform 401", async () => {
    for (const body of [
      { clientId: confidentialApp.clientId, scope: "fiat:transfer" },
      { clientId: confidentialApp.clientId, clientSecret: "wrong", scope: "fiat:transfer" },
      { clientId: expiredApp.clientId, clientSecret: SECRET, scope: "fiat:transfer" },
    ]) {
      const res = await request(app.getHttpServer()).post("/v1/auth/token").send(body);
      expect(res.status).toBe(401);
      expect(res.body.message).toBe("Invalid client");
    }
  });
});

describe("M2: auth throttle tier is not skipped by an unrelated authenticated session", () => {
  const OLD = process.env.JWT_ACCESS_SECRET;
  let app: INestApplication;
  let emailRequest: jest.Mock;

  beforeEach(async () => {
    process.env.JWT_ACCESS_SECRET = ACCESS_SECRET;
    ({ app, emailRequest } = await buildApp({ apps: [] }));
  });
  afterEach(async () => {
    await app?.close();
    if (OLD === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = OLD;
  });

  const sessionToken = () =>
    sign(
      { sub: "unrelated@pid", type: "access", iss: JWT_ISSUER, aud: JWT_ACCESS_AUDIENCES[0] },
      ACCESS_SECRET,
      { expiresIn: "1h" },
    );

  async function fire() {
    return request(app.getHttpServer())
      .post("/v1/auth/email/start")
      .set("authorization", `Bearer ${sessionToken()}`)
      .send({ email: "target@example.com" });
  }

  it("a valid unrelated Bearer token does not bypass the route's OTP throttle (10/min)", async () => {
    for (let i = 0; i < 10; i++) {
      const res = await fire();
      expect(res.status).toBe(200);
    }
    const blocked = await fire();
    expect(blocked.status).toBe(429);
    expect(emailRequest).toHaveBeenCalledTimes(10);
  });
});
