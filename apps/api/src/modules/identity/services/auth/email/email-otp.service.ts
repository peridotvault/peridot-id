import { BadRequestException, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ThrottlerException } from "@nestjs/throttler";
import { ConfigService } from "@nestjs/config";
import { createHash, hkdfSync, randomInt, timingSafeEqual } from "node:crypto";
import { PrismaService } from "../../../../../shared/db/prisma.service";
import { EmailService } from "./email.service";

// ponytail: fixed auth-only policy, env only for secrets — add knobs when abuse data says so.
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_HOUR = 5;

function hashCode(code: string, pepper: string): string {
  return createHash("sha256").update(`${pepper}:${code}`).digest("hex");
}

/**
 * Domain constant for the derived email-OTP pepper (ANT-285(c)). Changing this
 * string invalidates all outstanding OTP hashes — rotate deliberately.
 */
export const EMAIL_OTP_HKDF_INFO = "peridot-id/email-otp/v1";

/**
 * Server pepper for email-OTP code hashes (ANT-285(c) key separation).
 *
 * A dedicated `EMAIL_OTP_PEPPER` wins when set — provision it in deployed
 * envs. Otherwise the pepper is derived from `JWT_REFRESH_SECRET` via
 * HKDF-SHA256 with a fixed domain constant, so the OTP pepper is
 * cryptographically isolated in the direction that matters: a leak of the
 * derived pepper never forges refresh JWTs and never reveals the master
 * secret. (A master-secret leak still compromises both — as before — so
 * provision the dedicated pepper in deployed envs for full isolation.)
 *
 * Fail-closed: in production a missing master (no dedicated pepper AND no
 * refresh secret) throws instead of hashing with a hardcoded dev string.
 * Non-production keeps the dev fallback so `pnpm dev` works without secrets.
 */
export function emailOtpPepper(get: (key: string, def?: string) => unknown): string {
  const dedicated = get("EMAIL_OTP_PEPPER", "") as string;
  if (dedicated) return dedicated;
  const master = get("JWT_REFRESH_SECRET", "") as string;
  if (master) return Buffer.from(hkdfSync("sha256", master, "", EMAIL_OTP_HKDF_INFO, 32)).toString("hex");
  if ((get("NODE_ENV", "development") as string) === "production") {
    throw new Error("Email OTP pepper is not configured (EMAIL_OTP_PEPPER or JWT_REFRESH_SECRET)");
  }
  return "email-otp-dev-pepper";
}

function codesEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Email-OTP login challenges. The 6-digit code is never stored — only its
 * SHA-256 hash — and each row is single-use (consumedAt). Request and verify
 * both fail closed with generic messages (no account-enumeration signal).
 */
@Injectable()
export class EmailOtpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly config: ConfigService,
  ) {}

  private pepper(): string {
    return emailOtpPepper((key, def) => this.config.get(key, def));
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  /**
   * Serialize all OTP state transitions for one normalized email in a
   * transaction with a Postgres advisory lock (M2). Concurrent wrong guesses,
   * correct verifies, starts at cooldown/hourly boundaries, and resends then
   * observe one ordered history — no lost attempt/budget increments.
   */
  private withEmailLock<T>(email: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('email-otp'), hashtext(${`email-otp:${email}`}))`;
      return fn(tx);
    });
  }

  /**
   * Issue a fresh code and send it. Always resolves { ok: true } — even for
   * unknown emails and even when the sender is unconfigured (dev fallback) —
   * so the response never reveals whether an address has an account.
   * Rate limits (cooldown + hourly cap) 429 regardless of account existence.
   *
   * Resend invalidation is explicit: issuing a new code supersedes (consumes)
   * every older still-live code for the email, so only the newest code works.
   */
  async request(email: string, requestIp: string | undefined): Promise<{ ok: true }> {
    const normalized = this.normalizeEmail(email);
    const now = new Date();
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await this.withEmailLock(normalized, async (tx) => {
      const recent = await tx.emailOtp.findMany({
        where: { email: normalized, createdAt: { gt: new Date(now.getTime() - 60 * 60 * 1000) } },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true, consumedAt: true, expiresAt: true },
      });
      if (recent.length >= OTP_MAX_PER_HOUR) throw new ThrottlerException("Too many codes requested — try again later.");
      const live = recent.find((r) => !r.consumedAt && r.expiresAt > now);
      if (live && now.getTime() - live.createdAt.getTime() < OTP_RESEND_COOLDOWN_MS) {
        throw new ThrottlerException("A code was just sent — wait a minute before requesting another.");
      }
      // A new code invalidates older live rows atomically in the same lock.
      await tx.emailOtp.updateMany({
        where: { email: normalized, consumedAt: null },
        data: { consumedAt: now },
      });
      await tx.emailOtp.create({
        data: {
          email: normalized,
          codeHash: hashCode(code, this.pepper()),
          expiresAt: new Date(now.getTime() + OTP_TTL_MS),
          requestIp: requestIp ?? null,
        },
      });
    });
    try {
      await this.email.sendOtp(normalized, code);
    } catch (err) {
      if (err instanceof ServiceUnavailableException) throw err;
      throw new ServiceUnavailableException("Couldn't send the code — please try again.");
    }
    return { ok: true as const };
  }

  /**
   * Consume the latest live code for the email. Returns the verified email.
   * Wrong codes increment attempts atomically (5 strikes invalidates the row);
   * consumption is a conditional update so only one parallel verify succeeds.
   * Every failure is the same generic message so guesses learn nothing.
   */
  async verify(email: string, code: string): Promise<string> {
    if (!this.email.isConfigured()) {
      throw new ServiceUnavailableException("Email sign-in is not available right now — please try again later.");
    }
    const normalized = this.normalizeEmail(email);
    const generic = () => new BadRequestException("That code is invalid or expired — request a new one.");
    const outcome = await this.withEmailLock(normalized, async (tx) => {
      const now = new Date();
      const row = await tx.emailOtp.findFirst({
        where: { email: normalized, consumedAt: null, expiresAt: { gt: now } },
        orderBy: { createdAt: "desc" },
      });
      if (!row) return { ok: false as const };
      if (row.attempts >= OTP_MAX_ATTEMPTS) {
        await tx.emailOtp.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: now } });
        return { ok: false as const };
      }
      if (!codesEqual(hashCode(code, this.pepper()), row.codeHash)) {
        const incremented = await tx.emailOtp.updateMany({
          where: { id: row.id, consumedAt: null, expiresAt: { gt: now }, attempts: { lt: OTP_MAX_ATTEMPTS } },
          data: { attempts: { increment: 1 } },
        });
        if (incremented.count !== 1) return { ok: false as const };
        await tx.emailOtp.updateMany({
          where: { id: row.id, consumedAt: null, attempts: { gte: OTP_MAX_ATTEMPTS } },
          data: { consumedAt: now },
        });
        return { ok: false as const };
      }
      const consumed = await tx.emailOtp.updateMany({
        where: { id: row.id, consumedAt: null, expiresAt: { gt: now }, attempts: { lt: OTP_MAX_ATTEMPTS } },
        data: { consumedAt: now },
      });
      return consumed.count === 1 ? { ok: true as const } : { ok: false as const };
    });
    if (!outcome.ok) throw generic();
    return normalized;
  }
}
