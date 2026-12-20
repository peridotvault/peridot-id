import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpServer, HttpStatus, Logger } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { Prisma } from "@prisma/client";
import { Response } from "express";

/**
 * Global Prisma → HTTP mapping (ANT-285(b)).
 *
 * - P2002 (unique violation, e.g. concurrent idempotent create) → 409 Conflict.
 * - P2025 (record not found, e.g. findUniqueOrThrow) → 404 Not Found.
 * - Anything else reaching the filter → 500 with a sanitized body: the cause
 *   stays server-side (log), the client gets a generic message. Failure-closed,
 *   no Prisma codes / constraint names / stack traces leak (Information
 *   disclosure, OWASP API Top 10 Security Misconfiguration).
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PrismaExceptionFilter.name);

  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception.code === "P2002") {
      res.status(HttpStatus.CONFLICT).json({ statusCode: 409, message: "Resource already exists" });
      return;
    }
    if (exception.code === "P2025") {
      res.status(HttpStatus.NOT_FOUND).json({ statusCode: 404, message: "Resource not found" });
      return;
    }
    this.logger.error(`unmapped Prisma error ${exception.code}: ${exception.message.slice(0, 200)}`);
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ statusCode: 500, message: "Internal server error" });
  }
}

/**
 * Last-resort 500 sanitizer (ANT-285(b), fixed ANT-324). Nest's default 500
 * body for an unhandled Error is already `{ statusCode: 500, message:
 * "Internal server error" }`, but a thrown object with a custom message (or
 * a library error surfaced as 500) can leak internals. This catch-all
 * guarantees the wire body never carries more than the generic message while
 * the real cause is logged server-side with reconstruction context
 * (method + url).
 *
 * Non-500 HttpExceptions (401/403/404 from guards/pipes/services) carry
 * deliberate, safe bodies and MUST be delegated to BaseExceptionFilter so
 * Nest's built-in serializer writes them as JSON. Rethrowing (`throw
 * exception`) from a filter registered via `useGlobalFilters` bypasses that
 * serializer — the exception escapes to Express, which falls back to an HTML
 * error page with a stack trace (ANT-300 FAIL). Delegation preserves the
 * JSON body and status (Complete Mediation, Fail Securely, Secure Defaults).
 */
function isTimeoutFailure(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; cur && typeof cur === "object" && depth < 3; depth++) {
    const e = cur as { name?: unknown; message?: unknown; cause?: unknown };
    const name = typeof e.name === "string" ? e.name : "";
    const message = typeof e.message === "string" ? e.message : "";
    if (name === "TimeoutError" || name === "AbortError" || /timed? ?out|aborted/i.test(message)) return true;
    cur = e.cause;
  }
  return typeof err === "string" && /timed? ?out|aborted/i.test(err);
}

@Catch()
export class Sanitize500Filter extends BaseExceptionFilter {
  private readonly logger = new Logger(Sanitize500Filter.name);

  // applicationRef is the Express adapter, passed explicitly at bootstrap
  // (`new Sanitize500Filter(app.getHttpAdapter())`) because filters
  // registered via `useGlobalFilters` are instantiated, not DI-resolved, so
  // property injection of HttpAdapterHost never runs for them.
  constructor(applicationRef?: HttpServer) {
    super(applicationRef);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    if (exception instanceof HttpException && exception.getStatus() !== HttpStatus.INTERNAL_SERVER_ERROR) {
      super.catch(exception, host);
      return;
    }
    const req = ctx.getRequest<{ method?: string; url?: string }>();
    const detail = exception instanceof Error ? exception.message.slice(0, 200) : String(exception).slice(0, 200);
    if (isTimeoutFailure(exception)) {
      // H3: a bounded RPC/fetch timeout surfaces as 503 (upstream unavailable), never a hang or 500.
      this.logger.error(`${req.method ?? "?"} ${req.url ?? "?"} upstream timeout: ${detail}`);
      if (res.headersSent) return;
      res.status(HttpStatus.SERVICE_UNAVAILABLE).json({ statusCode: 503, message: "Upstream service timed out" });
      return;
    }
    this.logger.error(`${req.method ?? "?"} ${req.url ?? "?"} unhandled: ${detail}`);
    if (res.headersSent) return;
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ statusCode: 500, message: "Internal server error" });
  }
}
