// Bounded HTTP transport for the NEAR Intents 1Click Swap API
// (https://docs.near-intents.org/api-reference/oneclick). Server-only:
// base URL and credentials come from operator config, never caller input.
// Never logs request headers, credentials or raw provider bodies.
import { PaymentProviderError } from "./payment-provider";

export type NearIntentsFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export interface NearIntentsClientOptions {
  /** Validated HTTPS base, no trailing slash. */
  apiBase: string;
  apiKey?: string | null;
  jwt?: string | null;
  timeoutMs: number;
  maxRetries: number;
  retryBackoffMs: number;
  maxResponseBytes: number;
  fetchImpl?: NearIntentsFetch;
  sleep?: (ms: number) => Promise<void>;
}

interface RetryAfterCarryingError extends PaymentProviderError {
  retryAfterMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isTimeoutError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "TimeoutError" || err.name === "AbortError" || /timed? ?out/i.test(err.message))
  );
}

function isRedirectError(err: unknown): boolean {
  return err instanceof Error && /redirect/i.test(err.message);
}

function parseRetryAfterMs(value: string | null, maxMs: number): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  let ms: number | undefined;
  if (/^\d+$/.test(trimmed)) {
    ms = Number(trimmed) * 1000;
  } else {
    const at = Date.parse(trimmed);
    if (Number.isFinite(at)) ms = Math.max(0, at - Date.now());
  }
  if (ms === undefined || !Number.isFinite(ms)) return undefined;
  return Math.min(Math.max(0, ms), maxMs);
}

export class NearIntentsClient {
  private readonly fetchImpl: NearIntentsFetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: NearIntentsClientOptions) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? defaultSleep;
  }

  /** POST /v0/quote — account allocation quote (dry:false) or dry preview. */
  async quote(body: Record<string, unknown>): Promise<unknown> {
    return this.requestJson("POST", "/v0/quote", { body });
  }

  /**
   * GET /v0/status?depositAddress=...&depositMemo=...
   * Returns `{ notFound: true }` for an unknown deposit (HTTP 404).
   */
  async status(
    depositAddress: string,
    depositMemo?: string | null,
  ): Promise<unknown | { notFound: true }> {
    const params = new URLSearchParams();
    params.set("depositAddress", depositAddress);
    if (depositMemo) params.set("depositMemo", depositMemo);
    // Cache-bust: provider status must never be answered from an HTTP cache.
    params.set("ts", String(Date.now()));
    return this.requestJson("GET", `/v0/status?${params.toString()}`, { notFoundOk: true });
  }

  /** POST /v0/deposit/submit — optional deposit tx hash notification. */
  async submitDeposit(body: Record<string, unknown>): Promise<unknown> {
    return this.requestJson("POST", "/v0/deposit/submit", { body });
  }

  private authHeaders(): Record<string, string> {
    if (this.options.apiKey) return { "X-API-Key": this.options.apiKey };
    if (this.options.jwt) return { Authorization: `Bearer ${this.options.jwt}` };
    // Config construction fails closed before this can happen.
    throw new PaymentProviderError("NEAR Intents credentials are not configured", "provider_config", false);
  }

  private async requestJson(
    method: "GET" | "POST",
    pathAndQuery: string,
    opts: { body?: Record<string, unknown>; notFoundOk?: boolean },
  ): Promise<unknown | { notFound: true }> {
    const attempts = Math.max(0, this.options.maxRetries) + 1;
    let last: PaymentProviderError | null = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await this.attempt(method, pathAndQuery, opts);
      } catch (err) {
        const error =
          err instanceof PaymentProviderError
            ? err
            : new PaymentProviderError("NEAR Intents request failed", "provider_network", true);
        last = error;
        if (!error.retryable || attempt >= attempts - 1) throw error;
        const hinted = (error as RetryAfterCarryingError).retryAfterMs;
        const backoff =
          hinted ?? Math.min(this.options.retryBackoffMs * (attempt + 1), 2000);
        if (backoff > 0) await this.sleep(backoff);
      }
    }
    throw last ?? new PaymentProviderError("NEAR Intents request failed", "provider_network", true);
  }

  private async attempt(
    method: "GET" | "POST",
    pathAndQuery: string,
    opts: { body?: Record<string, unknown>; notFoundOk?: boolean },
  ): Promise<unknown | { notFound: true }> {
    const url = `${this.options.apiBase}${pathAndQuery}`;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      ...this.authHeaders(),
    };
    let payload: string | undefined;
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(opts.body);
    }
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers,
        body: payload,
        // Never follow redirects to an unexpected host.
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (err) {
      if (isTimeoutError(err)) {
        throw new PaymentProviderError("NEAR Intents request timed out", "provider_timeout", true);
      }
      if (isRedirectError(err)) {
        throw new PaymentProviderError("NEAR Intents redirect rejected", "provider_redirect", false);
      }
      throw new PaymentProviderError("NEAR Intents request failed", "provider_network", true);
    }

    if (opts.notFoundOk && res.status === 404) {
      await this.discardBody(res);
      return { notFound: true };
    }
    if (!res.ok) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after") ?? null, 2000);
      await this.discardBody(res);
      const status = res.status;
      let error: RetryAfterCarryingError;
      if (status === 429) {
        error = new PaymentProviderError("NEAR Intents rate limited the request", "rate_limited", true);
      } else if (status === 408) {
        error = new PaymentProviderError("NEAR Intents request timed out", "provider_timeout", true);
      } else if (status >= 500) {
        error = new PaymentProviderError("NEAR Intents is temporarily unavailable", "provider_unavailable", true);
      } else if (status === 401 || status === 403) {
        error = new PaymentProviderError("NEAR Intents rejected the credentials", "provider_auth", false);
      } else {
        error = new PaymentProviderError(`NEAR Intents rejected the request (HTTP ${status})`, "provider_rejected", false);
      }
      if (retryAfterMs !== undefined) error.retryAfterMs = retryAfterMs;
      throw error;
    }

    const text = await this.readBoundedBody(res);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new PaymentProviderError("NEAR Intents returned invalid JSON", "invalid_response", true);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new PaymentProviderError("NEAR Intents returned an invalid response", "invalid_response", true);
    }
    return parsed;
  }

  private async discardBody(res: Response): Promise<void> {
    try {
      if (res.body && typeof res.body.cancel === "function") await res.body.cancel();
    } catch {
      // ignore body cleanup failures
    }
  }

  private async readBoundedBody(res: Response): Promise<string> {
    const max = this.options.maxResponseBytes;
    const contentLength = res.headers.get("content-length");
    if (contentLength && /^\d+$/.test(contentLength.trim()) && Number(contentLength) > max) {
      await this.discardBody(res);
      throw new PaymentProviderError("NEAR Intents response exceeded the size limit", "invalid_response", true);
    }
    const decoder = new TextDecoder();
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > max) {
            await reader.cancel().catch(() => undefined);
            throw new PaymentProviderError("NEAR Intents response exceeded the size limit", "invalid_response", true);
          }
          chunks.push(value);
        }
      } catch (err) {
        if (err instanceof PaymentProviderError) throw err;
        if (isTimeoutError(err)) {
          throw new PaymentProviderError("NEAR Intents request timed out", "provider_timeout", true);
        }
        throw new PaymentProviderError("NEAR Intents response could not be read", "provider_network", true);
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return decoder.decode(merged);
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > max) {
      throw new PaymentProviderError("NEAR Intents response exceeded the size limit", "invalid_response", true);
    }
    return decoder.decode(buf);
  }
}
