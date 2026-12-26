// External-wallet connectors for the embedded login modal and the first-party
// wallet's login screen (stage 4 of docs/plan/04-embedded-login-sdk.md).
//
// The connectors only DISCOVER a provider, ask for the address and relay a
// signature. Keys never leave the wallet: this module receives an address and
// a signature, nothing else. No wallet SDKs are bundled — injected wallets
// announce themselves through EIP-6963 (EVM) or Wallet Standard (Solana), and
// the bare `window.ethereum` / `window.phantom` globals remain as fallbacks.

export type WalletKind = string;

export interface SolanaProvider {
  isPhantom?: boolean;
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: { toString(): string } }>;
  signMessage(message: Uint8Array, encoding?: string): Promise<{ signature: Uint8Array }>;
}

export interface EvmProvider {
  isMetaMask?: boolean;
  /** Phantom's own EVM provider at `window.phantom.ethereum`. */
  isPhantom?: boolean;
  /**
   * Brave Wallet's provider, which also sets `isMetaMask: true` for dapp
   * compatibility (wallet-docs.brave.com/ethereum/wallet-detection).
   */
  isBraveWallet?: boolean;
  /** EIP-1193 multi-provider list injected when several wallets are installed. */
  providers?: EvmProvider[];
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

export interface InjectedWallets {
  /** Phantom injects a namespace object: the provider is `window.phantom.solana`. */
  phantom?: { solana?: SolanaProvider; ethereum?: EvmProvider };
  solana?: SolanaProvider;
  ethereum?: EvmProvider;
}

export interface WalletConnector {
  /** Provider code sent to the API as `providerCode` (`[a-z][a-z0-9_]{1,31}`). */
  kind: WalletKind;
  /** Wallet-reported display name. */
  label: string;
  namespace: "solana" | "evm";
  /** Default chain reference for the login challenge. */
  reference: string;
  /** Data-URL icon when the wallet announced one. */
  icon?: string;
  /** Address of the connected account. */
  connect(): Promise<string>;
  /** Signature over the exact UTF-8 message: base64 (Solana) / hex (EVM). */
  signMessage(address: string, message: string): Promise<string>;
  /** Optional transport teardown (e.g. close a WalletConnect session). */
  disconnect?(): Promise<void>;
}

/** Base64 without Node's Buffer (browser + SSR-safe). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Hex-encode UTF-8 text for `personal_sign`. */
export function utf8ToHex(message: string): `0x${string}` {
  const bytes = new TextEncoder().encode(message);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `0x${hex}`;
}

/**
 * Anything a wallet throws → a real `Error`. EIP-1193 rejections arrive as plain
 * `{ code, message }` objects, and `String(obj)` renders as "[object Object]" in
 * the login screen instead of the wallet's own reason.
 */
function walletError(e: unknown, label: string): Error {
  if (e instanceof Error) return e;
  const message = (e as { message?: unknown } | null | undefined)?.message;
  return new Error(typeof message === "string" && message.trim() ? message : `${label} request failed`);
}

/** Run a provider call, normalizing whatever it rejects with. */
function fromWallet<T>(label: string, call: () => Promise<T>): Promise<T> {
  return call().catch((e: unknown) => {
    throw walletError(e, label);
  });
}

/** Lower-case provider code matching the API's `^[a-z][a-z0-9_]{1,31}$`. */
function walletCode(source: string): string {
  let code = source.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(code)) code = `w_${code}`;
  return code.slice(0, 32) || "wallet";
}

function phantom(provider: SolanaProvider): WalletConnector {
  return {
    kind: "phantom",
    label: "Phantom",
    namespace: "solana",
    reference: "mainnet-beta",
    async connect() {
      const res = await fromWallet("Phantom", () => provider.connect());
      return res.publicKey.toString();
    },
    async signMessage(_addr, message) {
      const { signature } = await fromWallet("Phantom", () =>
        provider.signMessage(new TextEncoder().encode(message), "utf8"),
      );
      return bytesToBase64(signature);
    },
  };
}

/**
 * Connect, with one recovery: when `eth_requestAccounts` fails, an origin that
 * already granted access still answers `eth_accounts` (no prompt). That covers
 * MetaMask's one-pending-permission rule (a previous attempt that never settled
 * — closed window, browser crash, double click) and any prompt that died with
 * its window. If nothing was granted, the wallet's own error is rethrown.
 */
async function accountsOrThrow(provider: EvmProvider, e: Error): Promise<string[]> {
  const known = await provider.request({ method: "eth_accounts" }).catch(() => null);
  if (Array.isArray(known) && typeof known[0] === "string") return known as string[];
  throw e;
}

function evm(kind: WalletKind, label: string, provider: EvmProvider, icon?: string): WalletConnector {
  // The wallet's OWN network, read once connected. A hardcoded "1" makes SIWE
  // validation fail on any chain the wallet is not on.
  let chainRef = "1";
  return {
    kind,
    label,
    namespace: "evm",
    ...(icon ? { icon } : {}),
    get reference() {
      return chainRef;
    },
    async connect() {
      const accounts = await fromWallet(label, () => provider.request({ method: "eth_requestAccounts" })).catch(
        (e: Error) => accountsOrThrow(provider, e),
      );
      const first = Array.isArray(accounts) ? accounts[0] : undefined;
      if (typeof first !== "string") throw new Error(`${label} returned no account`);
      const hex = await provider.request({ method: "eth_chainId" }).catch(() => null);
      if (typeof hex === "string" && /^0x[0-9a-f]+$/i.test(hex)) chainRef = String(parseInt(hex, 16));
      return first;
    },
    async signMessage(addr, message) {
      // personal_sign (EIP-191): the server verifies with the same encoding.
      // shortcut: fixed gap between the connect popup closing and the sign popup
      // opening — Brave/Chromium has crashed on extension-popup teardown races.
      // Drop it once the wallet UI is a side panel everywhere.
      await new Promise((resolve) => setTimeout(resolve, 250));
      const signature = await fromWallet(label, () =>
        provider.request({ method: "personal_sign", params: [utf8ToHex(message), addr] }),
      );
      if (typeof signature !== "string") throw new Error(`${label} returned no signature`);
      return signature;
    },
  };
}

/**
 * The provider that really is MetaMask. `isMetaMask` alone is not proof: Brave
 * Wallet sets it too (so sites keep working), and Phantom's proxy sets it. Both
 * answer `eth_requestAccounts` with their own UI, so labelling either one
 * "MetaMask" sends the user to the wrong wallet.
 */
function metaMaskProvider(ethereum: EvmProvider | undefined): EvmProvider | undefined {
  const list = ethereum?.providers?.length ? ethereum.providers : [ethereum];
  return list.find((p) => p?.isMetaMask === true && p.isPhantom !== true && p.isBraveWallet !== true);
}

/**
 * Bare injected providers (pre-EIP-6963), in display order. Empty when no
 * extension is installed — the modal then reports "no wallet found" instead of
 * failing on a click.
 */
export function detectWallets(injected?: InjectedWallets): WalletConnector[] {
  const source = injected ?? (typeof window === "undefined" ? {} : (window as unknown as InjectedWallets));
  const wallets: WalletConnector[] = [];
  // Bare `window.solana` belongs to whichever wallet claimed it (Plug etc.) —
  // only Phantom's own provider (or one that says it is Phantom) is labelled
  // Phantom; every other wallet is discovered through Wallet Standard.
  const solana = source.phantom?.solana ?? (source.solana?.isPhantom ? source.solana : undefined);
  if (solana) wallets.push(phantom(solana));
  // `window.ethereum` is contested — Phantom's proxy and Brave Wallet both claim
  // `isMetaMask`, so trusting that flag alone opens the wrong wallet (Brave
  // Wallet's panel instead of MetaMask). Require a real MetaMask provider.
  const metaMask = metaMaskProvider(source.ethereum);
  if (metaMask) wallets.push(evm("metamask", "MetaMask", metaMask));
  if (source.phantom?.ethereum) wallets.push(evm("phantom", "Phantom (EVM)", source.phantom.ethereum));
  return wallets;
}

/** EIP-6963 announce payload (`eip6963:announceProvider`). */
interface AnnouncedProvider {
  info: { uuid: string; name: string; icon?: string; rdns: string };
  provider: EvmProvider;
}

/**
 * Ask every installed wallet to announce itself (EIP-6963). Every announcing
 * wallet becomes a connector with its own name/icon; the reverse-DNS id is
 * the provider code (except the two legacy catalogue codes).
 */
function announcedProviders(timeoutMs = 150): Promise<Map<string, AnnouncedProvider>> {
  if (typeof window === "undefined") return Promise.resolve(new Map());
  const found = new Map<string, AnnouncedProvider>();
  const onAnnounce = (event: Event) => {
    const detail = (event as CustomEvent<AnnouncedProvider>).detail;
    if (detail?.info?.rdns && detail.provider) found.set(detail.info.rdns, detail);
  };
  window.addEventListener("eip6963:announceProvider", onAnnounce);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  return new Promise((resolve) =>
    setTimeout(() => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
      resolve(found);
    }, timeoutMs),
  );
}

/** Known EIP-6963 reverse-DNS ids → stable provider codes already in the catalogue. */
const KNOWN_EVM_RDNS: Record<string, string> = {
  "io.metamask": "metamask",
  "app.phantom": "phantom",
};

interface StandardAccount {
  address: string;
  chains?: readonly string[];
}

interface StandardWallet {
  name: string;
  icon?: string;
  chains?: readonly string[];
  accounts?: readonly StandardAccount[];
  features: Record<string, unknown>;
}

interface StandardRegisterApi {
  register(wallet: StandardWallet): void;
  unregister(wallet: StandardWallet): void;
}

/**
 * Ask every Wallet Standard wallet on the page to register itself. Wallets
 * register on load (`wallet-standard:register-wallet`) and again when the app
 * announces (`wallet-standard:app-ready`), so both directions are handled.
 */
function standardWallets(timeoutMs = 150): Promise<StandardWallet[]> {
  if (typeof window === "undefined") return Promise.resolve([]);
  const found = new Map<string, StandardWallet>();
  const api: StandardRegisterApi = {
    register(wallet) {
      if (wallet && typeof wallet.name === "string" && wallet.features) found.set(wallet.name, wallet);
    },
    unregister(wallet) {
      if (wallet && typeof wallet.name === "string") found.delete(wallet.name);
    },
  };
  const onRegister = (event: Event) => {
    const callback = (event as CustomEvent<unknown>).detail;
    if (typeof callback !== "function") return;
    try {
      (callback as (api: StandardRegisterApi) => void)(api);
    } catch {
      // a broken wallet's registration never blocks the others
    }
  };
  window.addEventListener("wallet-standard:register-wallet", onRegister);
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  return new Promise((resolve) =>
    setTimeout(() => {
      window.removeEventListener("wallet-standard:register-wallet", onRegister);
      resolve([...found.values()]);
    }, timeoutMs),
  );
}

interface StandardConnectFeature {
  connect(input?: { silent?: boolean }): Promise<{ accounts: readonly StandardAccount[] }>;
}

interface StandardSignMessageFeature {
  signMessage(
    ...inputs: Array<{ account: StandardAccount; message: Uint8Array }>
  ): Promise<Array<{ signedMessage: Uint8Array; signature: Uint8Array }>>;
}

function standardConnector(wallet: StandardWallet): WalletConnector | null {
  const connect = wallet.features["standard:connect"] as StandardConnectFeature | undefined;
  const signMessage = wallet.features["solana:signMessage"] as StandardSignMessageFeature | undefined;
  if (typeof connect?.connect !== "function" || typeof signMessage?.signMessage !== "function") return null;
  const label = wallet.name;
  let account: StandardAccount | null = null;
  return {
    kind: walletCode(wallet.name),
    label,
    namespace: "solana",
    reference: "mainnet-beta",
    ...(typeof wallet.icon === "string" && wallet.icon ? { icon: wallet.icon } : {}),
    async connect() {
      const res = await fromWallet(label, () => connect.connect());
      const accounts = res.accounts ?? [];
      const picked =
        accounts.find((a) => a.chains?.includes("solana:mainnet") || a.chains?.includes("solana:mainnet-beta")) ??
        accounts[0];
      if (!picked) throw new Error(`${label} returned no account`);
      account = picked;
      return picked.address;
    },
    async signMessage(addr, message) {
      const target = account ?? { address: addr };
      const [out] = await fromWallet(label, () =>
        signMessage.signMessage({ account: target, message: new TextEncoder().encode(message) }),
      );
      if (!out?.signature) throw new Error(`${label} returned no signature`);
      return bytesToBase64(out.signature);
    },
  };
}

/**
 * `detectWallets`, plus every wallet that announces itself over EIP-6963
 * (all EVM extensions) or Wallet Standard (all Solana wallets). Use this
 * wherever the user picks a wallet: the list is whatever the page's wallets
 * say they are, with no per-brand code.
 */
export async function discoverWallets(injected?: InjectedWallets): Promise<WalletConnector[]> {
  const wallets = detectWallets(injected);
  const [announced, standard] = await Promise.all([announcedProviders(), standardWallets()]);
  const byKey = new Map(wallets.map((w) => [`${w.namespace}:${w.kind}`, w]));
  const merge = (connector: WalletConnector) => {
    const key = `${connector.namespace}:${connector.kind}`;
    const index = wallets.findIndex((w) => `${w.namespace}:${w.kind}` === key);
    if (index >= 0) {
      // An announced wallet replaces the bare injected guess of the same brand
      // (its provider object is the one the extension vouches for).
      wallets[index] = connector;
    } else {
      wallets.push(connector);
      byKey.set(key, connector);
    }
  };
  for (const [rdns, detail] of announced) {
    const kind = KNOWN_EVM_RDNS[rdns] ?? walletCode(rdns);
    const label = detail.info.name || rdns;
    const icon = detail.info.icon || undefined;
    const known = Object.entries(KNOWN_EVM_RDNS).find(([, code]) => code === kind);
    // Phantom's announced provider is EVM-only; don't let its name clobber the
    // legacy Solana connector (different namespace key, same brand).
    const connector = evm(kind, known?.[0] === "app.phantom" ? "Phantom" : label, detail.provider, icon);
    merge(connector);
  }
  for (const wallet of standard) {
    const connector = standardConnector(wallet);
    if (connector && !byKey.has(`${connector.namespace}:${connector.kind}`)) {
      wallets.push(connector);
      byKey.set(`${connector.namespace}:${connector.kind}`, connector);
    }
  }
  return wallets;
}
