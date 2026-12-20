import type { Request, Response } from "express";
import { BODY_LIMIT_BYTES } from "../../../../src/shared/body-limit";
import { identityProxy } from "../../../../src/shared/identity-proxy";

function fakeReq(path: string, overrides: Partial<Request> = {}, body = ""): Request {
  return {
    method: "GET",
    path,
    originalUrl: path,
    headers: { cookie: "pid_access=abc" },
    on: (event: string, cb: (arg?: unknown) => void) => {
      if (event === "data" && body) queueMicrotask(() => cb(Buffer.from(body)));
      if (event === "end") queueMicrotask(() => cb());
      return undefined;
    },
    ...overrides,
  } as unknown as Request;
}

function fakeRes() {
  const out = { statusCode: 0, headers: {} as Record<string, unknown>, body: undefined as unknown };
  const res = {
    status(code: number) {
      out.statusCode = code;
      return res;
    },
    setHeader(name: string, value: unknown) {
      out.headers[name.toLowerCase()] = value;
    },
    send(body: unknown) {
      out.body = body;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      return res;
    },
  };
  return { res: res as unknown as Response, out };
}

describe("identityProxy", () => {
  it("passes data routes through untouched", async () => {
    let nexted = false;
    const proxy = identityProxy("https://api.peridot.id", jest.fn() as unknown as typeof fetch);
    await proxy(fakeReq("/v1/chains"), fakeRes().res, () => {
      nexted = true;
    });
    expect(nexted).toBe(true);
  });

  it("forwards identity routes to the mainnet origin and relays set-cookie + location", async () => {
    const fetchImpl = jest.fn(async () => {
      const headers = new Headers();
      headers.set("location", "https://peridot.id/?claim=1");
      headers.append("set-cookie", "pid_access=new; Domain=.peridot.id");
      return new Response("ok", { status: 302, headers });
    });
    const { res, out } = fakeRes();
    await identityProxy("https://api.peridot.id", fetchImpl as unknown as typeof fetch)(
      fakeReq("/v1/auth/google/callback"),
      res,
      () => {
        throw new Error("must not fall through");
      },
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.peridot.id/v1/auth/google/callback",
      expect.objectContaining({ method: "GET", redirect: "manual" }),
    );
    expect(out.statusCode).toBe(302);
    expect(out.headers.location).toBe("https://peridot.id/?claim=1");
    expect(out.headers["set-cookie"]).toEqual(["pid_access=new; Domain=.peridot.id"]);
  });

  it("fails closed when mainnet is unreachable", async () => {
    const fetchImpl = jest.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const { res, out } = fakeRes();
    await identityProxy("https://api.peridot.id", fetchImpl as unknown as typeof fetch)(
      fakeReq("/v1/identity/me"),
      res,
      () => {
        throw new Error("must not fall through");
      },
    );
    expect(out.statusCode).toBe(502);
  });

  it("sends the attested client IP, not the client's own XFF chain", async () => {
    const fetchImpl = jest.fn(async () => new Response("{}", { status: 200 }));
    const { res } = fakeRes();
    await identityProxy("https://api.peridot.id", fetchImpl as unknown as typeof fetch)(
      fakeReq("/v1/auth/session", {
        ip: "203.0.113.9",
        headers: { cookie: "pid_access=abc", "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
      }),
      res,
      () => {
        throw new Error("must not fall through");
      },
    );
    const headers = (fetchImpl.mock.calls[0] as unknown[])[1] as { headers: Headers; signal: unknown };
    expect(headers.headers.get("x-forwarded-for")).toBe("203.0.113.9");
    expect(headers.signal).toBeInstanceOf(AbortSignal);
  });

  it("does nothing when not on testnet", async () => {
    const fetchImpl = jest.fn();
    let nexted = false;
    const proxy = identityProxy("https://api.peridot.id", fetchImpl as unknown as typeof fetch, "mainnet");
    await proxy(fakeReq("/v1/auth/login"), fakeRes().res, () => {
      nexted = true;
    });
    expect(nexted).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  describe("app registered in the testnet registry only", () => {
    const loginBody = JSON.stringify({ returnTo: "http://localhost:3000", clientId: "pidapp_local" });
    const sentBody = (fetchImpl: jest.Mock): unknown =>
      JSON.parse(Buffer.from(((fetchImpl.mock.calls[0] as unknown[])[1] as { body: Uint8Array }).body).toString("utf8"));

    it("drops the app binding mainnet cannot resolve", async () => {
      const fetchImpl = jest.fn(async () => new Response("{}", { status: 200 }));
      const onUnbound = jest.fn();
      const { res } = fakeRes();
      await identityProxy("https://api.peridot.id", fetchImpl as unknown as typeof fetch, "testnet", {
        localApp: async (clientId) => clientId === "pidapp_local",
        onUnbound,
      })(
        fakeReq("/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" } }, loginBody),
        res,
        () => {
          throw new Error("must not fall through");
        },
      );
      expect(sentBody(fetchImpl)).toEqual({ returnTo: "http://localhost:3000" });
      expect(onUnbound).toHaveBeenCalledWith("/v1/auth/login", "pidapp_local");
    });

    it("keeps the binding for an app of the other network", async () => {
      const fetchImpl = jest.fn(async () => new Response("{}", { status: 200 }));
      const { res } = fakeRes();
      await identityProxy("https://api.peridot.id", fetchImpl as unknown as typeof fetch, "testnet", {
        localApp: async () => false,
      })(
        fakeReq("/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" } }, loginBody),
        res,
        () => {
          throw new Error("must not fall through");
        },
      );
      expect(sentBody(fetchImpl)).toEqual(JSON.parse(loginBody));
    });

    it("never rewrites routes that are not app-bound", async () => {
      const fetchImpl = jest.fn(async () => new Response("{}", { status: 200 }));
      const body = JSON.stringify({ clientId: "pidapp_local", code: "abc" });
      const { res } = fakeRes();
      await identityProxy("https://api.peridot.id", fetchImpl as unknown as typeof fetch, "testnet", {
        localApp: async () => true,
      })(
        fakeReq("/v1/auth/introspect", { method: "POST", headers: { "content-type": "application/json" } }, body),
        res,
        () => {
          throw new Error("must not fall through");
        },
      );
      expect(sentBody(fetchImpl)).toEqual(JSON.parse(body));
    });
  });
});


describe("identityProxy body size cap (H5)", () => {
  const notNext = () => {
    throw new Error("must not fall through");
  };

  it("rejects an oversized content-length with 413 before reading the body", async () => {
    const fetchImpl = jest.fn();
    const onData = jest.fn();
    const req = {
      method: "POST",
      path: "/v1/auth/login",
      originalUrl: "/v1/auth/login",
      headers: { "content-length": String(BODY_LIMIT_BYTES + 1), "content-type": "application/json" },
      ip: "203.0.113.9",
      on: (event: string, cb: (arg?: unknown) => void) => {
        if (event === "data") onData(cb);
        return req;
      },
      removeListener: jest.fn(),
      resume: jest.fn(),
    } as unknown as Request;
    const { res, out } = fakeRes();
    await identityProxy("https://api.peridot.id", fetchImpl as unknown as typeof fetch, "testnet")(req, res, notNext);
    expect(out.statusCode).toBe(413);
    expect(out.body).toEqual({ statusCode: 413, message: "Payload too large" });
    expect(onData).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a streamed body over the cap with 413 without forwarding", async () => {
    const fetchImpl = jest.fn();
    const big = Buffer.alloc(BODY_LIMIT_BYTES + 1);
    const req = {
      method: "POST",
      path: "/v1/auth/login",
      originalUrl: "/v1/auth/login",
      headers: { "content-type": "application/json" },
      ip: "203.0.113.9",
      on: (event: string, cb: (arg?: unknown) => void) => {
        if (event === "data") queueMicrotask(() => cb(big));
        return req;
      },
      removeListener: jest.fn(),
      resume: jest.fn(),
    } as unknown as Request;
    const { res, out } = fakeRes();
    await identityProxy("https://api.peridot.id", fetchImpl as unknown as typeof fetch, "testnet")(req, res, notNext);
    expect(out.statusCode).toBe(413);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
