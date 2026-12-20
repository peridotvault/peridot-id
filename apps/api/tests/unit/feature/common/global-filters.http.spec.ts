// H1 regression: global exception filters are registered exactly as in main.ts
// (Sanitize500Filter first, PrismaExceptionFilter last) so Nest's reverse-order
// dispatch lets Prisma P2002/P2025 mapping run before the catch-all.
import { BadRequestException, Controller, Get, INestApplication } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { PrismaExceptionFilter, Sanitize500Filter } from "../../../../src/shared/prisma-exception.filter";

@Controller("errors")
class ErrorsController {
  @Get("p2002")
  p2002(): never {
    throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed on constraint secret_email_key", {
      code: "P2002",
      clientVersion: "test",
    });
  }

  @Get("p2025")
  p2025(): never {
    throw new Prisma.PrismaClientKnownRequestError("Record to delete does not exist", {
      code: "P2025",
      clientVersion: "test",
    });
  }

  @Get("unknown")
  unknown(): never {
    throw new Error("postgresql://root:hunter2@db — secret detail");
  }

  @Get("bad-request")
  badRequest(): never {
    throw new BadRequestException("bad input");
  }
}

describe("global exception filter order (H1)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [ErrorsController] }).compile();
    app = moduleRef.createNestApplication();
    // Same order as main.ts: catch-all first, Prisma filter last (runs first).
    app.useGlobalFilters(new Sanitize500Filter(app.getHttpAdapter()), new PrismaExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("maps P2002 to 409 without leaking the constraint", async () => {
    const res = await request(app.getHttpServer()).get("/errors/p2002");
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ statusCode: 409, message: "Resource already exists" });
    expect(JSON.stringify(res.body)).not.toContain("secret_email_key");
  });

  it("maps P2025 to 404", async () => {
    const res = await request(app.getHttpServer()).get("/errors/p2025");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ statusCode: 404, message: "Resource not found" });
  });

  it("still sanitizes unknown errors to a generic 500", async () => {
    const res = await request(app.getHttpServer()).get("/errors/unknown");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ statusCode: 500, message: "Internal server error" });
    expect(JSON.stringify(res.body)).not.toContain("hunter2");
  });

  it("preserves non-500 HttpException JSON bodies", async () => {
    const res = await request(app.getHttpServer()).get("/errors/bad-request");
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ statusCode: 400, message: "bad input" });
  });
});
