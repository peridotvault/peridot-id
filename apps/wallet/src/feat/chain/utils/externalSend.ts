// External-wallet sends. Keys never leave the extension: the wallet app builds
// the transfer (pid-solana) or the calldata, the injected provider signs and
// broadcasts. A request the user rejects arrives as the provider's own error.
import { buildExternalSwap, buildExternalTransfer, type ExternalSwapCall } from "@peridotvault/pid-solana";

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
    phantom?: { solana?: InjectedSolana };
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

/** Phantom: same account as the linked wallet, then sign + send the transfer. */
export async function sendWithPhantom(input: {
  rpcUrl: string | string[];
  from: string;
  to: string;
  /** Base units. */
  amount: string;
  /** SPL mint; omitted = native SOL. */
  mint?: string;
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
  const { transaction } = await buildExternalTransfer({
    rpcUrl: input.rpcUrl,
    from: input.from,
    to: input.to,
    amount: BigInt(input.amount),
    mint: input.mint,
  });
  const { signature } = await provider
    .signAndSendTransaction(transaction)
    .catch((e: unknown) => {
      throw new Error(message(e, "Phantom refused the transfer."));
    });
  return base58(signature);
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

const chainHex = (reference: string) => `0x${Number(reference).toString(16)}`;

/** ERC-20 `transfer(address,uint256)` calldata. */
export function erc20TransferData(to: string, amount: string): string {
  const address = to.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const value = BigInt(amount).toString(16).padStart(64, "0");
  return `0xa9059cbb${address}${value}`;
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
}): Promise<string> {
  const provider = evmProvider();
  if (!provider) throw new Error("MetaMask isn't installed in this browser.");
  await provider
    .request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex(input.reference) }] })
    .catch(() => {
      throw new Error("Switch MetaMask to this token's chain, then try again.");
    });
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
