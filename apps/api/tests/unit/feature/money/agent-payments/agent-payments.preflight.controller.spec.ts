import { INestApplication, RequestMethod } from "@nestjs/common";
import { GUARDS_METADATA, HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { APP_GUARD } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { Test } from "@nestjs/testing";
import { ThrottlerGuard, ThrottlerModule, ThrottlerStorage } from "@nestjs/throttler";
import cookieParser from "cookie-parser";
import request from "supertest";
import { AgentPaymentsController } from "../../../../../src/modules/money/api/agent-payments/agent-payments.controller";
import { AgentPaymentsService } from "../../../../../src/modules/money/services/agent-payments/agent-payments.service";
import { JwtStrategy } from "../../../../../src/modules/identity/services/auth/jwt.strategy";
import { JWT_AUD_SESSION, JWT_ISSUER } from "../../../../../src/shared/app-config";
import { AgentPaymentError } from "../../../../../src/shared/agent-payments";
import { CsrfOriginGuard } from "../../../../../src/shared/csrf-origin.guard";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { FirstPartySessionGuard } from "../../../../../src/shared/first-party-session.guard";
import { JwtAuthGuard } from "../../../../../src/shared/jwt-auth.guard";
import { MainnetOnlyGuard } from "../../../../../src/shared/mainnet-only.guard";

const SECRET = "preflight-test-access-secret-0123456789abcdef";
const WALLET_ORIGIN = "http://localhost:3302";
const PAYMENT_ID = "11111111-1111-4111-8111-111111111111";
const AUTHED_PIDS = new Set(["ifal@pid", "other@pid"]);

function token(sub: string, extra: Record<string, unknown> = {}) {
  return new JwtService({}).signAsync(
    { sub, type: "access", ...extra },
    { secret: SECRET, issuer: JWT_ISSUER, audience: JWT_AUD_SESSION },
  );
}

const PREFLIGHT_RESULT = {
  ok: true,
  readOnly: true as const,
  checks: [{ id: "provider_dry_quote", label: "Provider dry quote", status: "skipped" as const }],
};

describe("POST /v1/agent/payments/:id/preflight (read-only)", () => {
  let app: INestApplication;
  let storage: ThrottlerStorage;
  let preflight: jest.Mock;

  beforeAll(async () => {
    preflight = jest.fn(async () => PREFLIGHT_RESULT);
    const configValues: Record<string, unknown> = {
      API_URL: "https://api.peridot.id",
      WALLET_URL: WALLET_ORIGIN,
      JWT_ACCESS_SECRET: SECRET,
      PID_NETWORK: "mainnet",
      CORS_ORIGINS: WALLET_ORIGIN,
    };
    const config = {
      get: jest.fn((key: string, def?: unknown) => (key in configValues ? configValues[key] : def)),
      getOrThrow: jest.fn((key: string) => {
        if (!(key in configValues)) throw new Error(`missing ${key}`);
        return configValues[key];
      }),
    };
    const prisma = {
      identity: {
        findUnique: jest.fn(async ({ where }: { where: { pid: string } }) =>
          AUTHED_PIDS.has(where.pid) ? { status: "active" } : null,
        ),
      },
      pidApp: {
        findUnique: jest.fn(async () => ({ isActive: true })),
        findMany: jest.fn(async () => []),
      },
    };
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ name: "default", ttl: 60000, limit: 1000 }])],
      controllers: [AgentPaymentsController],
      providers: [
        JwtStrategy,
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: ConfigService, useValue: config },
        { provide: PrismaService, useValue: prisma },
        { provide: AgentPaymentsService, useValue: { preflightUserPayment: preflight } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
    storage = app.get(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    preflight.mockClear();
    preflight.mockResolvedValue(PREFLIGHT_RESULT);
    (storage as unknown as { storage: Map<unknown, unknown> }).storage.clear();
  });

  function post(pid: string, extra: Record<string, unknown> = {}) {
    return request(app.getHttpServer())
      .post(`/v1/agent/payments/${PAYMENT_ID}/preflight`)
      .set("Cookie", `pid_access=${pid}`)
      .set("Origin", WALLET_ORIGIN);
  }

  it("declares the expected route, guards, HTTP 200 and 30/min throttle", () => {
    const handler = AgentPaymentsController.prototype.preflight;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(":id/preflight");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      JwtAuthGuard,
      FirstPartySessionGuard,
      CsrfOriginGuard,
    ]);
    const classGuards = (Reflect.getMetadata(GUARDS_METADATA, AgentPaymentsController) ?? []) as unknown[];
    expect(classGuards[0]).toBe(MainnetOnlyGuard);
    expect(Reflect.getMetadata("THROTTLER:LIMITdefault", handler)).toBe(30);
    expect(Reflect.getMetadata("THROTTLER:TTLdefault", handler)).toBe(60000);
  });

  it("requires an authenticated first-party session (401 without cookie)", async () => {
    await request(app.getHttpServer())
      .post(`/v1/agent/payments/${PAYMENT_ID}/preflight`)
      .set("Origin", WALLET_ORIGIN)
      .expect(401);
    expect(preflight).not.toHaveBeenCalled();
  });

  it("rejects machine/app tokens on the first-party preflight route", async () => {
    const appToken = await token("ifal@pid", { app: "pidapp_test" });
    await post(appToken).expect(403);
    expect(preflight).not.toHaveBeenCalled();
  });

  it("rejects cookie writes from a non-allowlisted origin without calling the service", async () => {
    const t = await token("ifal@pid");
    await request(app.getHttpServer())
      .post(`/v1/agent/payments/${PAYMENT_ID}/preflight`)
      .set("Cookie", `pid_access=${t}`)
      .set("Origin", "https://evil.example")
      .expect(403);
    expect(preflight).not.toHaveBeenCalled();
  });

  it("scopes ownership to the authenticated PID and ignores any request body terms", async () => {
    const t = await token("ifal@pid");
    const res = await post(t).send({ sourceChain: "eip155:1", amount: "999999999999999999999" }).expect(200);
    expect(res.body).toEqual(PREFLIGHT_RESULT);
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(preflight).toHaveBeenCalledWith("ifal@pid", PAYMENT_ID);

    const other = await token("other@pid");
    await request(app.getHttpServer())
      .post(`/v1/agent/payments/${PAYMENT_ID}/preflight`)
      .set("Cookie", `pid_access=${other}`)
      .set("Origin", WALLET_ORIGIN)
      .expect(200);
    expect(preflight).toHaveBeenLastCalledWith("other@pid", PAYMENT_ID);
  });

  it("returns non-disclosing 404 not-found and feature_disabled 503 structured errors", async () => {
    const t = await token("ifal@pid");
    preflight.mockRejectedValueOnce(new AgentPaymentError("not_found", "Payment not found"));
    const notFound = await post(t).expect(404);
    expect(notFound.body).toMatchObject({ code: "not_found", message: "Payment not found" });

    preflight.mockRejectedValueOnce(
      new AgentPaymentError("feature_disabled", "Payment preflight is disabled", "preflight_disabled"),
    );
    const disabled = await post(t).expect(503);
    expect(disabled.body).toMatchObject({ code: "feature_disabled", reason: "preflight_disabled" });
  });

  it("validates the payment id as UUID", async () => {
    const t = await token("ifal@pid");
    await request(app.getHttpServer())
      .post("/v1/agent/payments/not-a-uuid/preflight")
      .set("Cookie", `pid_access=${t}`)
      .set("Origin", WALLET_ORIGIN)
      .expect(400);
    expect(preflight).not.toHaveBeenCalled();
  });

  it("throttles at 30 requests per minute per caller", async () => {
    const t = await token("ifal@pid");
    for (let i = 0; i < 30; i += 1) {
      await post(t).expect(200);
    }
    expect(preflight).toHaveBeenCalledTimes(30);
    await post(t).expect(429);
    expect(preflight).toHaveBeenCalledTimes(30);
  });
});
