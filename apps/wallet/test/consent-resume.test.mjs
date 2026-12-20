// L3/L4 wallet side: consent deep-link resume across login + env-bound network.
// Run: `node --test "test/*.test.mjs"` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  clearConsentLink,
  consentOwnsAddressBar,
  consentPath,
  consentRequestOf,
  consentResumeStep,
  resolveConsentLink,
} from "../src/shared/app/consentResume.ts";
import { pathOf } from "../src/shared/app/routes.ts";
import { readBootNetworkMode } from "../src/shared/app/bootMode.ts";

const REQUEST = "11111111-1111-4111-8111-111111111111";

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

describe("consent deep-link resume", () => {
  it("captures the canonical live consent request and restores it after Google returns to /", () => {
    const storage = memoryStorage();
    const live = `/consent?request=${REQUEST}&env=mainnet`;
    assert.equal(consentRequestOf("/consent", `?request=${REQUEST}&env=mainnet`), REQUEST);
    assert.equal(resolveConsentLink("/consent", `?request=${REQUEST}&env=mainnet`, "mainnet", storage), REQUEST);
    assert.equal(storage.map.get("pid_pending_consent"), JSON.stringify({ requestId: REQUEST, mode: "mainnet" }));
    // Google OAuth returns to the bare origin; same tab resumes the consent.
    assert.equal(resolveConsentLink("/", "", "mainnet", storage), REQUEST);
    assert.equal(consentPath(REQUEST, "mainnet"), live);
    clearConsentLink(storage);
    assert.equal(resolveConsentLink("/", "", "mainnet", storage), null);
  });

  it("is network-mode scoped: a testnet consent never resumes on mainnet and vice versa", () => {
    const storage = memoryStorage();
    resolveConsentLink("/consent", `?request=${REQUEST}&env=testnet`, "testnet", storage);
    assert.equal(resolveConsentLink("/", "", "mainnet", storage), null);
    assert.equal(resolveConsentLink("/", "", "testnet", storage), REQUEST);
  });

  it("accepts only canonical /consent + a single UUID request, never arbitrary paths or URLs", () => {
    const storage = memoryStorage();
    assert.equal(consentRequestOf("/consent", "?request=not-a-uuid"), null);
    assert.equal(consentRequestOf("/consent", `?request=${REQUEST}&request=${REQUEST}`), null);
    assert.equal(consentRequestOf("/consent", ""), null);
    assert.equal(consentRequestOf("/other", `?request=${REQUEST}`), null);
    assert.equal(consentRequestOf("https://evil.example/consent", `?request=${REQUEST}`), null);

    storage.setItem("pid_pending_consent", JSON.stringify({ requestId: "https://evil.example", mode: "mainnet" }));
    assert.equal(resolveConsentLink("/", "", "mainnet", storage), null);
    assert.equal(storage.map.has("pid_pending_consent"), false, "invalid pending consent is dropped");

    storage.setItem("pid_pending_consent", JSON.stringify({ path: `https://evil.example/consent?request=${REQUEST}`, mode: "mainnet" }));
    assert.equal(resolveConsentLink("/", "", "mainnet", storage), null);
  });

  it("builds canonical paths only from a UUID and enum mode", () => {
    assert.equal(consentPath(REQUEST, "testnet"), `/consent?request=${REQUEST}&env=testnet`);
    assert.equal(consentPath("not-a-uuid", "mainnet"), null);
    assert.equal(consentPath(REQUEST, "evil"), null);
  });

  it("wires resume, signing-in PID, stack env and owner-conflict handling in the wallet UI", () => {
    const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
    assert.match(app, /resolveConsentLink/);
    assert.match(app, /consentResumeStep/);
    assert.match(app, /consentOwnsAddressBar/);
    assert.match(app, /setScreen\("consent"\)/);

    const consent = readFileSync(new URL("../src/pages/auth/Consent.tsx", import.meta.url), "utf8");
    assert.match(consent, /view\.pid/);
    assert.match(consent, /view\.environment/);
    assert.match(consent, /clearConsentLink/);
    assert.match(consent, /409/);
    assert.match(consent, /Review again/);
    assert.doesNotMatch(consent, /Read your balances and activity/);
  });

  // N1: the resume effect writes the canonical URL and switches to consent, but
  // the address-bar effect from the SAME render still sees screen="home". Run
  // both effects in order over a tiny URL/screen state machine: the restored
  // request must survive and Consent must be able to read it.
  function runShellEffects({ initialScreen = "home", initialUrl = "/", applied = false }) {
    let screen = initialScreen;
    let url = initialUrl;
    let guard = applied;
    const consentRequestId = resolveConsentLink(
      "/",
      "",
      "mainnet",
      memoryStorageWith(REQUEST, "mainnet"),
    );
    let consentLoaded = null;

    // Render 1: authed, bootstrap finished, screen=home, URL="/".
    const step = consentResumeStep({
      consentRequestId,
      screen,
      authed: true,
      applied: guard,
      mode: "mainnet",
    });
    if (step.action === "mark") {
      guard = true;
    } else if (step.action === "apply") {
      if (url !== step.target) url = step.target;
      screen = "consent";
    }
    // Later effect in the same commit still sees the old screen.
    const previousScreen = screen === "consent" && step.action === "apply" ? "home" : screen;
    if (!consentOwnsAddressBar({ consentRequestId, consentApplied: guard, screen: previousScreen })) {
      // Old behavior: address-bar synchronization rewrites to pathOf(screen).
      url = pathOf(previousScreen);
    }
    // Render 2: consent screen mounted; Consent loads from the live URL.
    if (screen === "consent") {
      const [pathname, search = ""] = url.split(/\?(.*)/s);
      consentLoaded = consentRequestOf(pathname, search ? `?${search}` : "");
      guard = true;
    }
    return { url, screen, guard, consentLoaded };
  }

  function memoryStorageWith(requestId, mode) {
    const map = new Map();
    if (requestId) map.set("pid_pending_consent", JSON.stringify({ requestId, mode }));
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
  }

  it("N1: Google return to / preserves the canonical consent query for Consent to load", () => {
    const result = runShellEffects({});
    assert.equal(result.screen, "consent");
    assert.equal(result.url, `/consent?request=${REQUEST}&env=mainnet`);
    assert.equal(result.consentLoaded, REQUEST);
  });

  it("N1: fresh claim/setup landing (/setup or login) waits, then resumes once on home", () => {
    for (const waitingScreen of ["login", "provisioning"]) {
      const storage = memoryStorageWith(REQUEST, "mainnet");
      const id = resolveConsentLink("/", "", "mainnet", storage);
      let screen = waitingScreen;
      let url = "/";
      let applied = false;
      // While waiting, the address-bar effect must not rewrite the URL.
      const held = consentOwnsAddressBar({ consentRequestId: id, consentApplied: applied, screen });
      assert.equal(held, true);
      const waiting = consentResumeStep({ consentRequestId: id, screen, authed: true, applied, mode: "mainnet" });
      assert.equal(waiting.action, "wait");
      // Setup/claim completes and lands Home; same sequence as the Google return.
      screen = "home";
      const result = runShellEffects({ initialScreen: screen, initialUrl: url, applied });
      assert.equal(result.screen, "consent");
      assert.equal(result.url, `/consent?request=${REQUEST}&env=mainnet`);
      assert.equal(result.consentLoaded, REQUEST);
    }
  });

  it("N1: existing-session canonical /consent link still resumes and keeps await/consent guards", () => {
    const result = runShellEffects({
      initialScreen: "home",
      initialUrl: `/consent?request=${REQUEST}&env=mainnet`,
    });
    assert.equal(result.url, `/consent?request=${REQUEST}&env=mainnet`);
    assert.equal(result.consentLoaded, REQUEST);
    assert.equal(
      consentOwnsAddressBar({ consentRequestId: REQUEST, consentApplied: true, screen: "consent" }),
      true,
    );
    assert.equal(
      consentOwnsAddressBar({ consentRequestId: REQUEST, consentApplied: true, screen: "home" }),
      false,
    );
  });
});

describe("link env parameter binds the wallet network mode", () => {
  async function withWindow(search, stored, fn) {
    const saved = globalThis.window;
    const local = new Map(stored ? [["pid_network_mode", stored]] : []);
    const session = new Map();
    const storage = (m) => ({
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    });
    globalThis.window = {
      location: { search },
      localStorage: storage(local),
      sessionStorage: storage(session),
    };
    try {
      return await fn(local, session);
    } finally {
      globalThis.window = saved;
    }
  }

  it("binds consent and payment links to the server-issued env over a stale saved mode", async () => {
    await withWindow(`?request=${REQUEST}&env=testnet`, "mainnet", (local, session) => {
      assert.equal(readBootNetworkMode(), "testnet");
      assert.equal(local.get("pid_network_mode"), "mainnet");
      assert.equal(session.get("pid_popup_network_mode"), "testnet");
    });
    await withWindow("?env=mainnet", "testnet", () => {
      assert.equal(readBootNetworkMode(), "mainnet");
    });
  });

  it("ignores invalid env values and falls back to the saved mode", async () => {
    await withWindow("?env=devnet&request=x", "testnet", () => {
      assert.equal(readBootNetworkMode(), "testnet");
    });
    await withWindow("?env=https://evil.example", "mainnet", () => {
      assert.equal(readBootNetworkMode(), "mainnet");
    });
  });
});
