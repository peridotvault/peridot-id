// External-wallet sends. Keys never leave the extension: the wallet app builds
// the transfer (pid-solana) or the calldata, the injected provider signs and
// broadcasts. A request the user rejects arrives as the provider's own error.
//
// Connection / chain-switch waits are separate from `eth_sendTransaction` /
// `signAndSendTransaction` so an agent-payment caller can run the claim-bound
// live policy check after those waits and immediately before the signing
// request. Boundary: an injected EOA transaction carries no on-chain payment
// deadline, and once the extension has been asked to sign/broadcast a later
// policy change cannot recall the transaction. The pre-signer check (including
// the remaining deadline margin) is the last enforceable point.
import {
  buildExternalSwap,
  buildExternalTransfer,
  simulateTransaction,
  type ExternalSwapCall,
} from "@peridotvault/pid-solana";
import { EVM_NATIVE_TOKEN } from "../../../shared/data/swap.ts";

interface InjectedSolana {
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey?: { toString(): string } }>;
  signAndSendTransaction(
    transaction: object,
    options?: { skipPreflight?: boolean },
  ): Promise<{ signature: string | Uint8Array }>;
}

interface InjectedEvm {
  isMetaMask?: boolean;
  isPhantom?: boolean;
  isBraveWallet?: boolean;
  providers?: InjectedEvm[];
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

const page = () =>
  window as unknown as {
    phantom?: { solana?: InjectedSolana; ethereum?: InjectedEvm };
    solana?: InjectedSolana;
    ethereum?: InjectedEvm;
  };

/** Phantom answers on its own namespace, other Solana wallets on `window.solana`. */
function solanaProvider(): InjectedSolana | null {
  return page().phantom?.solana ?? page().solana ?? null;
}

/**
 * The provider that really is MetaMask. Brave Wallet and Phantom's proxy both
 * set `isMetaMask` for dapp compatibility, so the flag alone opens the wrong
 * wallet (same rule as the SDK's login connector).
 */
function evmProvider(): InjectedEvm | null {
  const ethereum = page().ethereum;
  const list = ethereum?.providers?.length ? ethereum.providers : [ethereum];
  return list.find((p): p is InjectedEvm => p?.isMetaMask === true && p.isPhantom !== true && p.isBraveWallet !== true) ?? null;
}

/** The injected provider for a linked wallet brand (MetaMask fallback for legacy rows). */
function evmProviderFor(providerCode?: string | null): InjectedEvm | null {
  if (providerCode === "phantom") return page().phantom?.ethereum ?? null;
  return evmProvider();
}

export function couldSignWith(namespace: "solana" | "evm"): boolean {
  return namespace === "solana" ? solanaProvider() !== null : evmProvider() !== null;
}

function message(e: unknown, fallback: string): string {
  if (e instanceof Error) return e.message;
  const text = (e as { message?: unknown } | null | undefined)?.message;
  return typeof text === "string" && text.trim() ? text : fallback;
}

function base58(signature: string | Uint8Array): string {
  if (typeof signature === "string") return signature;
  // Phantom returns raw bytes on some versions; print them as text for the user.
  return Array.from(signature, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface PhantomTransferInput {
  rpcUrl: string | string[];
  from: string;
  to: string;
  /** Base units. */
  amount: string;
  /** SPL mint; omitted = native SOL. */
  mint?: string;
  /** Agent-payment provider deposit address (verified target resolution; no account creation). */
  depositAddress?: string;
}

/**
 * Build (and, for agent funding, verify-resolve the SPL deposit target) the
 * Phantom transfer WITHOUT prompting the extension. RPC-only preflight.
 */
export async function preparePhantomTransfer(
  input: PhantomTransferInput,
): Promise<{ transaction: object; from: string }> {
  const { transaction } = await buildExternalTransfer({
    rpcUrl: input.rpcUrl,
    from: input.from,
    to: input.to,
    amount: BigInt(input.amount),
    mint: input.mint,
    ...(input.depositAddress ? { depositAddress: input.depositAddress } : {}),
  });
  return { transaction, from: input.from };
}

/**
 * Prompt Phantom to connect and verify it is on the linked account. Kept
 * separate from signing so a live policy check can run AFTER this wait and
 * BEFORE the transaction-signing request (H3/M3). Nothing is signed here.
 */
export async function connectPhantomWallet(from: string): Promise<void> {
  const provider = solanaProvider();
  if (!provider) throw new Error("Phantom isn't installed in this browser.");
  const connected = await provider
    .connect()
    .then((res) => res?.publicKey?.toString() ?? null)
    .catch((e: unknown) => {
      throw new Error(message(e, "Phantom refused the connection."));
    });
  if (!connected || connected !== from) {
    throw new Error(
      connected
        ? `Phantom is on ${connected.slice(0, 4)}… — switch it to the linked account.`
        : "Phantom returned no account — reconnect the linked account.",
    );
  }
}

/** Request the transaction signature + broadcast from Phantom (no connect prompt). */
export async function sendPhantomTransaction(transaction: object): Promise<string> {
  const provider = solanaProvider();
  if (!provider) throw new Error("Phantom isn't installed in this browser.");
  const { signature } = await provider
    .signAndSendTransaction(transaction)
    .catch((e: unknown) => {
      throw new Error(message(e, "Phantom refused the transfer."));
    });
  return base58(signature);
}

/** Prompt Phantom (verifying the same linked account) and broadcast a prepared transfer. */
export async function sendPreparedWithPhantom(input: {
  transaction: object;
  from: string;
}): Promise<string> {
  await connectPhantomWallet(input.from);
  return sendPhantomTransaction(input.transaction);
}

/** Phantom: same account as the linked wallet, then sign + send the transfer. */
export async function sendWithPhantom(input: PhantomTransferInput): Promise<string> {
  return sendPreparedWithPhantom(await preparePhantomTransfer(input));
}

/** Phantom: sign + send a server-quoted swap transaction from the linked account. */
export async function swapWithPhantom(input: {
  rpcUrl: string | string[];
  from: string;
  calls: ExternalSwapCall[];
  lookupTables?: string[];
}): Promise<string> {
  const provider = solanaProvider();
  if (!provider) throw new Error("Phantom isn't installed in this browser.");
  const connected = await provider
    .connect()
    .then((res) => res?.publicKey?.toString() ?? null)
    .catch((e: unknown) => {
      throw new Error(message(e, "Phantom refused the connection."));
    });
  if (connected && connected !== input.from) {
    throw new Error(`Phantom is on ${connected.slice(0, 4)}… — switch it to the linked account.`);
  }
  const { transaction } = await buildExternalSwap({
    rpcUrl: input.rpcUrl,
    feePayer: input.from,
    calls: input.calls,
    lookupTables: input.lookupTables,
  });
  const simulation = await simulateTransaction(transaction, input.rpcUrl);
  if (!simulation.ok) {
    throw new Error(simulation.error ?? "The swap transaction would fail on-chain — nothing was signed or sent.");
  }
  const { signature } = await provider
    .signAndSendTransaction(transaction)
    .catch((e: unknown) => {
      throw new Error(message(e, "Phantom refused the swap."));
    });
  return base58(signature);
}

/** Poll an external-wallet signature until confirmed/finalized (best effort). */
export async function waitForSignature(rpcUrl: string | string[], signature: string, timeoutMs = 20_000): Promise<boolean> {
  const urls = Array.isArray(rpcUrl) ? rpcUrl : [rpcUrl];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSignatureStatuses", params: [[signature]] }),
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) continue;
        const json = (await res.json()) as { result?: { value?: ({ err?: unknown; confirmationStatus?: string } | null)[] } };
        const status = json.result?.value?.[0];
        if (!status) continue;
        if (status.err) return false;
        if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized") return true;
      } catch {
        /* try the next endpoint */
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

export function erc20ApproveData(spender: string, amount: string): string {
  const clean = spender.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(clean)) throw new Error("Invalid spender address");
  const padded = clean.padStart(64, "0");
  const value = BigInt(amount).toString(16).padStart(64, "0");
  return `0x095ea7b3${padded}${value}`;
}

async function readEvmAllowance(rpcUrl: string, token: string, owner: string, spender: string): Promise<bigint> {
  const ownerWord = owner.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const spenderWord = spender.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_call",
      params: [{ to: token, data: `0xdd62ed3e${ownerWord}${spenderWord}` }, "latest"],
    }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const json = (await res.json()) as { result?: unknown };
  if (typeof json.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(json.result)) throw new Error("Invalid allowance response");
  return BigInt(json.result);
}

const EVM_SIMULATION_TIMEOUT_MS = 5000;

export interface EvmSimulationInput {
  rpcUrl: string | string[];
  from: string;
  to: string;
  /** Base units (decimal string): native value, or the ERC-20 transfer amount when `contract` is set. */
  amount?: string;
  /** ERC-20 contract — builds `transfer(to, amount)` calldata. */
  contract?: string;
  /** Raw calldata (overrides `contract`). */
  data?: string;
  timeoutMs?: number;
}

type EvmSimulationKind = "native" | "erc20_transfer" | "raw";

interface EvmRpcTransaction {
  from: string;
  to: string;
  value: string;
  data?: string;
  kind: EvmSimulationKind;
}

function evmHexAmount(amount: string | undefined): string {
  const value = BigInt(amount || "0");
  if (value < BigInt(0)) throw new Error("negative amount");
  return `0x${value.toString(16)}`;
}

function evmSimulationTransaction(input: EvmSimulationInput): EvmRpcTransaction {
  if (input.data !== undefined) {
    return { from: input.from, to: input.to, value: evmHexAmount(input.amount), data: input.data, kind: "raw" };
  }
  if (input.contract) {
    if (!input.amount) throw new Error("missing amount");
    return {
      from: input.from,
      to: input.contract,
      value: "0x0",
      data: erc20TransferData(input.to, input.amount),
      kind: "erc20_transfer",
    };
  }
  return { from: input.from, to: input.to, value: evmHexAmount(input.amount), kind: "native" };
}

function evmRpcErrorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (!error || typeof error !== "object") return "";
  const e = error as { message?: unknown; data?: unknown };
  const parts: string[] = [];
  if (typeof e.message === "string") parts.push(e.message);
  if (typeof e.data === "string") parts.push(e.data);
  else if (e.data && typeof e.data === "object") {
    const nested = (e.data as { message?: unknown }).message;
    if (typeof nested === "string") parts.push(nested);
  }
  return parts.join(" ").trim();
}

/** Map a JSON-RPC simulation error to readable copy; `definitive` stops endpoint failover. */
function evmSimulationReason(error: unknown): { message: string; definitive: boolean } {
  const text = evmRpcErrorText(error);
  if (/insufficient funds|insufficient balance/i.test(text)) {
    return {
      message: "This wallet doesn't have enough funds for the transfer and network fee. Nothing was signed or sent.",
      definitive: true,
    };
  }
  if (/execution reverted|revert/i.test(text)) {
    return { message: "The transfer would fail on-chain (it reverted). Nothing was signed or sent.", definitive: true };
  }
  return { message: "The network RPC couldn't simulate the transfer. Nothing was signed or sent.", definitive: false };
}

async function evmSimulateCall(
  method: "eth_call" | "eth_estimateGas",
  tx: EvmRpcTransaction,
  urls: string[],
  timeoutMs: number,
): Promise<void> {
  const { kind, ...rpcTx } = tx;
  const params = method === "eth_call" ? [rpcTx, "latest"] : [rpcTx];
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  let lastError = "Couldn't reach the network RPC to simulate the transfer. Nothing was signed or sent.";
  for (const url of urls) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      lastError = timedOut
        ? "The network RPC didn't respond in time — the transfer wasn't simulated. Nothing was signed or sent."
        : "Couldn't reach the network RPC to simulate the transfer. Nothing was signed or sent.";
      continue;
    }
    if (!res.ok) {
      lastError = `The network RPC returned an error (HTTP ${res.status}) — the transfer wasn't simulated. Nothing was signed or sent.`;
      continue;
    }
    let json: { result?: unknown; error?: unknown };
    try {
      json = (await res.json()) as { result?: unknown; error?: unknown };
    } catch {
      lastError = "The network RPC returned an invalid simulation response. Nothing was signed or sent.";
      continue;
    }
    if (json.error !== undefined && json.error !== null) {
      const reason = evmSimulationReason(json.error);
      if (reason.definitive) throw new Error(reason.message);
      lastError = reason.message;
      continue;
    }
    if (typeof json.result !== "string" || !/^0x[0-9a-fA-F]*$/.test(json.result)) {
      lastError = "The network RPC returned an invalid simulation response. Nothing was signed or sent.";
      continue;
    }
    if (method === "eth_estimateGas") {
      if (!/^0x[0-9a-fA-F]+$/.test(json.result) || BigInt(json.result) <= BigInt(0)) {
        lastError = "The network RPC returned an invalid gas estimate — the transfer wasn't simulated. Nothing was signed or sent.";
        continue;
      }
    }
    // ERC-20 `transfer` returns ABI bool: all-zero 32-byte word = false.
    if (method === "eth_call" && kind === "erc20_transfer" && /^0x0{64}$/i.test(json.result)) {
      throw new Error("The token contract rejected the transfer — nothing was signed or sent.");
    }
    return;
  }
  throw new Error(lastError);
}

/**
 * Read-only funding simulation for an external EVM wallet (PRD §5.7): runs
 * `eth_call` + `eth_estimateGas` against the chain RPC before any signer
 * prompt. Reverts, insufficient funds, timeouts and RPC errors throw readable
 * messages — never treated as success.
 */
export async function simulateEvmTransaction(input: EvmSimulationInput): Promise<void> {
  const urls = (Array.isArray(input.rpcUrl) ? input.rpcUrl : [input.rpcUrl]).filter(
    (url) => typeof url === "string" && url.length > 0,
  );
  if (urls.length === 0) {
    throw new Error("No network RPC is configured for this chain — the transfer wasn't simulated. Nothing was signed or sent.");
  }
  let tx: EvmRpcTransaction;
  try {
    tx = evmSimulationTransaction(input);
  } catch {
    throw new Error("The transfer details are invalid — it couldn't be simulated. Nothing was signed or sent.");
  }
  const timeoutMs = input.timeoutMs ?? EVM_SIMULATION_TIMEOUT_MS;
  await evmSimulateCall("eth_call", tx, urls, timeoutMs);
  await evmSimulateCall("eth_estimateGas", tx, urls, timeoutMs);
}

export async function waitForEvmTransaction(rpcUrl: string, hash: string, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] }),
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const json = (await res.json()) as { result?: { status?: unknown } | null };
        if (json.result) return json.result.status === "0x1";
      }
    } catch {
      /* transient RPC error — poll again */
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

/** MetaMask / Phantom EVM: approve ERC-20 when required, then send the quoted swap. */
export async function swapWithEvmWallet(input: {
  chainReference: string;
  rpcUrl: string;
  providerCode?: string | null;
  from: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  routerAddress: string;
  data: string;
  transactionValue: string;
}): Promise<string> {
  const provider = evmProviderFor(input.providerCode);
  if (!provider) {
    throw new Error(input.providerCode === "phantom" ? "Phantom EVM isn't available in this browser." : "MetaMask isn't installed in this browser.");
  }
  const accounts = await provider.request({ method: "eth_requestAccounts" }).catch((e: unknown) => {
    throw new Error(message(e, "Wallet refused the connection."));
  });
  const active = Array.isArray(accounts) ? String(accounts[0] ?? accounts?.[0] ?? "") : "";
  if (active && active.toLowerCase() !== input.from.toLowerCase()) {
    throw new Error(`Wallet is on ${active.slice(0, 6)}… — switch it to the linked account.`);
  }
  await provider
    .request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex(input.chainReference) }] })
    .catch((e: unknown) => {
      throw new Error(message(e, "Switch the wallet to this token's chain, then try again."));
    });
  if (input.tokenIn.toLowerCase() !== EVM_NATIVE_TOKEN) {
    let allowance: bigint | null = null;
    try {
      allowance = await readEvmAllowance(input.rpcUrl, input.tokenIn, input.from, input.routerAddress);
    } catch {
      allowance = null;
    }
    if (allowance === null || allowance < BigInt(input.amountIn)) {
      const approveHash = await provider
        .request({
          method: "eth_sendTransaction",
          params: [{
            from: input.from,
            to: input.tokenIn,
            value: "0x0",
            data: erc20ApproveData(input.routerAddress, input.amountIn),
          }],
        })
        .catch((e: unknown) => {
          throw new Error(message(e, "Wallet refused the token approval."));
        });
      if (typeof approveHash !== "string") throw new Error("Wallet returned no approval transaction hash.");
      const approved = await waitForEvmTransaction(input.rpcUrl, approveHash, 90_000);
      if (!approved) throw new Error("Token approval is still pending — confirm it in your wallet and try the swap again.");
    }
  }
  let value = "0x0";
  try {
    value = `0x${BigInt(input.transactionValue || "0").toString(16)}`;
  } catch {
    throw new Error("Invalid transaction value");
  }
  // Read-only router preflight after any approval has landed (PRD §7.2): throws
  // readable errors on revert/insufficient funds/RPC failure so the wallet
  // prompt never opens. The wallet's own confirmation stays final authority.
  await simulateEvmTransaction({
    rpcUrl: input.rpcUrl,
    from: input.from,
    to: input.routerAddress,
    amount: input.transactionValue || "0",
    data: input.data,
  });
  const hash = await provider
    .request({
      method: "eth_sendTransaction",
      params: [{ from: input.from, to: input.routerAddress, value, data: input.data }],
    })
    .catch((e: unknown) => {
      throw new Error(message(e, "Wallet refused the swap."));
    });
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error("Wallet returned no transaction hash.");
  return hash;
}

const chainHex = (reference: string) => `0x${Number(reference).toString(16)}`;

/** ERC-20 `transfer(address,uint256)` calldata. */
export function erc20TransferData(to: string, amount: string): string {
  const address = to.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const value = BigInt(amount).toString(16).padStart(64, "0");
  return `0xa9059cbb${address}${value}`;
}

/**
 * Prompt MetaMask/EVM extension to connect, switch to the coin's chain and
 * verify the active account/chain. Kept separate from `eth_sendTransaction` so
 * a live policy check runs AFTER these waits and BEFORE the signing request
 * (H3/M3). Nothing is signed here.
 */
export async function connectMetaMaskWallet(input: {
  /** Chain reference as the registry knows it ("1", "8453", …). */
  reference: string;
  from: string;
  /** Linked wallet brand ("phantom" uses Phantom's EVM provider). */
  providerCode?: string | null;
}): Promise<void> {
  const provider = evmProviderFor(input.providerCode);
  if (!provider) {
    throw new Error(input.providerCode === "phantom" ? "Phantom EVM isn't available in this browser." : "MetaMask isn't installed in this browser.");
  }
  const accounts = await provider.request({ method: "eth_requestAccounts" }).catch((e: unknown) => {
    throw new Error(message(e, "Wallet refused the connection."));
  });
  const active = Array.isArray(accounts) ? String(accounts[0] ?? "") : "";
  if (!active || active.toLowerCase() !== input.from.toLowerCase()) {
    throw new Error(
      active
        ? `Wallet is on ${active.slice(0, 6)}… — switch it to the linked account.`
        : "Wallet returned no account — reconnect the linked account.",
    );
  }
  await provider
    .request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex(input.reference) }] })
    .catch(() => {
      throw new Error("Switch MetaMask to this token's chain, then try again.");
    });
  const switched = await provider.request({ method: "eth_chainId" }).catch(() => null);
  if (typeof switched === "string" && Number(switched) !== Number(input.reference)) {
    throw new Error(`Wallet is on chain ${Number(switched)} — switch it to the linked account's chain.`);
  }
}

/** Request the transaction signature + broadcast from MetaMask/EVM extension (no connect prompt). */
export async function sendMetaMaskTransaction(input: {
  from: string;
  to: string;
  /** Base units. */
  amount: string;
  /** ERC-20 contract; omitted = the chain's native coin. */
  contract?: string;
  providerCode?: string | null;
}): Promise<string> {
  const provider = evmProviderFor(input.providerCode);
  if (!provider) {
    throw new Error(input.providerCode === "phantom" ? "Phantom EVM isn't available in this browser." : "MetaMask isn't installed in this browser.");
  }
  const hash = await provider
    .request({
      method: "eth_sendTransaction",
      params: [
        {
          from: input.from,
          to: input.contract ?? input.to,
          value: input.contract ? "0x0" : `0x${BigInt(input.amount).toString(16)}`,
          ...(input.contract ? { data: erc20TransferData(input.to, input.amount) } : {}),
        },
      ],
    })
    .catch((e: unknown) => {
      throw new Error(message(e, "MetaMask refused the transfer."));
    });
  if (typeof hash !== "string") throw new Error("MetaMask returned no transaction hash.");
  return hash;
}

/** MetaMask: switch to the coin's chain, then hand the transfer to the wallet. */
export async function sendWithMetaMask(input: {
  /** Chain reference as the registry knows it ("1", "8453", …). */
  reference: string;
  from: string;
  to: string;
  /** Base units. */
  amount: string;
  /** ERC-20 contract; omitted = the chain's native coin. */
  contract?: string;
  /** Linked wallet brand ("phantom" uses Phantom's EVM provider). */
  providerCode?: string | null;
}): Promise<string> {
  await connectMetaMaskWallet({
    reference: input.reference,
    from: input.from,
    providerCode: input.providerCode,
  });
  return sendMetaMaskTransaction({
    from: input.from,
    to: input.to,
    amount: input.amount,
    contract: input.contract,
    providerCode: input.providerCode,
  });
}
