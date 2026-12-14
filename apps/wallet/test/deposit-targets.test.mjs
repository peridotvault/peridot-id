// Deposit rows (Receive): smart-account chains + linked wallets, one row per
// chain. The registry row wins so a chain registered in the dashboard after
// provisioning shows its real name/symbol; the built-in table stays as the
// offline fallback.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDepositTargets } from "../src/feat/chain/utils/depositTargets.ts";

const account = (over) => ({
  id: "ca-1",
  chainNamespace: "eip155",
  chainReference: "11155111",
  address: "0xabc",
  accountType: "smart_account",
  status: "inactivated",
  activationBalance: null,
  activationRequired: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  ...over,
});

const chain = (over) => ({
  id: "ch-1",
  namespace: "eip155",
  reference: "11155111",
  name: "sepolia",
  nativeSymbol: "ETH",
  decimals: 18,
  rpcUrls: [],
  explorerUrl: null,
  logoUrl: null,
  isTestnet: true,
  isActive: true,
  createdAt: "",
  updatedAt: "",
  ...over,
});

describe("buildDepositTargets", () => {
  it("labels an EVM row from the registry (chain added after provisioning)", () => {
    const [t] = buildDepositTargets([account({})], [chain({})]);
    assert.equal(t.label, "sepolia");
    assert.equal(t.sublabel, "ETH");
    assert.equal(t.key, "eip155-11155111");
    assert.equal(t.qrValue, "0xabc");
    assert.equal(t.provider.key, "peridot");
    assert.equal(t.provider.label, "PeridotID");
  });

  it("falls back to the built-in table for a known chain without registry rows", () => {
    const [t] = buildDepositTargets([account({ chainReference: "97" })], []);
    assert.equal(t.label, "BNB Testnet");
    assert.equal(t.sublabel, "tBNB");
  });

  it("falls back to a generic label for an unregistered unknown chain", () => {
    const [t] = buildDepositTargets([account({ chainReference: "31337" })]);
    assert.equal(t.label, "EVM 31337");
    assert.equal(t.sublabel, "native");
  });

  it("keeps Solana rows and skips linked addresses", () => {
    const targets = buildDepositTargets(
      [
        account({ chainNamespace: "solana", chainReference: "devnet", address: "So1" }),
        account({ accountType: "linked_address", chainNamespace: "solana" }),
      ],
      [chain({ namespace: "solana", reference: "devnet", name: "solana-devnet", nativeSymbol: "SOL" })],
    );
    assert.equal(targets.length, 1);
    assert.equal(targets[0].label, "Solana");
    assert.equal(targets[0].qrValue, "solana:So1");
  });

  it("shows the chain name, never the registry slug or the chain id", () => {
    const [t] = buildDepositTargets(
      [account({ chainReference: "10143" })],
      [chain({ reference: "10143", name: "monad-testnet", nativeSymbol: "MON" })],
    );
    assert.equal(t.label, "Monad Testnet");
    const [mainnet] = buildDepositTargets(
      [account({ chainReference: "143" })],
      [chain({ reference: "143", name: "monad", nativeSymbol: "MON" })],
    );
    assert.equal(mainnet.label, "Monad");
  });

  it("adds linked external wallets — the one address that works on mainnet", () => {
    const targets = buildDepositTargets(
      [],
      [],
      [
        { id: "w1", namespace: "solana", address: "Ph4nt0m", providerCode: "phantom", linkedAt: "", lastLoginAt: null },
        { id: "w2", namespace: "evm", address: "0xabc", providerCode: "metamask", linkedAt: "", lastLoginAt: null },
        { id: "w3", namespace: "evm", address: "0xabc", providerCode: null, linkedAt: "", lastLoginAt: null },
      ],
    );
    assert.deepEqual(
      targets.map((t) => [t.label, t.sublabel, t.qrValue, t.provider.label]),
      [
        ["Solana", "SOL or SPL tokens", "solana:Ph4nt0m", "Phantom"],
        // No registry rows cached: the EVM address stays reachable as one row.
        ["MetaMask", "EVM chains", "0xabc", "MetaMask"],
      ],
      "one row per address, brand-named, same address deduped",
    );
  });

  it("gives every row a chain icon and a provider icon", () => {
    const [chainTarget] = buildDepositTargets(
      [account({ chainReference: "97" })],
      [chain({ reference: "97", logoUrl: "https://api.example/chain.png" })],
    );
    assert.match(chainTarget.provider.image, /\/v1\/providers\/passkey\/icon\.svg$/);
    assert.equal(chainTarget.chainIcon, "https://api.example/chain.png");
    const [solTarget] = buildDepositTargets([
      account({ chainNamespace: "solana", chainReference: "devnet", address: "So1" }),
    ]);
    assert.match(solTarget.chainIcon, /\/v1\/tokens\/logo\?key=public%2Ftokens%2FSOL\.png$/);
    const wallets = buildDepositTargets([], [], [
      { id: "w1", namespace: "evm", address: "0xabc", providerCode: "metamask", linkedAt: "", lastLoginAt: null },
    ]);
    assert.match(wallets[0].provider.image, /\/v1\/providers\/metamask\/icon\.svg$/);
  });

  it("splits a linked EVM wallet into one row per chain, never merged", () => {
    const targets = buildDepositTargets(
      [],
      [
        chain({ reference: "1", name: "Ethereum", nativeSymbol: "ETH", logoUrl: "https://api.example/eth.png" }),
        chain({ reference: "137", name: "Polygon", nativeSymbol: "POL", logoUrl: "https://api.example/pol.png" }),
        chain({ reference: "56", name: "BNB Chain", nativeSymbol: "BNB", logoUrl: "https://api.example/bnb.png" }),
        chain({ reference: "56", name: "BNB Chain", nativeSymbol: "BNB", logoUrl: "https://api.example/bnb.png" }),
        chain({ reference: "devnet", namespace: "solana", name: "solana-devnet", nativeSymbol: "SOL", logoUrl: "https://api.example/sol.png" }),
      ],
      [{ id: "w1", namespace: "evm", address: "0xabc", providerCode: "metamask", linkedAt: "", lastLoginAt: null }],
    );
    assert.deepEqual(
      targets.map((t) => [t.label, t.sublabel, t.chainIcon, t.provider.key]),
      [
        ["Ethereum", "ETH", "https://api.example/eth.png", "evm:0xabc"],
        ["Polygon", "POL", "https://api.example/pol.png", "evm:0xabc"],
        ["BNB Chain", "BNB", "https://api.example/bnb.png", "evm:0xabc"],
      ],
      "one row per EVM chain under the wallet's own provider tab",
    );
  });
});
