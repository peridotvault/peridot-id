// M2: OTP attempt cap, single-use verify, resend cooldown and hourly cap are
// atomic under a per-email transaction lock. Forced-concurrency tests against
// an in-memory store with the same advisory-lock serialization.
import { BadRequestException } from "@nestjs/common";
import { ThrottlerException } from "@nestjs/throttler";
import { createHash } from "node:crypto";
import { EmailOtpService } from "../../../../../../src/modules/identity/services/auth/email/email-otp.service";

const PEPPER = "atomic-pepper";
const EMAIL = "user@example.com";
const hashOf = (code: string) => createHash("sha256").update(`${PEPPER}:${code}`).digest("hex");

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

function apply(row: Record<string, any>, data: Record<string, any>): void {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === "object" && "increment" in value) row[key] = (row[key] ?? 0) + value.increment;
    else row[key] = value;
  }
}

function setup() {
  const rows: Record<string, any>[] = [];
  const locks = new Map<string, { held: boolean; waiters: Array<() => void> }>();
  const lockState = (key: string) => {
    let st = locks.get(key);
    if (!st) {
      st = { held: false, waiters: [] };
      locks.set(key, st);
    }
    return st;
  };
  const acquire = async (key: string) => {
    const st = lockState(key);
    if (!st.held) {
      st.held = true;
      return;
    }
    await new Promise<void>((resolve) => st.waiters.push(resolve));
  };
  const release = (key: string) => {
    const st = lockState(key);
    const next = st.waiters.shift();
    if (next) next();
    else st.held = false;
  };

  const delegates: Record<string, any> = {
    emailOtp: {
      findMany: async ({ where }: any) => rows.filter((r) => matches(r, where)).map((r) => ({ ...r })),
      findFirst: async ({ where }: any) => {
        const row = rows.filter((r) => matches(r, where)).sort((a, b) => b.createdAt - a.createdAt)[0];
        return row ? { ...row } : null;
      },
      findUnique: async ({ where }: any) => rows.find((r) => r.id === where.id) ?? null,
      create: async ({ data }: any) => {
        const row = { id: `otp-${rows.length + 1}`, attempts: 0, consumedAt: null, createdAt: new Date(), ...data };
        rows.push(row);
        return { ...row };
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of rows) {
          if (matches(row, where)) {
            apply(row, data);
            count += 1;
          }
        }
        return { count };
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
  const email = { sendOtp: jest.fn(async () => undefined), isConfigured: () => true };
  const config = { get: (k: string, d?: string) => (k === "EMAIL_OTP_PEPPER" ? PEPPER : (d ?? "")) };
  const service = new EmailOtpService(prisma as never, email as never, config as never);
  return { service, prisma, rows, email };
}

function liveRow(code: string, overrides: Record<string, any> = {}) {
  return {
    id: "otp-1",
    email: EMAIL,
    codeHash: hashOf(code),
    expiresAt: new Date(Date.now() + 600_000),
    attempts: 0,
    consumedAt: null,
    createdAt: new Date(Date.now() - 120_000),
    ...overrides,
  };
}

describe("M2: atomic email OTP state transitions", () => {
  it("five parallel wrong guesses are all counted and lock the row", async () => {
    const { service, rows } = setup();
    rows.push(liveRow("123456"));
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => service.verify(EMAIL, "000000")),
    );
    for (const r of results) {
      expect(r.status).toBe("rejected");
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(BadRequestException);
    }
    expect(rows[0].attempts).toBe(5);
    expect(rows[0].consumedAt).not.toBeNull();
    await expect(service.verify(EMAIL, "123456")).rejects.toThrow("invalid or expired");
  });

  it("parallel correct verifies: exactly one succeeds and consumes the code", async () => {
    const { service, rows } = setup();
    rows.push(liveRow("654321"));
    const results = await Promise.allSettled([
      service.verify(EMAIL, "654321"),
      service.verify(EMAIL, "654321"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(rows[0].consumedAt).toBeInstanceOf(Date);
  });

  it("concurrent starts at the cooldown boundary create only one code", async () => {
    const { service, rows, email } = setup();
    const results = await Promise.allSettled([
      service.request("User@Example.com", "1.1.1.1"),
      service.request("user@example.com", "1.1.1.2"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ThrottlerException);
    expect(rows).toHaveLength(1);
    expect(email.sendOtp).toHaveBeenCalledTimes(1);
  });

  it("concurrent starts at the hourly cap boundary admit only one more code", async () => {
    const { service, rows } = setup();
    const now = Date.now();
    for (let i = 0; i < 4; i++) {
      rows.push(liveRow("000000", { id: `old-${i}`, createdAt: new Date(now - 30 * 60_000), consumedAt: new Date(now - 29 * 60_000) }));
    }
    const results = await Promise.allSettled([
      service.request(EMAIL, "1.1.1.1"),
      service.request(EMAIL, "1.1.1.2"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(rows).toHaveLength(5);
  });

  it("a resend invalidates older live codes explicitly", async () => {
    const { service, rows, email } = setup();
    rows.push(liveRow("111111", { createdAt: new Date(Date.now() - 120_000) }));
    await service.request(EMAIL, "1.1.1.1");
    expect(rows[0].consumedAt).toBeInstanceOf(Date); // superseded
    expect(rows).toHaveLength(2);
    const newCode = (email.sendOtp as jest.Mock).mock.calls[0][1] as string;
    await expect(service.verify(EMAIL, "111111")).rejects.toThrow("invalid or expired");
    await expect(service.verify(EMAIL, newCode)).resolves.toBe(EMAIL);
  });
});
