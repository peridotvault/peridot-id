// H2 regression: exactly one rate-limit guard path (global APP_GUARD only),
// with route @Throttle overrides and skip-if logic intact.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Controller, Get, INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Throttle, ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { sign } from "jsonwebtoken";
import request from "supertest";
import { Test } from "@nestjs/testing";
import { THROTTLER_CONFIG } from "../../../../src/app.module";
import { JWT_ISSUER } from "../../../../src/shared/app-config";
import { BoundedThrottlerStorage } from "../../../../src/shared/throttler-storage";

@Controller("throttle-test")
class ThrottleTestController {
  @Get("four")
  @Throttle({ default: { limit: 4, ttl: 60_000 } })
  four(): { ok: boolean } {
    return { ok: true };
  }

  @Get("two")
  @Throttle({ default: { limit: 2, ttl: 60_000 } })
  two(): { ok: boolean } {
    return { ok: true };
  }
}

describe("single global throttler guard (H2)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot({ throttlers: THROTTLER_CONFIG, storage: new BoundedThrottlerStorage() })],
      controllers: [ThrottleTestController],
      providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("allows exactly N requests then 429s (a limit of 4 allows 4, not 2)", async () => {
    for (let i = 0; i < 4; i++) {
      const res = await request(app.getHttpServer()).get("/throttle-test/four");
      expect(res.status).toBe(200);
    }
    const blocked = await request(app.getHttpServer()).get("/throttle-test/four");
    expect(blocked.status).toBe(429);
  });

  it("honours per-route @Throttle overrides", async () => {
    for (let i = 0; i < 2; i++) {
      const res = await request(app.getHttpServer()).get("/throttle-test/two");
      expect(res.status).toBe(200);
    }
    const blocked = await request(app.getHttpServer()).get("/throttle-test/two");
    expect(blocked.status).toBe(429);
  });

  it("skipIf still skips the anonymous IP tier for a verified session", async () => {
    const secret = "throttle-single-count-secret";
    const old = process.env.JWT_ACCESS_SECRET;
    process.env.JWT_ACCESS_SECRET = secret;
    try {
      // The anonymous IP bucket for /four is already blocked by the first test.
      const token = sign({ sub: "ifal@pid", type: "access" }, secret, {
        issuer: JWT_ISSUER,
        audience: "pid-session",
        expiresIn: "1h",
      });
      const res = await request(app.getHttpServer())
        .get("/throttle-test/four")
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
    } finally {
      if (old === undefined) delete process.env.JWT_ACCESS_SECRET;
      else process.env.JWT_ACCESS_SECRET = old;
    }
  });

  it("no controller declares ThrottlerGuard in @UseGuards (global guard is the only path)", () => {
    const srcRoot = join(__dirname, "../../../../src");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (name.endsWith(".ts")) files.push(full);
      }
    };
    walk(srcRoot);
    const offenders = files.filter((f) => /@UseGuards\([^)]*ThrottlerGuard/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
    const appModule = readFileSync(join(srcRoot, "app.module.ts"), "utf8");
    expect((appModule.match(/provide:\s*APP_GUARD,\s*useClass:\s*ThrottlerGuard/g) ?? []).length).toBe(1);
  });
});
