import bs58 from "bs58";
import { WalletConnectModal } from "@walletconnect/modal";
import UniversalProvider from "@walletconnect/universal-provider";
import { bytesToBase64, utf8ToHex, type WalletConnector } from "@peridotvault/pid-sdk-js";
import { walletConnectProjectId } from "./mobileWallets";

/**
 * Mobile PWA / Safari connector for every WalletConnect-compatible wallet.
 *
 * Safari and installed PWAs have no injected provider, so the user picks a
 * wallet in the WalletConnect modal and approves in the wallet app. The
 * session's peer metadata carries the wallet's own name/icon, which becomes
 * the provider label (and code) sent to the API — no per-wallet code here.
 */

const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
// Same chains the wallet supports for injected EVM wallets.
const EVM_CHAINS = ["eip155:1", "eip155:56", "eip155:8453", "eip155:42161"];
const MODAL_CHAINS = [...EVM_CHAINS, SOLANA_MAINNET];

function walletCode(name: string): string {
  let code = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(code)) code = `w_${code}`;
  return code.slice(0, 32) || "walletconnect";
}

function metadata() {
  return {
    name: "PeridotID",
    description: "Sign in with your wallet to PeridotID.",
    url: window.location.origin,
    icons: [`${window.location.origin}/icons/icon-192.png`],
  };
}

/** CAIP-10 account: `<namespace>:<reference>:<address>`. */
function parseAccount(account: string): { namespace: string; reference: string; address: string } | null {
  const [namespace, reference, ...rest] = account.split(":");
  const address = rest.join(":");
  if (!namespace || !reference || !address) return null;
  return { namespace, reference, address };
}

export async function walletConnectConnector(projectId = walletConnectProjectId()): Promise<WalletConnector> {
  if (!projectId) throw new Error("WalletConnect is not configured for this build.");
  const modal = new WalletConnectModal({
    projectId,
    chains: MODAL_CHAINS,
    themeMode: "dark",
  });
  const provider = await UniversalProvider.init({
    projectId,
    metadata: metadata(),
    relayUrl: "wss://relay.walletconnect.org",
  });

  let label = "WalletConnect";
  let kind = "walletconnect";
  let namespace: "solana" | "evm" = "solana";
  let reference = "mainnet-beta";
  let chain = SOLANA_MAINNET;
  let address: string | null = null;

  const onDisplayUri = (uri: string) => {
    void modal.openModal({ uri, chains: MODAL_CHAINS });
  };

  return {
    get kind() {
      return kind;
    },
    get label() {
      return label;
    },
    get namespace() {
      return namespace;
    },
    get reference() {
      return reference;
    },
    async connect() {
      let opened = false;
      let settled = false;
      let cancelled = false;
      let rejectCancel: ((e: Error) => void) | null = null;
      const cancel = new Promise<never>((_, reject) => {
        rejectCancel = reject;
      });
      // A closed modal means the user backed out; abort the pairing so the
      // connect promise cannot hang forever.
      const unsubscribe = modal.subscribeModal((state) => {
        if (state.open) opened = true;
        if (opened && !state.open && !settled && !cancelled) {
          cancelled = true;
          try {
            provider.abortPairingAttempt();
          } catch {
            // pairing already torn down
          }
          rejectCancel?.(new Error("Wallet sign-in was cancelled."));
        }
      });
      provider.on("display_uri", onDisplayUri);
      let session: Awaited<ReturnType<typeof provider.connect>>;
      try {
        session = await Promise.race([
          provider.connect({
            optionalNamespaces: {
              solana: { methods: ["solana_signMessage"], chains: [SOLANA_MAINNET], events: ["accountsChanged"] },
              // 155 decimal chain ids are resolved by UniversalProvider itself.
              eip155: {
                methods: ["personal_sign"],
                chains: EVM_CHAINS,
                events: ["accountsChanged", "chainChanged"],
              },
            },
          }),
          cancel,
        ]);
      } finally {
        settled = true;
        unsubscribe();
        provider.off("display_uri", onDisplayUri);
        modal.closeModal();
      }
      if (!session) throw new Error("WalletConnect returned no session.");

      const peerName = session.peer?.metadata?.name?.trim();
      if (peerName) {
        label = peerName.slice(0, 80);
        kind = walletCode(peerName);
      }

      const solana = session.namespaces?.solana?.accounts?.[0];
      const evm = session.namespaces?.eip155?.accounts?.[0];
      const picked = solana ? parseAccount(solana) : evm ? parseAccount(evm) : null;
      if (!picked) throw new Error("WalletConnect returned no account.");
      address = picked.address;
      if (picked.namespace === "solana") {
        namespace = "solana";
        reference = "mainnet-beta";
        chain = SOLANA_MAINNET;
      } else {
        namespace = "evm";
        reference = String(parseInt(picked.reference, 10) || 1);
        chain = `eip155:${reference}`;
      }
      return address;
    },
    async signMessage(addr, message) {
      if (!address) throw new Error("Connect the wallet first.");
      if (namespace === "evm") {
        const signature = await provider.request<string>(
          { method: "personal_sign", params: [utf8ToHex(message), addr] },
          chain,
        );
        if (typeof signature !== "string") throw new Error(`${label} returned no signature`);
        return signature;
      }
      const result = await provider.request<{ signature?: unknown }>(
        {
          method: "solana_signMessage",
          params: { message: bs58.encode(new TextEncoder().encode(message)), pubkey: addr },
        },
        chain,
      );
      const signature = result?.signature;
      if (typeof signature !== "string") throw new Error(`${label} returned no signature`);
      return bytesToBase64(bs58.decode(signature));
    },
    async disconnect() {
      await provider.disconnect().catch(() => undefined);
    },
  };
}
