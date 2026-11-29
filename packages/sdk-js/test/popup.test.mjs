// Smallest runnable check for the login open/resolve logic (login always opens
// a tab; approvals keep the popup) plus the hosted-side popup protocol.
// Run: pnpm --filter @peridotvault/pid-sdk-js test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const POPUP_ORIGIN = "https://peridot.id";
const DAPP_ORIGIN = "https://dapp.example";

function popupMock() {
  return { closed: false, close() { this.closed = true; }, postMessage() {}, location: { href: "" } };
}

/** Install a fake opener window; `openImpl` decides what window.open returns. */
async function withOpener(openImpl, fn) {
  const saved = globalThis.window;
  const listeners = {};
  const w = {
    location: { origin: DAPP_ORIGIN },
    screenX: 0,
    screenY: 0,
    innerWidth: 1200,
    innerHeight: 800,
    open: openImpl,
    addEventListener(type, handler) { (listeners[type] ??= []).push(handler); },
    removeEventListener(type, handler) {
      listeners[type] = (listeners[type] ?? []).filter((h) => h !== handler);
    },
    emit(type, event) { for (const handler of listeners[type] ?? []) handler(event); },
  };
  globalThis.window = w;
  try {
    return await fn(w);
  } finally {
    globalThis.window = saved;
  }
}

test("openLoginPopup: opens a tab, never a popup window", async () => {
  const { openLoginPopup } = await import("../dist/esm/popup.js");
  const win = popupMock();
  const calls = [];
  await withOpener(
    (...args) => (calls.push(args), win),
    async (opener) => {
      const p = openLoginPopup({ popupBaseUrl: POPUP_ORIGIN, params: { popup: "login", origin: DAPP_ORIGIN } });
      assert.equal(calls.length, 1, "exactly one window.open");
      assert.match(calls[0][0], /popup=login/);
      // Login must not pass window features: an extension wallet parents its own
      // window to this one, and a popup parent crashes Brave's browser process.
      assert.equal(calls[0][1], "_blank", "opens a tab");
      assert.equal(calls[0][2], undefined, "no popup features");
      opener.emit("message", {
        source: win,
        origin: POPUP_ORIGIN,
        data: { type: "pid-popup-result", ok: true, data: { pidCode: "abc" } },
      });
      assert.deepEqual(await p, { pidCode: "abc" });
      assert.equal(win.closed, true, "window closes after delivering the code");
    },
  );
});

test("openLoginTab: opens a new tab directly", async () => {
  const { openLoginTab } = await import("../dist/esm/popup.js");
  const win = popupMock();
  const calls = [];
  await withOpener(
    (url, name) => (calls.push({ url, name }), win),
    (opener) => {
      const p = openLoginTab({ popupBaseUrl: POPUP_ORIGIN, params: { popup: "login", origin: DAPP_ORIGIN } });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].name, "_blank");
      opener.emit("message", {
        source: win,
        origin: POPUP_ORIGIN,
        data: { type: "pid-popup-result", ok: false, error: "access_denied" },
      });
      return assert.rejects(p, /access_denied/);
    },
  );
});

/** Install a fake hosted (wallet-side) window. `store` persists across the
 *  calls of one tab (sessionStorage survives a navigation, not a new window). */
async function withHostedWindow(search, fn, store = new Map()) {
  const saved = globalThis.window;
  globalThis.window = {
    location: { search },
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
  try {
    return await fn();
  } finally {
    globalThis.window = saved;
  }
}

test("readPopupParams: approval params survive the OAuth round-trip", async () => {
  const { readPopupParams, clearPopupParams } = await import("../dist/esm/popup.js");
  const store = new Map();
  await withHostedWindow(`?popup=fiat-transfer&origin=${DAPP_ORIGIN}`, () => {
    assert.deepEqual(readPopupParams(), { action: "fiat-transfer", origin: DAPP_ORIGIN });
  }, store);
  // Callback returns to the bare wallet origin — no query params.
  await withHostedWindow("", () => {
    assert.deepEqual(readPopupParams(), { action: "fiat-transfer", origin: DAPP_ORIGIN });
    clearPopupParams();
    assert.equal(readPopupParams(), null);
  }, store);
});

test("loginTab: one params builder — origin, client_id, redirect_uri fallback", async () => {
  const { Peridot } = await import("../dist/esm/index.js");
  const win = popupMock();
  const calls = [];
  await withOpener(
    (...args) => (calls.push(args), win),
    async (w) => {
      const peridot = Peridot({ popupBaseUrl: POPUP_ORIGIN, clientId: "pidapp_test" });
      // The tab opens synchronously (activation); the PKCE digest sets its URL.
      const p = peridot.auth.loginTab();
      assert.equal(calls.length, 1, "exactly one window.open");
      for (let i = 0; i < 100 && !win.location.href; i++) await new Promise((r) => setTimeout(r, 10));
      const url = new URL(win.location.href);
      assert.equal(url.searchParams.get("popup"), "login");
      assert.equal(url.searchParams.get("origin"), DAPP_ORIGIN);
      assert.equal(url.searchParams.get("client_id"), "pidapp_test");
      // No returnTo given: the app's own origin is the mint/landing target, so
      // a tab whose opener is gone still ends somewhere real.
      assert.equal(url.searchParams.get("redirect_uri"), DAPP_ORIGIN);
      // Public client → the tab supplies an S256 challenge and returns the
      // verifier for `exchange`.
      const challenge = url.searchParams.get("code_challenge");
      assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
      w.emit("message", {
        source: win,
        origin: POPUP_ORIGIN,
        data: { type: "pid-popup-result", ok: true, data: { pidCode: "abc" } },
      });
      const result = await p;
      assert.equal(result.pidCode, "abc");
      assert.match(result.codeVerifier, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(createHash("sha256").update(result.codeVerifier).digest("base64url"), challenge);
    },
  );
});

test("exchange: reuses the loginTab verifier (public-client PKCE)", async () => {
  const { Peridot } = await import("../dist/esm/index.js");
  const win = popupMock();
  let opened = 0;
  await withOpener(
    () => (opened += 1, win),
    async (w) => {
      const peridot = Peridot({ popupBaseUrl: POPUP_ORIGIN, clientId: "pidapp_test" });
      const p = peridot.auth.loginTab();
      for (let i = 0; i < 100 && !win.location.href; i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(opened, 1);
      w.emit("message", {
        source: win,
        origin: POPUP_ORIGIN,
        data: { type: "pid-popup-result", ok: true, data: { pidCode: "abc" } },
      });
      const { pidCode, codeVerifier } = await p;

      const savedFetch = globalThis.fetch;
      let body;
      globalThis.fetch = async (_url, init) => {
        body = JSON.parse(init.body);
        return new Response(JSON.stringify({ pid: "ifal@pid" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      };
      try {
        await peridot.auth.exchange(pidCode, DAPP_ORIGIN, "pidapp_test");
      } finally {
        globalThis.fetch = savedFetch;
      }
      assert.equal(body.codeVerifier, codeVerifier);
    },
  );
});

test("readPopupParams: login is not persisted here (has its own context)", async () => {
  const { readPopupParams } = await import("../dist/esm/popup.js");
  const store = new Map();
  await withHostedWindow(`?popup=login&origin=${DAPP_ORIGIN}`, () => {
    assert.equal(readPopupParams()?.action, "login");
  }, store);
  await withHostedWindow("", () => {
    assert.equal(readPopupParams(), null);
  }, store);
});

test("readPopupParams: parses the first-party flag", async () => {
  const { readPopupParams } = await import("../dist/esm/popup.js");
  await withHostedWindow(`?popup=login&origin=${DAPP_ORIGIN}&first_party=1`, () => {
    const p = readPopupParams();
    assert.equal(p?.action, "login");
    assert.equal(p?.firstParty, true);
    assert.equal(p?.clientId, undefined, "first-party login needs no client_id");
  });
});

test("readPopupParams: parses the session scope", async () => {
  const { readPopupParams } = await import("../dist/esm/popup.js");
  await withHostedWindow(`?popup=login&origin=${DAPP_ORIGIN}&first_party=1&session_scope=web`, () => {
    assert.equal(readPopupParams()?.sessionScope, "web");
  });
});

test("readPopupParams: expected_pid is parsed and survives the OAuth round-trip", async () => {
  const { readPopupParams, clearPopupParams } = await import("../dist/esm/popup.js");
  const store = new Map();
  await withHostedWindow(`?popup=withdraw&origin=${DAPP_ORIGIN}&expected_pid=live2dev@pid`, () => {
    assert.deepEqual(readPopupParams(), { action: "withdraw", origin: DAPP_ORIGIN, expectedPid: "live2dev@pid" });
  }, store);
  // Callback returns to the bare wallet origin — no query params.
  await withHostedWindow("", () => {
    assert.deepEqual(readPopupParams(), { action: "withdraw", origin: DAPP_ORIGIN, expectedPid: "live2dev@pid" });
    clearPopupParams();
    assert.equal(readPopupParams(), null);
  }, store);
});

test("openPeridotPopup: binds expectedPid in the URL and REQUEST", async () => {
  const { openPeridotPopup } = await import("../dist/esm/popup.js");
  const sent = [];
  const win = popupMock();
  win.postMessage = (msg, target) => sent.push({ msg, target });
  const calls = [];
  await withOpener(
    (url, name, features) => (calls.push({ url, name, features }), win),
    async (opener) => {
      const p = openPeridotPopup({
        popupBaseUrl: POPUP_ORIGIN,
        params: { popup: "withdraw" },
        request: { action: "withdraw", payload: { to: "x" }, expectedPid: "live2dev@pid" },
      });
      assert.match(calls[0].url, /expected_pid=live2dev%40pid/);
      opener.emit("message", { source: win, origin: POPUP_ORIGIN, data: { type: "pid-popup-ready" } });
      assert.equal(sent.length, 1);
      assert.equal(sent[0].msg.request.expectedPid, "live2dev@pid");
      opener.emit("message", {
        source: win,
        origin: POPUP_ORIGIN,
        data: { type: "pid-popup-result", ok: true, data: { signature: "s", approvedPid: "live2dev@pid" } },
      });
      assert.deepEqual(await p, { signature: "s", approvedPid: "live2dev@pid" });
    },
  );
});

/** Install a fake hosted login window: `opener` is the dapp window (or null). */
async function withLoginWindow(opener, fn) {
  const saved = globalThis.window;
  const w = {
    location: {
      search: "",
      assigned: null,
      assign(url) {
        w.location.assigned = url;
      },
    },
    opener,
    closed: false,
    close() {
      w.closed = true;
    },
  };
  globalThis.window = w;
  try {
    return await fn(w);
  } finally {
    globalThis.window = saved;
  }
}

const REDIRECT_URI = "https://dapp.example/auth/callback";

test("deliverLoginResult: hands the code to the opener and closes — no redirect", async () => {
  const { deliverLoginResult } = await import("../dist/esm/popup.js");
  const sent = [];
  const opener = { closed: false, postMessage: (msg, target) => sent.push({ msg, target }) };
  await withLoginWindow(opener, (w) => {
    const how = deliverLoginResult(DAPP_ORIGIN, { ok: true, data: { pidCode: "c1" } }, REDIRECT_URI);
    assert.equal(how, "opener");
    assert.deepEqual(sent, [{ msg: { type: "pid-popup-result", ok: true, data: { pidCode: "c1" } }, target: DAPP_ORIGIN }]);
    assert.equal(w.closed, true, "popup closes itself");
    assert.equal(w.location.assigned, null, "the popup never navigates to the dapp");
  });
});

test("deliverLoginResult: no opener → full-page redirect with the code", async () => {
  const { deliverLoginResult } = await import("../dist/esm/popup.js");
  for (const opener of [null, { closed: true, postMessage() { throw new Error("must not post"); } }]) {
    await withLoginWindow(opener, (w) => {
      const how = deliverLoginResult(DAPP_ORIGIN, { ok: true, data: { pidCode: "c2" } }, REDIRECT_URI);
      assert.equal(how, "redirect");
      assert.equal(w.location.assigned, `${REDIRECT_URI}?pid_code=c2`);
      assert.equal(w.closed, false, "nothing to close — the dapp page takes over");
    });
  }
});

test("deliverLoginResult: no opener + deny → redirect with access_denied", async () => {
  const { deliverLoginResult } = await import("../dist/esm/popup.js");
  await withLoginWindow(null, (w) => {
    const how = deliverLoginResult(DAPP_ORIGIN, { ok: false, error: "access_denied" }, REDIRECT_URI);
    assert.equal(how, "redirect");
    assert.equal(w.location.assigned, `${REDIRECT_URI}?error=access_denied`);
  });
});

test("deliverLoginResult: no opener and no redirect_uri → nothing to do", async () => {
  const { deliverLoginResult } = await import("../dist/esm/popup.js");
  await withLoginWindow(null, (w) => {
    assert.equal(deliverLoginResult(DAPP_ORIGIN, { ok: true, data: { pidCode: "c3" } }), "none");
    assert.equal(w.location.assigned, null);
    assert.equal(w.closed, false);
  });
});

test("readPopupParams: parses redirect_uri (http(s) only)", async () => {
  const { readPopupParams } = await import("../dist/esm/popup.js");
  const ok = `?popup=login&origin=${DAPP_ORIGIN}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;
  await withHostedWindow(ok, () => {
    assert.equal(readPopupParams()?.redirectUri, REDIRECT_URI);
  });
  await withHostedWindow(`?popup=login&origin=${DAPP_ORIGIN}&redirect_uri=${encodeURIComponent("javascript:alert(1)")}`, () => {
    assert.equal(readPopupParams()?.redirectUri, undefined);
  });
});

test("popupRequest: carries the client's client_id so the approval screen knows the app", async () => {
  const { Peridot } = await import("../dist/esm/index.js");
  const win = popupMock();
  const calls = [];
  await withOpener(
    (url) => (calls.push(url), win),
    async () => {
      const peridot = Peridot({ baseUrl: "https://api.example", popupBaseUrl: POPUP_ORIGIN, clientId: "pidapp_abc" });
      const p = peridot.popupRequest("withdraw", { amount: "1" });
      assert.equal(calls.length, 1);
      assert.match(calls[0], /popup=withdraw/);
      assert.match(calls[0], /client_id=pidapp_abc/);
      win.close();
      await assert.rejects(p, "closing the popup settles the request");
    },
  );
});

test("popupRequest: omits client_id when the client has none", async () => {
  const { Peridot } = await import("../dist/esm/index.js");
  const win = popupMock();
  const calls = [];
  await withOpener(
    (url) => (calls.push(url), win),
    async () => {
      const peridot = Peridot({ baseUrl: "https://api.example", popupBaseUrl: POPUP_ORIGIN });
      const p = peridot.popupRequest("withdraw", { amount: "1" });
      assert.doesNotMatch(calls[0], /client_id=/);
      win.close();
      await assert.rejects(p);
    },
  );
});
