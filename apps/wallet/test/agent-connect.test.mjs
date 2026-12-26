// Connect shortcut for MCP assistants: URL validation, resource-URL resolution,
// loopback hint and clipboard result states.
// Run: node --test "test/*.test.mjs" from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ASSISTANT_CONNECT_COPY,
  ASSISTANT_CONNECT_URLS,
  ASSISTANT_GUIDES,
  ASSISTANT_GUIDE_ORDER,
  CHATGPT_DEFAULT_CONNECT_URL,
  CLAUDE_DEFAULT_CONNECT_URL,
  CONNECT_FALLBACK_HINT,
  LOCAL_MCP_URL_HINT,
  MCP_APPROVAL_STEPS,
  MCP_SAFETY_NOTE,
  allowedConnectUrl,
  allowedMcpResourceUrl,
  copyText,
  defaultMcpResourceUrl,
  fetchMcpResourceUrl,
  needsPublicMcpUrlHint,
  resetMcpResourceCache,
  guideCommandText,
  resolveAssistantConnectUrls,
  resolveMcpResourceUrl,
} from "../src/shared/app/agentConnect.ts";

describe("assistant connect URLs", () => {
  it("defaults to https settings pages", () => {
    assert.equal(new URL(CHATGPT_DEFAULT_CONNECT_URL).protocol, "https:");
    assert.equal(new URL(CLAUDE_DEFAULT_CONNECT_URL).protocol, "https:");
    assert.equal(new URL(ASSISTANT_CONNECT_URLS.chatgpt).protocol, "https:");
    assert.equal(new URL(ASSISTANT_CONNECT_URLS.claude).protocol, "https:");
  });

  it("accepts a valid https override on the vendor host", () => {
    assert.equal(
      allowedConnectUrl("https://chatgpt.com/g/gp-123/settings", "chatgpt"),
      "https://chatgpt.com/g/gp-123/settings",
    );
    assert.equal(allowedConnectUrl("https://claude.ai/customize/connectors", "claude"), "https://claude.ai/customize/connectors");
  });

  it("ignores invalid, non-https, credentialed or off-host overrides", () => {
    for (const bad of [
      "http://chatgpt.com/#settings/Connectors",
      "javascript:alert(1)",
      "https://evil.example/chatgpt",
      "https://user:pass@chatgpt.com/settings",
      "not a url",
      "",
      undefined,
    ]) {
      assert.equal(allowedConnectUrl(bad, "chatgpt"), null, `rejected ${String(bad)}`);
    }
    assert.equal(allowedConnectUrl("https://claude.ai/settings/connectors", "chatgpt"), null);
  });

  it("falls back to the defaults when env overrides are invalid or absent", () => {
    assert.deepEqual(resolveAssistantConnectUrls({}), {
      chatgpt: CHATGPT_DEFAULT_CONNECT_URL,
      claude: CLAUDE_DEFAULT_CONNECT_URL,
    });
    assert.deepEqual(
      resolveAssistantConnectUrls({
        VITE_CHATGPT_CONNECT_URL: "http://evil.example/x",
        VITE_CLAUDE_CONNECT_URL: "https://claude.ai/settings/connectors",
      }),
      { chatgpt: CHATGPT_DEFAULT_CONNECT_URL, claude: "https://claude.ai/settings/connectors" },
    );
  });

  it("ships three steps per assistant plus fallback and local-URL copy", () => {
    assert.equal(ASSISTANT_CONNECT_COPY.chatgpt.steps.length, 3);
    assert.equal(ASSISTANT_CONNECT_COPY.claude.steps.length, 3);
    assert.equal(ASSISTANT_CONNECT_COPY.chatgpt.name, "ChatGPT");
    assert.equal(ASSISTANT_CONNECT_COPY.claude.name, "Claude");
    assert.match(CONNECT_FALLBACK_HINT, /Connectors/);
    assert.match(LOCAL_MCP_URL_HINT, /MCP_RESOURCE_URL/);
    assert.match(LOCAL_MCP_URL_HINT, /Local code agents/);
  });

  it("ships complete setup guides for cloud and local agents", () => {
    assert.deepEqual([...ASSISTANT_GUIDE_ORDER], ["chatgpt", "claude", "claude-code", "codex", "other"]);
    for (const key of ASSISTANT_GUIDE_ORDER) {
      const guide = ASSISTANT_GUIDES[key];
      assert.equal(guide.key, key);
      assert.ok(guide.label.length > 0);
      assert.ok(guide.name.length > 0);
      assert.ok(guide.intro.length > 0);
      assert.ok(guide.steps.length >= 4, `${key} has complete numbered steps`);
      assert.ok(guide.steps.some((step) => /consent|Allow|approve/i.test(step)), `${key} explains web approval`);
    }
    assert.equal(ASSISTANT_GUIDES.chatgpt.cloud, true);
    assert.equal(ASSISTANT_GUIDES.claude.cloud, true);
    assert.notEqual(ASSISTANT_GUIDES["claude-code"].cloud, true);
    assert.notEqual(ASSISTANT_GUIDES.codex.cloud, true);

    const claudeCode = ASSISTANT_GUIDES["claude-code"].commands;
    assert.equal(claudeCode.length, 1);
    assert.equal(
      guideCommandText(claudeCode[0].template, "https://api.peridot.id/mcp"),
      "claude mcp add --transport http peridot-id https://api.peridot.id/mcp",
    );
    const codex = ASSISTANT_GUIDES.codex.commands;
    assert.equal(codex.length, 2);
    assert.equal(
      guideCommandText(codex[0].template, "http://localhost:3300/mcp"),
      "codex mcp add peridot-id --url http://localhost:3300/mcp",
    );
    assert.equal(codex[1].template, "codex mcp login peridot-id");
    assert.equal(ASSISTANT_GUIDES.other.commands, undefined);
    assert.ok(MCP_APPROVAL_STEPS.length >= 3);
    assert.match(MCP_SAFETY_NOTE, /keys|seed/);
  });
});

describe("MCP resource URL", () => {
  it("builds the fallback from the mainnet API base without a trailing slash", () => {
    assert.equal(defaultMcpResourceUrl("https://api.peridot.id/"), "https://api.peridot.id/mcp");
    assert.equal(defaultMcpResourceUrl("http://localhost:3300"), "http://localhost:3300/mcp");
  });

  it("accepts https on the configured host or its subdomain, and loopback http", () => {
    const api = "https://api.peridot.id";
    assert.equal(allowedMcpResourceUrl("https://api.peridot.id/mcp", api), "https://api.peridot.id/mcp");
    assert.equal(allowedMcpResourceUrl("https://mcp.api.peridot.id/mcp", api), "https://mcp.api.peridot.id/mcp");
    assert.equal(allowedMcpResourceUrl("http://localhost:3300/mcp", "http://localhost:3300"), "http://localhost:3300/mcp");
  });

  it("rejects off-host, non-https remote, wrong-path, credentialed or non-string values", () => {
    const api = "https://api.peridot.id";
    for (const bad of [
      "https://evil.example/mcp",
      "http://api.peridot.id/mcp",
      "https://api.peridot.id/other",
      "https://api.peridot.id/mcp/../admin",
      "https://user:pass@api.peridot.id/mcp",
      "javascript:alert(1)",
      "",
      42,
      null,
    ]) {
      assert.equal(allowedMcpResourceUrl(bad, api), null, `rejected ${String(bad)}`);
    }
    assert.equal(allowedMcpResourceUrl("http://evil.example/mcp", "http://localhost:3300"), null);
  });

  it("reads protected-resource metadata and validates its resource", async () => {
    let seen = null;
    const fetcher = async (url, init) => {
      seen = { url, init };
      return { ok: true, json: async () => ({ resource: "https://api.peridot.id/mcp" }) };
    };
    const result = await fetchMcpResourceUrl("https://api.peridot.id/", fetcher);
    assert.equal(result, "https://api.peridot.id/mcp");
    assert.equal(seen.url, "https://api.peridot.id/.well-known/oauth-protected-resource");
    assert.ok(seen.init.signal, "bounded timeout signal is passed");
  });

  it("falls back on non-ok, invalid resource, thrown fetch or bad JSON", async () => {
    const api = "https://api.peridot.id";
    const fallback = "https://api.peridot.id/mcp";
    const cases = [
      async () => ({ ok: false, json: async () => ({}) }),
      async () => ({ ok: true, json: async () => ({ resource: "https://evil.example/mcp" }) }),
      async () => {
        throw new Error("offline");
      },
      async () => ({
        ok: true,
        json: async () => {
          throw new Error("bad json");
        },
      }),
    ];
    for (const fetcher of cases) {
      assert.equal(await fetchMcpResourceUrl(api, fetcher), fallback);
    }
  });

  it("memoizes the resolved URL, shares concurrent reads and refetches after the TTL", async () => {
    resetMcpResourceCache();
    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      return { ok: true, json: async () => ({ resource: "https://api.peridot.id/mcp" }) };
    };
    let now = 1_000;
    const first = await resolveMcpResourceUrl("https://api.peridot.id", fetcher, () => now);
    const second = await resolveMcpResourceUrl("https://api.peridot.id", fetcher, () => now);
    assert.equal(first, "https://api.peridot.id/mcp");
    assert.equal(second, first);
    assert.equal(calls, 1);

    await Promise.all([
      resolveMcpResourceUrl("https://api.peridot.id", fetcher, () => now + 11 * 60_000),
      resolveMcpResourceUrl("https://api.peridot.id", fetcher, () => now + 11 * 60_000),
    ]);
    assert.equal(calls, 2, "concurrent post-TTL callers share one read");
    resetMcpResourceCache();
  });
});

describe("local URL hint", () => {
  it("flags loopback and non-https resource URLs as unreachable from cloud connectors", () => {
    assert.equal(needsPublicMcpUrlHint("https://api.peridot.id/mcp"), false);
    assert.equal(needsPublicMcpUrlHint("http://localhost:3300/mcp"), true);
    assert.equal(needsPublicMcpUrlHint("http://192.168.1.5:3300/mcp"), true);
    assert.equal(needsPublicMcpUrlHint("not a url"), true);
  });
});

describe("copyText", () => {
  it("returns ok after writing the text", async () => {
    const writes = [];
    const result = await copyText("https://api.peridot.id/mcp", {
      writeText: async (text) => {
        writes.push(text);
      },
    });
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(writes, ["https://api.peridot.id/mcp"]);
  });

  it("returns an error state when the clipboard rejects or is unavailable", async () => {
    const rejected = await copyText("x", {
      writeText: async () => {
        throw new Error("denied");
      },
    });
    assert.equal(rejected.ok, false);
    assert.equal(typeof rejected.error, "string");
    assert.ok(rejected.error.length > 0);

    const missing = await copyText("x", undefined);
    assert.equal(missing.ok, false);
    assert.equal(typeof missing.error, "string");
  });
});

describe("agent revoke contract", () => {
  it("returns true on success and the ApiError body on a non-2xx response", async () => {
    const { Peridot } = await import("@peridotvault/pid-sdk-js");
    const saved = globalThis.fetch;
    const respond = (status, body) => async () =>
      new Response(JSON.stringify(body ?? {}), {
        status,
        headers: { "content-type": "application/json" },
      });
    try {
      globalThis.fetch = respond(200, {});
      const peridot = Peridot({ baseUrl: "http://localhost:3301", cache: false });
      assert.equal(await peridot.agent.revokeConnection("grant-1"), true);
      globalThis.fetch = respond(500, { statusCode: 500, message: "boom" });
      const res = await peridot.agent.revokeConnection("grant-1");
      assert.equal(res.statusCode, 500);
      assert.equal(res.message, "boom");
    } finally {
      globalThis.fetch = saved;
    }
  });
});

describe("MCP UI audit regressions", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("AiAssistants surfaces load/revoke failures, loading and testnet notice", () => {
    const src = read("../src/pages/identity/AiAssistants.tsx");
    assert.match(src, /statusCode/);
    assert.match(src, /Couldn't load connected assistants/);
    assert.match(src, /<Retry/);
    assert.match(src, /Loading connected assistants/);
    assert.match(src, /mainnet-only/i);
    assert.match(src, /res !== true/);
    assert.match(src, /m\.scopes/);
    assert.match(src, /m\.accountIds\.length/);
    assert.match(src, /lastUsedLabel\(m\.lastUsedAt\)/);
    assert.match(src, /urlResolving/);
    assert.doesNotMatch(src, /Ask ChatGPT about your portfolio/);
    assert.match(src, /SegmentedControl/);
    assert.match(src, /ASSISTANT_GUIDES/);
    assert.match(src, /guideCommandText/);
    assert.match(src, /How approval works/);
    assert.match(src, /MCP_SAFETY_NOTE/);
    assert.match(src, /CommandBlock/);
  });

  it("Consent shows exact client identity, Solana accounts and rebalance wording", () => {
    const src = read("../src/pages/auth/Consent.tsx");
    assert.match(src, /view\.clientId/);
    assert.match(src, /view\.clientName/);
    assert.match(src, /view\.redirectUri/);
    assert.match(src, /view\.resource/);
    assert.match(src, /view\.expiresAt/);
    assert.match(src, /Update saved rebalance target tokens — never moves funds/);
    assert.match(src, /namespace === "solana"/);
    assert.match(src, /accountMenu/);
    assert.match(src, /Solana \(/);
  });

  it("Home card copy matches the actual MCP tools (no portfolio claim)", () => {
    const src = read("../src/pages/home/Home.tsx");
    assert.doesNotMatch(src, /Ask ChatGPT about your portfolio/);
    assert.match(src, /risk profile and asset classes/);
  });
});
