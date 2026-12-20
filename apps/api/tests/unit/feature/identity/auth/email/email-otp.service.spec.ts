import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { ThrottlerException } from "@nestjs/throttler";
import { createHash, hkdfSync } from "node:crypto";
import { EMAIL_OTP_HKDF_INFO, EmailOtpService, emailOtpPepper } from "../../../../../../src/modules/identity/services/auth/email/email-otp.service";

const PEPPER = "test-pepper";
const hashOf = (code: string) => createHash("sha256").update(`${PEPPER}:${code}`).digest("hex");

function matchWhere(row: Record<string, any>, where: Record<string, any>): boolean {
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

function applyData(row: Record<string, any>, data: Record<string, any>): void {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === "object" && "increment" in value) row[key] = (row[key] ?? 0) + value.increment;
    else row[key] = value;
  }
}

function setup(opts: { configured?: boolean; rows?: Record<string, any>[] } = {}) {
  const rows: Record<string, any>[] = opts.rows ?? [];
  const prisma: Record<string, any> = {
    emailOtp: {
      findMany: jest.fn(async ({ where }: any = {}) =>
        rows.filter((r) => !where || matchWhere(r, where)),
      ),
      findFirst: jest.fn(async (args: { where: Record<string, any> }) =>
        rows.find((r) => matchWhere(r, args.where)) ?? null,
      ),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null),
      create: jest.fn(async (args: { data: Record<string, unknown> }) => {
        const row = { id: `otp_${rows.length}`, attempts: 0, consumedAt: null, createdAt: new Date(), ...args.data };
        rows.push(row);
        return row;
      }),
      update: jest.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = rows.find((r) => r.id === args.where.id);
        if (!row) throw new Error("row not found");
        applyData(row, args.data);
        return row;
      }),
      updateMany: jest.fn(async (args: { where: Record<string, any>; data: Record<string, any> }) => {
        let count = 0;
        for (const row of rows) {
          if (matchWhere(row, args.where)) {
            applyData(row, args.data);
            count++;
          }
        }
        return { count };
      }),
    },
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
    $executeRaw: jest.fn(async () => 1),
  };
  const email = { sendOtp: jest.fn(async () => undefined), isConfigured: () => opts.configured ?? true };
  const config = { get: (k: string, d?: string) => (k === "EMAIL_OTP_PEPPER" ? PEPPER : (d ?? "")) };
  const service = new EmailOtpService(prisma as never, email as never, config as never);
  return { service, prisma, email, rows };
}

function liveRow(code: string, overrides: Record<string, any> = {}) {
  return {
    id: "otp_1",
    email: "user@example.com",
    codeHash: hashOf(code),
    expiresAt: new Date(Date.now() + 600_000),
    attempts: 0,
    consumedAt: null,
    createdAt: new Date(),
    ...overrides,
  };
}

describe("EmailOtpService", () => {
  it("requests a code without storing it in plaintext", async () => {
    const { service, prisma, email, rows } = setup();
    await expect(service.request("User@Example.com".toLowerCase(), "1.2.3.4")).resolves.toEqual({ ok: true });
    expect(prisma.emailOtp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ email: "user@example.com", requestIp: "1.2.3.4" }),
    });
    expect(rows[0].codeHash).toMatch(/^[0-9a-f]{64}$/);
    const sentCode: string = (email.sendOtp as jest.Mock).mock.calls[0][1];
    expect(sentCode).toMatch(/^\d{6}$/);
    expect(rows[0].codeHash).toBe(hashOf(sentCode)); // stored value is the hash of the sent code...
    expect(rows[0].codeHash).not.toBe(sentCode); // ...never the plaintext code itself
    expect(email.sendOtp).toHaveBeenCalledWith("user@example.com", sentCode);
  });

  it("rejects a resend within the cooldown and caps hourly requests", async () => {
    const now = Date.now();
    const { service } = setup({ rows: [liveRow("123456", { createdAt: new Date(now - 10_000) })] });
    await expect(service.request("user@example.com", undefined)).rejects.toThrow(ThrottlerException);

    const many = Array.from({ length: 5 }, (_, i) => liveRow("000000", { id: `otp_${i}`, createdAt: new Date(now - 30 * 60_000) }));
    const capped = setup({ rows: many });
    await expect(capped.service.request("user@example.com", undefined)).rejects.toThrow(ThrottlerException);
  });

  it("verifies the code once and consumes it", async () => {
    const { service, rows } = setup({ rows: [liveRow("428311")] });
    await expect(service.verify("user@example.com", "428311")).resolves.toBe("user@example.com");
    expect(rows[0].consumedAt).toBeInstanceOf(Date);
    // Single-use: replaying the same correct code fails with the generic error.
    await expect(service.verify("user@example.com", "428311")).rejects.toThrow("invalid or expired");
  });

  it("fails closed with the same message for wrong, missing, and expired codes", async () => {
    const { service } = setup({ rows: [liveRow("428311")] });
    await expect(service.verify("user@example.com", "000000")).rejects.toThrow("invalid or expired");
    await expect(service.verify("nobody@example.com", "428311")).rejects.toThrow("invalid or expired");

    const expired = setup({ rows: [liveRow("428311", { expiresAt: new Date(Date.now() - 1000) })] });
    // findFirst filters expired rows, so the mock returns null → same message.
    await expect(expired.service.verify("user@example.com", "428311")).rejects.toThrow("invalid or expired");
  });

  it("locks the row after 5 wrong attempts", async () => {
    const { service, rows } = setup({ rows: [liveRow("428311")] });
    for (let i = 0; i < 5; i++) {
      await expect(service.verify("user@example.com", "000000")).rejects.toThrow(BadRequestException);
    }
    expect(rows[0].attempts).toBe(5);
    expect(rows[0].consumedAt).not.toBeNull();
    // Even the right code fails after lockout — same message.
    await expect(service.verify("user@example.com", "428311")).rejects.toThrow("invalid or expired");
  });

  it("refuses to verify when the sender is unconfigured", async () => {
    const { service } = setup({ configured: false, rows: [liveRow("428311")] });
    await expect(service.verify("user@example.com", "428311")).rejects.toThrow(ServiceUnavailableException);
  });
});

describe("emailOtpPepper key separation (ANT-285(c))", () => {
  it("prefers the dedicated pepper when set", () => {
    const get = (k: string, d?: string) => (k === "EMAIL_OTP_PEPPER" ? "dedicated" : (d ?? ""));
    expect(emailOtpPepper(get)).toBe("dedicated");
  });

  it("derives (never reuses) from JWT_REFRESH_SECRET via HKDF", () => {
    const master = "refresh-secret-test-value-min-32-chars-0123456789";
    const derived = emailOtpPepper((k: string, d?: string) => (k === "JWT_REFRESH_SECRET" ? master : (d ?? "")));
    const expected = Buffer.from(hkdfSync("sha256", master, "", EMAIL_OTP_HKDF_INFO, 32)).toString("hex");
    expect(derived).toBe(expected);
    expect(derived).not.toContain(master);
    expect(derived).not.toBe(master);
  });

  it("fails closed in production when no secret is configured", () => {
    const get = (k: string, d?: string) => (k === "NODE_ENV" ? "production" : (d ?? ""));
    expect(() => emailOtpPepper(get)).toThrow(/not configured/);
  });

  it("keeps a dev fallback outside production so local dev works", () => {
    const get = (k: string, d?: string) => (k === "NODE_ENV" ? "development" : (d ?? ""));
    expect(emailOtpPepper(get)).toBe("email-otp-dev-pepper");
  });
});
