// 401 recovery: the host refreshes the session, the SDK replays the read once.
// Run: pnpm --filter @peridotvault/pid-sdk-js test
import { test } from "node:test";
import assert from "node:assert/strict";
import { Peridot } from "../dist/esm/index.js";

function mockFetch(responses) {
  const calls = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(next.body ?? {}), {
      status: next.status,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, restore: () => { globalThis.fetch = saved; } };
}

const unauth = { status: 401, body: { message: "Unauthorized" } };
const me = { status: 200, body: { pid: "ifal@pid" } };
// cache: false — the read cache is module-wide, and each case needs a real request.
const client = (onUnauthorized) =>
  Peridot({ baseUrl: "http://localhost:3301", cache: false, onUnauthorized });

test("replays the request once after a successful refresh", async () => {
  const cap = mockFetch([unauth, me]);
  try {
    let asked = 0;
    const peridot = client(async () => {
      asked++;
      return true;
    });
    const res = await peridot.identity.me();
    assert.equal(asked, 1);
    assert.equal(cap.calls.length, 2);
    assert.equal(res.pid, "ifal@pid");
  } finally {
    cap.restore();
  }
});

test("keeps the 401 when the refresh did not happen", async () => {
  const cap = mockFetch([unauth]);
  try {
    const peridot = client(async () => false);
    const res = await peridot.identity.me();
    assert.equal(cap.calls.length, 1);
    assert.equal(res.statusCode, 401);
  } finally {
    cap.restore();
  }
});

test("a throwing handler never turns a 401 into a crash", async () => {
  const cap = mockFetch([unauth]);
  try {
    const peridot = client(async () => {
      throw new Error("refresh down");
    });
    const res = await peridot.identity.me();
    assert.equal(cap.calls.length, 1);
    assert.equal(res.statusCode, 401);
  } finally {
    cap.restore();
  }
});

test("retries at most once", async () => {
  const cap = mockFetch([unauth, unauth]);
  try {
    const peridot = client(async () => true);
    const res = await peridot.identity.me();
    assert.equal(cap.calls.length, 2);
    assert.equal(res.statusCode, 401);
  } finally {
    cap.restore();
  }
});

test("never intercepts /v1/auth/* (no refresh loop)", async () => {
  const cap = mockFetch([unauth]);
  try {
    let asked = 0;
    const peridot = client(async () => {
      asked++;
      return true;
    });
    await peridot.auth.refresh();
    assert.equal(asked, 0);
    assert.equal(cap.calls.length, 1);
  } finally {
    cap.restore();
  }
});
