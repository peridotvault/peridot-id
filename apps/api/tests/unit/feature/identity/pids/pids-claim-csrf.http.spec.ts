// Cheap extra: the alternate cookie-ticket POST /v1/pids/claim path is
// protected by CsrfOriginGuard like the other cookie-authenticated writes.
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import cookieParser from "cookie-parser";
import request from "supertest";
import { THROTTLER_CONFIG } from "../../../../../src/app.module";
import { PidsController } from "../../../../../src/modules/identity/api/pids/pids.controller";
import { PidsService } from "../../../../../src/modules/identity/services/pids/pids.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";

describe("POST /v1/pids/claim CSRF origin guard", () => {
  let app: INestApplication;
  let claimContract: jest.Mock;

  beforeEach(async () => {
    claimContract = jest.fn(async () => ({ handle: "ifal", normalizedHandle: "ifal@pid", claimedAt: new Date().toISOString() }));
    const config = {
      get: jest.fn((key: string, def?: unknown) => {
        const values: Record<string, unknown> = {
          API_URL: "https://api.peridot.id",
          WALLET_URL: "https://peridot.id",
        };
        return values[key] ?? def;
      }),
    };
    const prisma = { pidApp: { findMany: jest.fn(async () => []) } };
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_CONFIG)],
      controllers: [PidsController],
      providers: [
        { provide: ConfigService, useValue: config },
        { provide: PrismaService, useValue: prisma },
        { provide: PidsService, useValue: { claimContract } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    await app.init();
  });
  afterEach(async () => app?.close());

  it("rejects a cookie-ticket claim from a non-allowlisted origin (403, no claim)", async () => {
    const res = await request(app.getHttpServer())
      .post("/v1/pids/claim")
      .set("Cookie", "pid_claim=ticket-1")
      .set("Origin", "https://evil.example")
      .send({ handle: "ifal" });
    expect(res.status).toBe(403);
    expect(claimContract).not.toHaveBeenCalled();
  });

  it("allows an allowlisted first-party origin", async () => {
    const res = await request(app.getHttpServer())
      .post("/v1/pids/claim")
      .set("Cookie", "pid_claim=ticket-1")
      .set("Origin", "https://peridot.id")
      .send({ handle: "ifal" });
    expect(res.status).toBe(201);
    expect(claimContract).toHaveBeenCalledWith("ticket-1", "ifal", undefined);
  });
});
