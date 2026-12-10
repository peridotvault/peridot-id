import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { prodApiUrlError } from "./vite.check";

export default defineConfig(({ mode }) => {
  // ANT-346 M11: fail the build loudly if a staging/prod bundle would bake
  // in a non-https API URL (Vite inlines VITE_* at build time — a http value
  // here would ship bearer-carrying traffic in the clear).
  const apiErr = prodApiUrlError(process.env.VITE_API_URL, mode);
  if (apiErr) throw new Error(`[ANT-346 M11] ${apiErr}`);
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Installable + offline app shell. The worker precaches the build only:
      // API reads stay network-first (balances must never come from HTTP cache;
      // durable offline data lives in IndexedDB as `device`-tier rows, which is
      // also what an offline boot reads). Google Fonts are the one cross-origin
      // asset cached, or the installed app would fall back to system fonts.
      VitePWA({
        // A waiting build is announced by `shared/app/pwa.ts` and swapped only
        // when the user confirms: a reload must never land mid-send.
        registerType: "prompt",
        injectRegister: null,
        manifest: {
          name: "PeridotID Wallet",
          short_name: "PeridotID",
          description:
            "PeridotID Wallet — non-custodial Solana smart wallet with passkey sign-in. Send, receive, swap, and top up your Rupiah balance.",
          start_url: "/",
          scope: "/",
          display: "standalone",
          background_color: "#151515",
          theme_color: "#151515",
          icons: [
            { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
          ],
        },
        workbox: {
          globPatterns: ["**/*.{js,css,html,svg,woff2}"],
          navigateFallback: "/index.html",
          // No skipWaiting/clientsClaim: the waiting worker only takes over
          // when the update prompt is confirmed, so an open tab never has its
          // chunks pruned underneath it while the user is still working.
          // The Solana vendor chunk is over workbox's 2 MiB default; without
          // this the app shell would silently miss its biggest file offline.
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\//,
              handler: "StaleWhileRevalidate",
              options: { cacheName: "google-fonts-css" },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\//,
              handler: "CacheFirst",
              options: {
                cacheName: "google-fonts",
                expiration: { maxEntries: 30, maxAgeSeconds: 31_536_000 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
          ],
        },
      }),
    ],
    server: { port: 3302 },
    preview: { port: 3302 },
  // Browser polyfills for Node globals the Solana libs expect at module
  // top level (@solana/spl-token calls Buffer.from during its own import —
  // without this the app boots to a white blank page with
  // "ReferenceError: Buffer is not defined"). Runtime assignment lives in
  // src/shared/shims.ts (imported first by main.tsx); this wires the
  // bundler side: `global` -> globalThis, `buffer` resolvable + prebundled.
  define: { global: "globalThis" },
  resolve: { alias: { buffer: "buffer" } },
  optimizeDeps: { include: ["buffer"] },
  };
});
