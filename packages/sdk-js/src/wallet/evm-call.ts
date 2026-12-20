// EVM call helpers shared by the SDK and first-party wallet (pure, no RPC).
import { buildErc20Transfer, toHex } from "@peridotvault/pid-core/dist/evm";

/** Canonical ERC-20 `transfer(to, amount)` calldata as 0x hex. */
export function buildErc20TransferData(to: string, amount: string | bigint): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error("ERC-20 recipient must be a 0x address");
  if (!/^\d+$/.test(String(amount))) throw new Error("ERC-20 amount must be an integer string");
  return "0x" + toHex(buildErc20Transfer(to, BigInt(amount)));
}
