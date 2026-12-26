import type { WalletConnector } from "@peridotvault/pid-sdk-js";
import { utf8ToHex } from "@peridotvault/pid-sdk-js";
import { createEVMClient } from "@metamask/connect-evm";

export type MobileWalletKind = "phantom" | "metamask" | "walletconnect";

/** Public WalletConnect (Reown) project id; null when the build has none. */
export function walletConnectProjectId(): string | null {
  const value = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function hasWalletConnect(): boolean {
  return walletConnectProjectId() !== null;
}

/** Phone / tablet browser (Safari, Chrome, installed PWA) — no injected extension there. */
export function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/android|iphone|ipad|ipod/i.test(ua)) return true;
  // iPadOS reports MacIntel, only touch points give it away.
  return navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua);
}

// Public RPC endpoints for the chains the wallet supports (1 / 56 / 8453 / 42161).
// MetaMask Connect requires the map; the login flow itself only signs a message.
const SUPPORTED_NETWORKS = {
  "0x1": "https://ethereum-rpc.publicnode.com",
  "0x38": "https://bsc-rpc.publicnode.com",
  "0x2105": "https://base-rpc.publicnode.com",
  "0xa4b1": "https://arbitrum-one-rpc.publicnode.com",
} as const;

let clientPromise: ReturnType<typeof createEVMClient> | null = null;

function getClient() {
  clientPromise ??= createEVMClient({
    dapp: {
      name: "PeridotID",
      url: window.location.origin,
      iconUrl: `${window.location.origin}/icons/icon-192.png`,
    },
    api: { supportedNetworks: SUPPORTED_NETWORKS },
    analytics: { enabled: false },
    ui: { headless: true, showInstallModal: false },
    mobile: { useDeeplink: true },
    skipAutoAnnounce: true,
  });
  return clientPromise;
}

/** MetaMask on mobile Safari/PWA via MetaMask Connect (relay + deeplink). */
export async function metamaskMobileConnector(): Promise<WalletConnector> {
  const client = await getClient();
  let reference = "1";
  return {
    kind: "metamask",
    label: "MetaMask",
    namespace: "evm",
    get reference() {
      return reference;
    },
    async connect() {
      const { accounts, chainId } = await client.connect({
        chainIds: ["0x1", "0x38", "0x2105", "0xa4b1"],
      });
      const address = accounts[0];
      if (!address) throw new Error("MetaMask returned no account");
      reference = String(parseInt(chainId, 16));
      return address;
    },
    async signMessage(addr, message) {
      const provider = client.getProvider();
      const signature = await provider.request({
        method: "personal_sign",
        params: [utf8ToHex(message), addr],
      });
      if (typeof signature !== "string") throw new Error("MetaMask returned no signature");
      return signature;
    },
  };
}
