// Smoke check for the opener-side package. The postMessage protocol itself is
// covered by @peridotvault/pid-sdk-js test/embed.test.mjs (the EmbedBridge).
// Run: pnpm --filter @peridotvault/pid-react-embed test
import { test } from "node:test";
import assert from "node:assert/strict";

test("react-embed exports the wallet component", async () => {
  const mod = await import("../dist/esm/index.js");
  assert.equal(typeof mod.PeridotWalletEmbed, "function");
});

test("rotateEmbedBearer swaps the refresh token for a fresh bearer", async () => {
  const mod = await import("../dist/esm/index.js");
  const seen = [];
  const peridot = {
    auth: {
      refreshRp: async (token) => {
        seen.push(token);
        return { accessToken: "bearer-2", expiresIn: 86400, refreshToken: "refresh-2", refreshExpiresIn: 2592000 };
      },
    },
  };

  const next = await mod.rotateEmbedBearer(peridot, "refresh-1");
  assert.deepEqual(seen, ["refresh-1"]);
  assert.equal(next.accessToken, "bearer-2");
  assert.equal(next.refreshToken, "refresh-2");
});

test("rotateEmbedBearer returns null when the grant is gone", async () => {
  const mod = await import("../dist/esm/index.js");
  const revoked = { auth: { refreshRp: async () => ({ statusCode: 401, message: "Invalid refresh token" }) } };
  const offline = { auth: { refreshRp: async () => { throw new Error("network"); } } };

  assert.equal(await mod.rotateEmbedBearer(revoked, "refresh-1"), null);
  assert.equal(await mod.rotateEmbedBearer(offline, "refresh-1"), null);
});
