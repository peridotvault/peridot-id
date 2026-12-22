import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";
import { keccak256, fromAscii, toHex, EvmAdapter, buildErc20Transfer } from "@peridotvault/pid-evm";
import { EvmActivationService, deployGasEstimateFor, DEPLOY_GAS_ESTIMATE_DEFAULT, ACTIVATION_IN_PROGRESS } from "../../../../../src/modules/money/services/account/evm-activation.service";
import { mockSecurity, mockIdempotency, mockBreaker, inMemoryRelayerPrisma, COSE_HEX } from "../../../../fixtures/factories";
import { RelayerIdempotencyService } from "../../../../../src/modules/money/services/relayer/relayer-idempotency.service";
import { coseToRawXy } from "../../../../../src/shared/cose";
import { AgentPaymentGateError } from "../../../../../src/shared/agent-payment-dispatch";

function makeGate() {
  return {
    precheck: jest.fn(async () => ({
      intent: { id: "pay-intent-1" },
      plan: {},
      deadlineMs: Date.now() + 60_000,
    })),
    claim: jest.fn(async (input: { expectedVersion: number }) => ({
      intent: { id: "pay-intent-1", version: input.expectedVersion + 1 },
      attempt: {},
      claimId: "claim-1",
      plan: {},
      deadlineMs: Date.now() + 60_000,
    })),
    recheck: jest.fn(async () => ({ intent: {}, plan: {}, deadlineMs: Date.now() + 60_000 })),
    admitOperation: jest.fn(async () => ({ intent: {}, attempt: {}, replay: false })),
    findBoundOperation: jest.fn(async () => null),
    markBroadcast: jest.fn(async () => ({ intent: {}, attempt: null })),
    chainExpiryBound: (deadlineMs: number) => Math.floor(deadlineMs / 1000) - 30,
  };
}

const IDENTITY_ID = "pid_01HASH";
const FACTORY = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const IMPL = "0x0000000000000000000000000000000000000001";

// eth_* responses by method; tweaked per test.
let code = "0x";
let balance = "0x0";
let gasPrice = "0x3b9aca00"; // 1 gwei
let blockTimestamp = "0x3b9aca00";
// eth_call overrides by calldata; default = exact authority match.
let viewOverrides: Record<string, string> = {};

const sel = (sig: string) => `0x${toHex(keccak256(fromAscii(sig)).subarray(0, 4))}`;
const word = (hex: string) => `0x${hex.replace(/^0x/, "").toLowerCase().padStart(64, "0")}`;
const CRED = coseToRawXy(Buffer.from(COSE_HEX, "hex"));

function defaultView(data: string): string {
  if (data === sel("initialized()")) return word("1");
  if (data === sel("factory()")) return word(FACTORY);
  if (data === sel("authorityX()")) return word(toHex(new Uint8Array(CRED.x)));
  if (data === sel("authorityY()")) return word(toHex(new Uint8Array(CRED.y)));
  return word("0");
}

function mockFetch() {
  (global as unknown as { fetch: unknown }).fetch = jest.fn(async (_url: unknown, opts: unknown) => {
    const { method, params } = JSON.parse((opts as { body: string }).body) as {
      method: string;
      params?: Array<{ data?: string }>;
    };
    const result =
      method === "eth_getCode"
        ? code
        : method === "eth_getBalance"
          ? balance
          : method === "eth_getBlockByNumber"
            ? { timestamp: blockTimestamp }
            : method === "eth_call"
              ? (viewOverrides[params?.[0]?.data ?? ""] ?? defaultView(params?.[0]?.data ?? ""))
              : gasPrice;
    return { ok: true, json: async () => ({ result }) };
  });
}

function chainRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "evm-chain-1",
    pid: IDENTITY_ID,
    chainId: "chain-97",
    chain: { namespace: "eip155", reference: "97", isTestnet: true },
    address: "0x883c7FcF54967D2Fc3F769E44Cd78f74560909D6",
    accountType: "smart_account",
    status: "ready",
    createdAt: new Date(),
    updatedAt: new Date()
    ,
    ...overrides,
  };
}

function setup(relayerSecret?: string, fees?: unknown) {
  // ANT-193: no EVM_* env — factory/impl/RPC come from the chains mock (DB
  // rows in prod), the relayer key from relayerSecretFor (evm_relayer_keys).
  const values: Record<string, string> = {
    WEBAUTHN_RP_ID: "localhost",
  };
  const config = {
    get: jest.fn((key: string, def?: unknown) => values[key] ?? def),
    getOrThrow: jest.fn((key: string) => {
      if (!(key in values)) throw new Error(`missing ${key}`);
      return values[key];
    }),
  };
  const security = mockSecurity();
  const prisma = {
    chainAccount: {
      findFirst: jest.fn(async () => chainRow()),
      findMany: jest.fn(async () => [] as unknown[]),
      update: jest.fn(async (args: unknown) => args),
    },
    authority: {
      findFirst: jest.fn(async () => ({ publicKey: Buffer.from(COSE_HEX, "hex") })),
    },
    agentPaymentIntent: { findFirst: jest.fn(async () => null) },
    transaction: { create: jest.fn(async () => ({})) },
  };
  const chains = {
    activeChains: jest.fn(async () => [
      {
        id: "chain-97",
        namespace: "eip155",
        reference: "97",
        name: "bsc-testnet",
        nativeSymbol: "tBNB",
        decimals: 18,
        rpcUrls: ["http://localhost:8545"],
        explorerUrl: null,
        logoUrl: null,
        isTestnet: true,
        contracts: [
          { type: "factory", address: FACTORY, versionLabel: "v1" },
          { type: "account_implementation", address: IMPL, versionLabel: "v1" },
        ],
      },
    ]),
    deployableEvmChains: jest.fn(async () => []),
    deploymentFor: jest.fn(async (ref: string) =>
      ref === "97" ? { factory: FACTORY, implementation: IMPL } : null,
    ),
    chainByReference: jest.fn(async (ref: string) =>
      ref === "97"
        ? {
            id: "chain-97",
            namespace: "eip155",
            reference: "97",
            name: "bsc-testnet",
            nativeSymbol: "tBNB",
            decimals: 18,
            rpcUrls: ["http://localhost:8545"],
            explorerUrl: null,
            logoUrl: null,
            isTestnet: true,
            contracts: [],
          }
        : undefined,
    ),
    rpcUrlForReference: jest.fn(async () => "http://localhost:8545"),
    rpcUrlFor: jest.fn(() => "http://localhost:8545"),
    relayerSecretFor: jest.fn(async () => relayerSecret ?? null),
    invalidate: jest.fn(),
  };
  const gate = makeGate();
  const service = new EvmActivationService(prisma as never, config as never, security as never, chains as never, mockIdempotency() as never, mockBreaker() as never, gate as never, fees as never);
  return { service, prisma, config, security, gate };
}

beforeEach(() => {
  code = "0x";
  balance = "0x0";
  gasPrice = "0x3b9aca00";
  blockTimestamp = "0x3b9aca00";
  viewOverrides = {};
  mockFetch();
});

describe("EvmActivationService", () => {
  it("viewOf reports active when code is deployed", async () => {
    code = "0x6080604052";
    const { service } = setup();
    const view = await service.viewOf({ pid: IDENTITY_ID }, "97");
    expect(view.status).toBe("active");
    expect(view.deployed).toBe(true);
  });

  it("viewOf does not promote on authority mismatch (squat)", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16); // funded → would be ready
    viewOverrides[sel("authorityX()")] = word("deadbeef");
    const { service } = setup();
    const view = await service.viewOf({ pid: IDENTITY_ID }, "97");
    expect(view.deployed).toBe(true);
    expect(view.status).not.toBe("active");
  });

  it("poll promotes on exact match and demotes mismatched active rows", async () => {
    code = "0x6080604052";
    const { service, prisma } = setup();
    (prisma.chainAccount.findMany as jest.Mock).mockResolvedValueOnce([chainRow({ status: "ready" })]);
    await service.poll();
    expect(prisma.chainAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "active" } }),
    );
    (prisma.chainAccount.update as jest.Mock).mockClear();
    viewOverrides[sel("authorityY()")] = word("deadbeef");
    (prisma.chainAccount.findMany as jest.Mock).mockResolvedValueOnce([chainRow({ status: "active" })]);
    await service.poll();
    expect(prisma.chainAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "ready" } }),
    );
  });

  it("viewOf reports inactivated on empty account", async () => {
    const { service } = setup();
    const view = await service.viewOf({ pid: IDENTITY_ID }, "97");
    expect(view.status).toBe("inactivated");
    expect(view.balanceWei).toBe("0");
    expect(BigInt(view.requiredWei)).toBeGreaterThan(0n);
  });

  it("viewOf rejects unknown chains", async () => {
    const { service } = setup();
    await expect(service.viewOf({ pid: IDENTITY_ID }, "1")).rejects.toThrow("Unsupported EVM chain");
  });

  it("activate refuses when no relayer key is configured", async () => {
    balance = "0x" + (10n ** 18n).toString(16); // funded
    const { service } = setup(); // no relayer secret
    await expect(service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    })).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it("activate refuses a non-ready account", async () => {
    const { service } = setup("0x" + "11".repeat(32));
    await expect(service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    })).rejects.toThrow(ConflictException);
  });

  it("activate deploys via the relayer and marks active", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma } = setup("0x" + "11".repeat(32));
    let deployed = false;
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = jest.fn(async () => {
      deployed = true; // after deploy the node reports code → final viewOf is active
      return { hash: "0xdeploy", from: "0xrelayer", costWei: "100000000000000" };
    });
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (_url: unknown, opts: unknown) => {
      const { method, params } = JSON.parse((opts as { body: string }).body) as {
        method: string;
        params?: Array<{ data?: string }>;
      };
      const result =
        method === "eth_getCode"
          ? deployed
            ? "0x6080604052"
            : "0x"
          : method === "eth_getBalance"
            ? balance
            : method === "eth_getBlockByNumber"
              ? { timestamp: blockTimestamp }
              : method === "eth_call"
                ? defaultView(params?.[0]?.data ?? "")
                : gasPrice;
      return { ok: true, json: async () => ({ result }) };
    });
    const view = await service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    });
    expect(view.status).toBe("active");
    expect(prisma.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ chain: "eip155", asset: "tBNB" }) }),
    );
  });

  it("activate emits canonical H2/H1 rows on deploy (chain 97 buckets to unknown)", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, security } = setup("0x" + "11".repeat(32));
    let deployed = false;
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = jest.fn(async () => {
      deployed = true;
      return { hash: "0xdeploy", from: "0xrelayer", costWei: "100000000000000" };
    });
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (_url: unknown, opts: unknown) => {
      const { method, params } = JSON.parse((opts as { body: string }).body) as {
        method: string;
        params?: Array<{ data?: string }>;
      };
      const result =
        method === "eth_getCode"
          ? deployed
            ? "0x6080604052"
            : "0x"
          : method === "eth_getBalance"
            ? balance
            : method === "eth_getBlockByNumber"
              ? { timestamp: blockTimestamp }
              : method === "eth_call"
                ? defaultView(params?.[0]?.data ?? "")
                : gasPrice;
      return { ok: true, json: async () => ({ result }) };
    });
    await service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    });
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "relay.resolve_landed",
      expect.objectContaining({ chain: "unknown", entryPoint: "activate", signature: "0xdeploy" }),
    );
    // attested 350000×1e9 = 350000000000000 vs actual cost 100000000000000 → over-attested.
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "relayer.pnl",
      expect.objectContaining({
        chain: "unknown",
        entryPoint: "activate",
        signature: "0xdeploy",
        absorbed: "0",
        attested: "350000000000000",
        actual: "100000000000000",
      }),
    );
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "reconcile.over_attested",
      expect.objectContaining({
        chain: "unknown",
        entryPoint: "activate",
        signature: "0xdeploy",
        attested: "350000000000000",
        actual: "100000000000000",
        expected: "100000000000000",
        absorbed: "0",
      }),
    );
  });

  it("activate rejects drift beyond 120% of the quoted network fee", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, security } = setup("0x" + "11".repeat(32));
    await expect(service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    })).rejects.toThrow(ConflictException);
    // H1.v + H1.ii: drift pair with the exact contract keys.
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "quote.drift_rejected",
      expect.objectContaining({
        chain: "unknown",
        entryPoint: "activate",
        quoted: "1",
        attested: "350000000000000",
      }),
    );
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "intent.rejected",
      expect.objectContaining({ chain: "unknown", entryPoint: "activate", cause: "drift" }),
    );
  });

  it("activate accepts attestation at exactly 120% of the quote", async () => {
    // attested 350000×1e9 = 350000000000000 vs quoted 291666666666667:
    // 350000000000000×100 == 3.5e16 < 291666666666667×120 == 35000000000000040.
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma } = setup("0x" + "11".repeat(32));
    let deployed = false;
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = jest.fn(async () => {
      deployed = true;
      return { hash: "0xdeploy", from: "0xrelayer", costWei: "100000000000000", l1FeeWei: "0" };
    });
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (_url: unknown, opts: unknown) => {
      const { method, params } = JSON.parse((opts as { body: string }).body) as {
        method: string;
        params?: Array<{ data?: string }>;
      };
      const result =
        method === "eth_getCode"
          ? deployed
            ? "0x6080604052"
            : "0x"
          : method === "eth_getBalance"
            ? balance
            : method === "eth_getBlockByNumber"
              ? { timestamp: blockTimestamp }
              : method === "eth_call"
                ? defaultView(params?.[0]?.data ?? "")
                : method === "eth_getTransactionByHash"
                  ? { input: "0x1234" }
                  : gasPrice;
      return { ok: true, json: async () => ({ result }) };
    });
    const view = await service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "291666666666667",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    });
    expect(view.status).toBe("active");
    expect(prisma.transaction.create).toHaveBeenCalled();
  });

  it("activate rejects attestation one unit above the 120% boundary", async () => {
    // 350000000000000×100 == 3.5e16 > 291666666666666×120 == 34999999999999920.
    balance = "0x" + (10n ** 18n).toString(16);
    const { service } = setup("0x" + "11".repeat(32));
    await expect(service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "291666666666666",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    })).rejects.toThrow(ConflictException);
  });

  it("activate rejects an over-TTL deadline", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service } = setup("0x" + "11".repeat(32));
    await expect(service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000901,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    })).rejects.toThrow(BadRequestException);
  });

  it("viewOf quotes V4 policy 2 pure percentage with suggested maxTotalFee (B5)", async () => {
    const { service } = setup();
    const view = await service.viewOf({ pid: IDENTITY_ID }, "97");
    expect(view.feePolicyVersion).toBe(2);
    // 350k gas × 1 gwei = 350_000_000_000_000 network; pure 50% = 175e12.
    expect(view.networkFeeWei).toBe("350000000000000");
    expect(view.totalFeeWei).toBe("525000000000000");
    expect(view.maxTotalFeeWei).toBe(view.totalFeeWei);
    expect(view.requiredWei).toBe(view.totalFeeWei);
  });

  it("activate with policy 2 deploys via V4 and enforces maxTotalFee (B6)", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma } = setup("0x" + "11".repeat(32));
    let deployed = false;
    let calldata = "";
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = jest.fn(async (_ref: string, _sec: string, data: string) => {
      deployed = true;
      calldata = data;
      return { hash: "0xdeployV4", from: "0xrelayer", costWei: "100000000000000", l1FeeWei: "0" };
    });
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (_url: unknown, opts: unknown) => {
      const { method, params } = JSON.parse((opts as { body: string }).body) as {
        method: string;
        params?: Array<{ data?: string }>;
      };
      const result =
        method === "eth_getCode"
          ? deployed
            ? "0x6080604052"
            : "0x"
          : method === "eth_getBalance"
            ? balance
            : method === "eth_getBlockByNumber"
              ? { timestamp: blockTimestamp }
              : method === "eth_call"
                ? defaultView(params?.[0]?.data ?? "")
                : gasPrice;
      return { ok: true, json: async () => ({ result }) };
    });
    const view = await service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    });
    expect(view.status).toBe("active");
    // deployAndInitV4 selector (fee-capped activation), not V3.
    expect(calldata.slice(0, 10).toLowerCase()).not.toBe("0x00000000");
    expect(prisma.transaction.create).toHaveBeenCalled();
  });

  it("activate with policy 1 is rejected (V3 sunset, ANT-895/B2)", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service } = setup("0x" + "11".repeat(32));
    const sendDeploy = jest.fn();
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = sendDeploy;
    await expect(service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 1,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    })).rejects.toThrow(/sunset/i);
    expect(sendDeploy).not.toHaveBeenCalled();
  });

  it("activate with policy 2 requires maxTotalFeeWei", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service } = setup("0x" + "11".repeat(32));
    await expect(service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    })).rejects.toThrow(/maxTotalFee/i);
  });

  it("activate with policy 2 rejects total above maxTotalFee (FeeExceedsMax)", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service } = setup("0x" + "11".repeat(32));
    await expect(service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      maxTotalFeeWei: "1",
      deadline: 1000000300,
      assertion: {
        id: "cred-1",
        r: "0x" + "11".repeat(32),
        s: "0x" + "22".repeat(32),
        authenticatorData: "00".repeat(37),
        clientDataJSON: Buffer.from("{}").toString("base64url"),
      },
    })).rejects.toThrow(/maxTotalFee/i);
  });
});

describe("EvmActivationService — DB fee legs ignored (ANT-743 pure percentage)", () => {
  const DB_MIN = 10n ** 18n; // above any percentage leg at 1 gwei — proves the DB leg is ignored
  const dbFees = {
    activePolicy: jest.fn<Promise<{ version: number; bps: number }>, []>(),
    minFeeForVersion: jest.fn<Promise<{ minFee: bigint; bps: number }>, []>(),
    checkSubmitVersion: jest.fn<Promise<unknown>, []>(),
    recordSubsidy: jest.fn<Promise<void>, []>(),
  };

  beforeEach(() => {
    dbFees.activePolicy.mockResolvedValue({ version: 2, bps: 5000 });
    dbFees.minFeeForVersion.mockResolvedValue({ minFee: DB_MIN, bps: 5000 });
    dbFees.checkSubmitVersion.mockResolvedValue({ ok: true as const });
    dbFees.recordSubsidy.mockResolvedValue(undefined);
  });

  it("viewOf separates network vs service fee (pure 50%, DB leg ignored)", async () => {
    const { service } = setup(undefined, dbFees);
    const view = await service.viewOf({ pid: IDENTITY_ID }, "97");
    // network = 350000 × 1 gwei = 3.5e14; service = pure 50% = 1.75e14 (DB 1e18 leg ignored).
    expect(view.feePolicyVersion).toBe(2);
    expect(view.networkFeeWei).toBe("350000000000000");
    expect(view.serviceFeeWei).toBe("175000000000000");
    expect(view.chainMinBaseUnits).toBe("0");
    expect(view.platformFee).toBe("175000000000000");
    expect(view.networkFee).toBe("350000000000000");
    expect(view.totalFee).toBe("525000000000000");
    expect(view.totalFeeWei).toBe("525000000000000");
    expect(view.requiredWei).toBe("525000000000000");
    expect(view.protocolFeeBps).toBe(5000);
  });

  it("activate rejects a superseded version as StaleQuote (410)", async () => {
    // Pure-percentage leg so the account classifies READY and reaches the gate.
    dbFees.minFeeForVersion.mockResolvedValue({ minFee: 2_300_000_000_000n, bps: 5000 });
    dbFees.checkSubmitVersion.mockResolvedValue({
      ok: false as const,
      code: "StaleQuote",
      status: 410 as const,
      message: "Fee policy superseded — re-quote and try again",
    });
    balance = "0x" + (525_000_000_000_000n).toString(16); // frozen total at 1 gwei
    const { service, security } = setup("0x" + "11".repeat(32), dbFees);
    const err = await service
      .activate({ pid: IDENTITY_ID }, "97", {
        quotedNetworkFeeWei: "350000000000000",
        feePolicyVersion: 2,
        maxTotalFeeWei: "525000000000000",
        deadline: 1000000300,
        assertion: {
          id: "cred-1",
          r: "0x" + "11".repeat(32),
          s: "0x" + "22".repeat(32),
          authenticatorData: "00".repeat(37),
          clientDataJSON: Buffer.from("{}").toString("base64url"),
        },
      })
      .catch((e) => e);
    expect(err.getStatus()).toBe(410);
    expect(err.getResponse()).toMatchObject({ code: "StaleQuote" });
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      expect.anything(),
      expect.objectContaining({ entryPoint: "activate", cause: "policy-unknown" }),
    );
  });
});

describe("EVM lazy first-action (WS2 — WS1 §3.1/§5/§7)", () => {
  const assertion = () => ({
    id: "cred-1",
    r: "0x" + "11".repeat(32),
    s: "0x" + "22".repeat(32),
    authenticatorData: "00".repeat(37),
    clientDataJSON: Buffer.from("{}").toString("base64url"),
  });

  const firstActionDto = () => ({
    firstActionId: "first-action-1",
    activation: {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      assertion: assertion(),
    },
    execute: {
      to: "0x000000000000000000000000000000000000beef",
      value: "0",
      data: "0x",
      deadline: 1000000300,
      feePolicyVersion: 2,
      maxTotalFeeWei: "150000000000000",
      quotedNetworkFeeWei: "150000000000000",
      assertion: assertion(),
    },
  });

  // 100k gas × 1 gwei attested execute fee (50% = 5e13 wins over the 2.3e12 floor).
  function mockExecuteLeg(service: { estimateTxGas: unknown; sendExecuteTx: unknown }, hash = "0xexec") {
    (service as unknown as { estimateTxGas: jest.Mock }).estimateTxGas = jest.fn(async () => 100_000n);
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = jest.fn(async () => ({
      hash, from: "0xrelayer", costWei: "100000000000000", l1FeeWei: "0",
    }));
  }

  function mockDeployedFetch(deployed: () => boolean) {
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (_url: unknown, opts: unknown) => {
      const { method, params } = JSON.parse((opts as { body: string }).body) as {
        method: string;
        params?: Array<{ data?: string }>;
      };
      const result =
        method === "eth_getCode"
          ? deployed() ? "0x6080604052" : "0x"
          : method === "eth_getBalance"
            ? balance
            : method === "eth_getBlockByNumber"
              ? { timestamp: blockTimestamp }
              : method === "eth_call"
                ? defaultView(params?.[0]?.data ?? "")
                : gasPrice;
      return { ok: true, json: async () => ({ result }) };
    });
  }

  it("per-chain deploy gas table is uniform 350k interim (WS1 §5)", () => {
    for (const ref of ["97", "10143", "421614", "84532"]) {
      expect(deployGasEstimateFor(ref)).toBe(350_000n);
    }
    expect(deployGasEstimateFor("999999")).toBe(DEPLOY_GAS_ESTIMATE_DEFAULT);
  });

  it("viewOf exposes the activation quote object for counterfactual accounts (WS1 §7.1)", async () => {
    const { service } = setup();
    const view = await service.viewOf({ pid: IDENTITY_ID }, "97");
    expect(view.activation.required).toBe(true);
    expect(view.activation.mode).toBe("evm-sequenced");
    expect(view.activation.includedInTotal).toBe(true);
    expect(view.activation.estimateWei).toBe(view.networkFeeWei);
    expect(view.activation.estimateBasis).toContain("DEPLOY_GAS_ESTIMATE[97]=350000");
  });

  it("viewOf reports no activation once ACTIVE (backward compat, WS1 §7.1)", async () => {
    code = "0x6080604052";
    const { service } = setup();
    const view = await service.viewOf({ pid: IDENTITY_ID }, "97");
    expect(view.status).toBe("active");
    expect(view.activation).toEqual({
      required: false, includedInTotal: false, estimateWei: "0", estimateBasis: "account-active", mode: "none",
    });
  });

  it("activate is an idempotent no-op when already ACTIVE (no second deploy)", async () => {
    code = "0x6080604052";
    const { service } = setup("0x" + "11".repeat(32));
    const sendDeploy = jest.fn();
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = sendDeploy;
    const view = await service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      firstActionId: "first-action-1",
      assertion: assertion(),
    });
    expect(view.status).toBe("active");
    expect(sendDeploy).not.toHaveBeenCalled();
  });

  it("activate on an in-flight account throws ActivationInProgress 409 (WS1 §7.3)", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma } = setup("0x" + "11".repeat(32));
    (prisma.chainAccount.findFirst as jest.Mock).mockResolvedValue(chainRow({ status: "activating" }));
    const err = await service.activate({ pid: IDENTITY_ID }, "97", {
      quotedNetworkFeeWei: "1000000000000000",
      feePolicyVersion: 2,
      maxTotalFeeWei: "525000000000000",
      deadline: 1000000300,
      firstActionId: "first-123",
      assertion: assertion(),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: ACTIVATION_IN_PROGRESS, firstActionId: "first-123", retryable: true,
    });
  });

  it("activateAndExecute sequences deploy then execute under one firstActionId", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma } = setup("0x" + "11".repeat(32));
    let deployed = false;
    const order: string[] = [];
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = jest.fn(async () => {
      order.push("deploy");
      deployed = true;
      return { hash: "0xdeploy", from: "0xrelayer", costWei: "100000000000000", l1FeeWei: "0" };
    });
    mockExecuteLeg(service as never);
    const sendExecute = (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx;
    const wrappedSendExecute = jest.fn(async (...args: unknown[]) => {
      order.push("execute");
      return (sendExecute as jest.Mock)(...args);
    });
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = wrappedSendExecute;
    mockDeployedFetch(() => deployed);
    const res = await service.activateAndExecute({ pid: IDENTITY_ID }, "97", firstActionDto());
    expect(order).toEqual(["deploy", "execute"]);
    expect(res.mode).toBe("evm-sequenced");
    expect(res.firstActionId).toBe("first-action-1");
    expect(res.executeTxHash).toBe("0xexec");
    expect(res.activation.status).toBe("active");
    const types = (prisma.transaction.create as jest.Mock).mock.calls.map(
      (c: Array<{ data: { type: string } }>) => c[0].data.type,
    );
    expect(types).toEqual(expect.arrayContaining(["ACTIVATION", "EXECUTE"]));
  });

  it("activateAndExecute skips deploy when already ACTIVE (execute-only)", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service } = setup("0x" + "11".repeat(32));
    const sendDeploy = jest.fn();
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = sendDeploy;
    mockExecuteLeg(service as never, "0xexec2");
    const res = await service.activateAndExecute({ pid: IDENTITY_ID }, "97", firstActionDto());
    expect(res.executeTxHash).toBe("0xexec2");
    expect(sendDeploy).not.toHaveBeenCalled();
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).toHaveBeenCalledTimes(1);
  });

  it("execute-only on policy 2 routes through executeV4 calldata with maxTotalFee (ANT-800 H2)", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service } = setup("0x" + "11".repeat(32));
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = jest.fn();
    mockExecuteLeg(service as never, "0xexecV4");
    const v4 = jest.spyOn(EvmAdapter.prototype, "buildExecuteDataV4");
    const v3 = jest.spyOn(EvmAdapter.prototype, "buildExecuteDataV3");
    try {
      const res = await service.activateAndExecute({ pid: IDENTITY_ID }, "97", firstActionDto());
      expect(res.executeTxHash).toBe("0xexecV4");
      expect(v4).toHaveBeenCalledTimes(2); // gas-estimate draft + submit calldata
      expect(v4).toHaveBeenCalledWith(expect.objectContaining({ feePolicyVersion: 2, maxTotalFee: 150000000000000n }));
      expect(v3).not.toHaveBeenCalled();
    } finally {
      v4.mockRestore();
      v3.mockRestore();
    }
  });

  it("execute leg with policy 1 is rejected (V3 sunset, ANT-895/B2)", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service } = setup("0x" + "11".repeat(32));
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = jest.fn();
    mockExecuteLeg(service as never, "0xexecV4");
    const dto = firstActionDto();
    const err = await service.activateAndExecute({ pid: IDENTITY_ID }, "97", {
      ...dto,
      execute: { ...dto.execute, feePolicyVersion: 1 },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(String((err as Error).message)).toMatch(/sunset/i);
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).not.toHaveBeenCalled();
  });

  it("duplicate firstActionId returns the same execute hash without rebroadcast (AC-16)", async () => {
    balance = "0x" + (10n ** 18n).toString(16);
    const { service } = setup("0x" + "11".repeat(32));
    let deployed = false;
    (service as unknown as { sendDeployTx: jest.Mock }).sendDeployTx = jest.fn(async () => {
      deployed = true;
      return { hash: "0xdeploy", from: "0xrelayer", costWei: "100000000000000", l1FeeWei: "0" };
    });
    mockExecuteLeg(service as never);
    mockDeployedFetch(() => deployed);
    // Second execute-leg claim for the same slot resolves duplicate with the prior hash.
    const idem = (service as unknown as { idempotency: { claimSlot: jest.Mock } }).idempotency;
    let execClaims = 0;
    idem.claimSlot.mockImplementation(async (_p: string, _n: string, _c: string, _h: string, entry: string) => {
      if (entry === "execute") {
        execClaims += 1;
        if (execClaims > 1) return { decision: "duplicate", signature: "0xexec" };
      }
      return { decision: "proceed", signature: null };
    });
    const first = await service.activateAndExecute({ pid: IDENTITY_ID }, "97", firstActionDto());
    expect(first.executeTxHash).toBe("0xexec");
    const second = await service.activateAndExecute({ pid: IDENTITY_ID }, "97", firstActionDto());
    expect(second.executeTxHash).toBe("0xexec");
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).toHaveBeenCalledTimes(1);
  });

  it("L1 pre-flight quote is dormant on testnet (relayer absorbs, WS1 §5.3)", async () => {
    const { service } = setup();
    await expect(
      (service as unknown as { l1DataFeeQuoteWei: (c: string, i: string) => Promise<bigint> }).l1DataFeeQuoteWei("84532", "0x1234"),
    ).resolves.toBe(0n);
  });
});

describe("EVM post-activation execute + agent-payment plan binding", () => {
  const SMART = chainRow().address;
  const RECIPIENT = `0x${"b".repeat(40)}`;
  const DEPOSIT = `0x${"d".repeat(40)}`;
  const TOKEN = `0x${"7".repeat(40)}`;
  const CHAIN = "eip155:97";
  const DIGEST = "a".repeat(64);
  const INTENT_ID = "pay-intent-1";

  const assertion = () => ({
    id: "cred-1",
    r: "0x" + "11".repeat(32),
    s: "0x" + "22".repeat(32),
    authenticatorData: "00".repeat(37),
    clientDataJSON: Buffer.from("{}").toString("base64url"),
  });

  function plan(overrides: Record<string, unknown> = {}) {
    return {
      intentId: INTENT_ID,
      digest: DIGEST,
      provider: "mock",
      providerVersion: "1.0.0",
      sourceChain: CHAIN,
      sourceAsset: `${CHAIN}/erc20:${TOKEN}`,
      sourceAmount: "1000000",
      destinationChain: CHAIN,
      destinationAsset: `${CHAIN}/slip44:60`,
      destinationAmount: "900000",
      destinationMinAmount: "900000",
      feeAsset: `${CHAIN}/erc20:${TOKEN}`,
      feeAmount: "100000",
      maxFeeAmount: "100000",
      depositAddress: DEPOSIT,
      refundAddress: SMART,
      recipient: RECIPIENT,
      privacyMode: "basic",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      ...overrides,
    };
  }

  function intent(overrides: Record<string, unknown> = {}) {
    const now = Date.now();
    return {
      id: INTENT_ID,
      pid: IDENTITY_ID,
      status: "submitting",
      version: 4,
      dispatchClaimId: "claim-1",
      approvalDigest: DIGEST,
      fundingPlan: plan(),
      sourceAccountId: "ca-1",
      sourceAddress: SMART,
      sourceChain: CHAIN,
      sourceAsset: `${CHAIN}/erc20:${TOKEN}`,
      expiresAt: new Date(now + 60_000),
      executionExpiresAt: new Date(now + 60_000),
      ...overrides,
    };
  }

  function erc20Call(overrides: { to?: string; value?: string; data?: string } = {}) {
    const data =
      "0x" +
      toHex(buildErc20Transfer(DEPOSIT, 1_000_000n));
    return { to: TOKEN, value: "0", data, ...overrides };
  }

  function binding(intentRow: Record<string, unknown> | null, version = 4) {
    return { agentPaymentIntentId: INTENT_ID, agentPaymentVersion: version, agentPaymentClaimId: "claim-1" };
  }

  function mockExecuteLeg(service: { estimateTxGas: unknown; sendExecuteTx: unknown }, hash = "0xexec") {
    (service as unknown as { estimateTxGas: jest.Mock }).estimateTxGas = jest.fn(async () => 100_000n);
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = jest.fn(async () => ({
      hash, from: "0xrelayer", costWei: "100000000000000", l1FeeWei: "0",
    }));
  }

  function executeDto(call: { to: string; value: string; data: string }, overrides: Record<string, unknown> = {}) {
    return {
      ...call,
      deadline: 1_000_000_300,
      feePolicyVersion: 2,
      maxTotalFeeWei: "150000000000000",
      quotedNetworkFeeWei: "100000000000000",
      assertion: assertion(),
      ...overrides,
    };
  }

  it("quotes the execute fee with nonce, chain echo and maxTotalFee", async () => {
    code = "0x6080604052";
    const { service } = setup("0x" + "11".repeat(32));
    const q = await service.quoteExecute({ pid: IDENTITY_ID }, "97", erc20Call());
    expect(q.chain).toEqual({ namespace: "eip155", reference: "97" });
    expect(q.chainId).toBe("97");
    expect(q.smartAccountAddress).toBe(SMART);
    expect(q.feePolicyVersion).toBe(2);
    expect(q.networkFee).toBe((250_000n * 1_000_000_000n).toString());
    expect(q.totalFee).toBe((375_000n * 1_000_000_000n).toString());
    expect(q.maxTotalFee).toBe(q.totalFee);
    expect(q.nonce).toBe("0");
  });

  it("refuses to quote or execute before the EVM smart account is active", async () => {
    code = "0x";
    const { service } = setup("0x" + "11".repeat(32));
    const err = await service.quoteExecute({ pid: IDENTITY_ID }, "97", erc20Call()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      code: "capability_error",
      reason: "account_not_active",
    });
  });

  it("fails with an explicit capability error when no EVM relayer is configured", async () => {
    code = "0x6080604052";
    const { service } = setup();
    const qErr = await service.quoteExecute({ pid: IDENTITY_ID }, "97", erc20Call()).catch((e: unknown) => e);
    expect(qErr).toBeInstanceOf(ServiceUnavailableException);
    expect((qErr as ServiceUnavailableException).getResponse()).toMatchObject({
      code: "capability_error",
      reason: "relayer_unavailable",
    });
    const eErr = await service.execute({ pid: IDENTITY_ID }, "97", executeDto(erc20Call())).catch((e: unknown) => e);
    expect(eErr).toBeInstanceOf(ServiceUnavailableException);
  });

  it("executes the exact approved ERC-20 transfer plan through the relayer", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xbound-exec");
    const call = erc20Call();
    const res = await service.execute({ pid: IDENTITY_ID }, "97", executeDto(call, binding(intent())));
    expect(res.txHash).toBe("0xbound-exec");
    expect(res.status).toBe("confirmed");
    // H2.3: the submit consumes the pre-created claim and never creates a second one.
    expect(gate.claim).not.toHaveBeenCalled();
    expect(gate.recheck).toHaveBeenCalledWith(
      expect.objectContaining({ pid: IDENTITY_ID, intentId: INTENT_ID, claimId: "claim-1" }),
    );
    expect(gate.markBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({
        intentId: INTENT_ID,
        claimId: "claim-1",
        expectedVersion: 4,
        chainTxHash: "0xbound-exec",
      }),
    );
    const types = (prisma.transaction.create as jest.Mock).mock.calls.map(
      (c: Array<{ data: { type: string } }>) => c[0].data.type,
    );
    expect(types).toContain("EXECUTE");
  });

  it("binds a native EVM transfer plan (depositAddress + sourceAmount + empty calldata)", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma } = setup("0x" + "11".repeat(32));
    const nativePlan = plan({ sourceAsset: `${CHAIN}/slip44:60`, sourceAmount: "12345" });
    const row = intent({ fundingPlan: nativePlan });
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(row);
    mockExecuteLeg(service as never, "0xnative-exec");
    const call = { to: DEPOSIT, value: "12345", data: "0x" };
    const res = await service.execute({ pid: IDENTITY_ID }, "97", executeDto(call, binding(row)));
    expect(res.txHash).toBe("0xnative-exec");
    // Wrong recipient/deposit address is rejected before any relayer call.
    const wrong = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto({ ...call, to: RECIPIENT }, binding(row)))
      .catch((e: unknown) => e);
    expect(wrong).toBeInstanceOf(UnprocessableEntityException);
  });

  it("rejects operations that do not exactly match the approved plan", async () => {
    code = "0x6080604052";
    const { service, prisma } = setup("0x" + "11".repeat(32));
    const row = intent();
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(row);
    const call = erc20Call();
    const sendExecute = jest.fn();
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = sendExecute;
    const bad = [
      erc20Call({ to: RECIPIENT }), // wrong target contract
      erc20Call({ value: "1" }), // wrong value
      erc20Call({ data: "0xa9059cbb" + "00".repeat(64) }), // wrong deposit/amount calldata
    ];
    for (const c of bad) {
      const err = await service
        .execute({ pid: IDENTITY_ID }, "97", executeDto(c, binding(row)))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
    }
    expect(sendExecute).not.toHaveBeenCalled();

    // Wrong chain plan.
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(
      intent({ fundingPlan: plan({ sourceChain: "eip155:56", sourceAsset: `eip155:56/erc20:${TOKEN}` }) }),
    );
    const chainErr = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto(call, binding(row)))
      .catch((e: unknown) => e);
    expect(chainErr).toBeInstanceOf(UnprocessableEntityException);
  });

  it("rejects stale version, non-approved, expired, unbound and foreign-source intents", async () => {
    code = "0x6080604052";
    const { service, prisma } = setup("0x" + "11".repeat(32));
    const call = erc20Call();
    const cases: Array<[Record<string, unknown>, number]> = [
      [intent(), 3], // stale version
      [intent({ status: "pending_approval" }), 4],
      [intent({ expiresAt: new Date(Date.now() - 1000) }), 4],
      [intent({ executionExpiresAt: new Date(Date.now() - 1000) }), 4],
      [intent({ approvalDigest: "c".repeat(64) }), 4], // digest mismatch
      [intent({ fundingPlan: null }), 4],
      [intent({ sourceAddress: RECIPIENT }), 4], // not this smart account
    ];
    for (const [row, version] of cases) {
      (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(row);
      const err = await service
        .execute({ pid: IDENTITY_ID }, "97", executeDto(call, binding(row, version)))
        .catch((e: unknown) => e);
      expect([ConflictException, UnprocessableEntityException]).toContain((err as Error).constructor);
    }
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(null);
    const notFound = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto(call, binding(null)))
      .catch((e: unknown) => e);
    expect(notFound).toBeInstanceOf(NotFoundException);
  });

  it("enforces the user-approved maxTotalFee and expiry bounds on submit", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never);
    const call = erc20Call();
    // 100k gas × 1 gwei = 1e14 network; 50% service = 1.5e14 total > max 1.
    const capErr = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto(call, { ...binding(intent()), maxTotalFeeWei: "1" }))
      .catch((e: unknown) => e);
    expect(capErr).toBeInstanceOf(ConflictException);
    expect(String((capErr as Error).message)).toMatch(/maxTotalFee/i);
    // Deadline beyond the chain TTL is rejected.
    const ttlErr = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto(call, { ...binding(intent()), deadline: 1_000_000_700 }))
      .catch((e: unknown) => e);
    expect(ttlErr).toBeInstanceOf(BadRequestException);
  });

  it("replays an identical deadline through the idempotency slot without a second broadcast", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xonce");
    const idem = (service as unknown as { idempotency: { claimSlot: jest.Mock } }).idempotency;
    let claims = 0;
    idem.claimSlot.mockImplementation(async () => {
      claims += 1;
      return claims > 1
        ? { decision: "duplicate", signature: "0xonce" }
        : { decision: "proceed", signature: null };
    });
    const call = erc20Call();
    const dto = executeDto(call, binding(intent()));
    const first = await service.execute({ pid: IDENTITY_ID }, "97", dto);
    const second = await service.execute({ pid: IDENTITY_ID }, "97", dto);
    expect(first.txHash).toBe("0xonce");
    expect(second.txHash).toBe("0xonce");
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).toHaveBeenCalledTimes(1);
  });

  it("invokes the shared pre-dispatch gate on quote/submit and refuses before broadcast when it rejects", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xbound");
    const call = erc20Call();
    await service.quoteExecute({ pid: IDENTITY_ID }, "97", { ...call, ...binding(intent()) });
    expect(gate.precheck).toHaveBeenCalledWith(
      expect.objectContaining({ pid: IDENTITY_ID, intentId: INTENT_ID, version: 4, claimId: "claim-1", chain: CHAIN }),
    );
    gate.precheck.mockRejectedValueOnce(new AgentPaymentGateError("capability_error", "grant_unavailable", "Payment grant is no longer active or sufficient"));
    const refusedQuote = await service
      .quoteExecute({ pid: IDENTITY_ID }, "97", { ...call, ...binding(intent()) })
      .catch((e: unknown) => e);
    expect(refusedQuote).toBeInstanceOf(UnprocessableEntityException);

    // Direct API call without a pre-signature claim is refused explicitly.
    const noClaim = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto(call, { agentPaymentIntentId: INTENT_ID, agentPaymentVersion: 4 }))
      .catch((e: unknown) => e);
    expect(noClaim).toBeInstanceOf(ConflictException);
    expect((noClaim as ConflictException).getResponse()).toMatchObject({ reason: "dispatch_required" });
    // An unclaimed approved intent requires /dispatch first (never claims here).
    const unclaimed = intent({ dispatchClaimId: null, status: "approved" });
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(unclaimed);
    const unclaimedErr = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto(call, binding(unclaimed)))
      .catch((e: unknown) => e);
    expect(unclaimedErr).toBeInstanceOf(ConflictException);
    expect((unclaimedErr as ConflictException).getResponse()).toMatchObject({ reason: "dispatch_required" });
    expect(gate.claim).not.toHaveBeenCalled();
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).not.toHaveBeenCalled();

    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    gate.recheck.mockRejectedValueOnce(new AgentPaymentGateError("capability_error", "grant_unavailable", "Payment grant is no longer active or sufficient"));
    const revoked = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto(call, binding(intent())))
      .catch((e: unknown) => e);
    expect(revoked).toBeInstanceOf(UnprocessableEntityException);
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).not.toHaveBeenCalled();
    expect(gate.claim).not.toHaveBeenCalled();
  });

  it("clamps EVM chain authorizations to the reviewed payment deadline", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma } = setup("0x" + "11".repeat(32));
    mockExecuteLeg(service as never, "0xclamped");
    const call = erc20Call();
    // Align the mocked chain clock with wall time for the payment deadline.
    const nowSec = Math.floor(Date.now() / 1000);
    blockTimestamp = "0x" + nowSec.toString(16);
    // Deadline 10s away leaves no safety margin.
    const nearPlan = plan({ expiresAt: new Date((nowSec + 10) * 1000).toISOString() });
    const near = intent({ fundingPlan: nearPlan, expiresAt: new Date((nowSec + 10) * 1000), executionExpiresAt: new Date((nowSec + 10) * 1000) });
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(near);
    const nearErr = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto(call, { ...binding(near), deadline: nowSec + 300 }))
      .catch((e: unknown) => e);
    expect(nearErr).toBeInstanceOf(ConflictException);
    expect((nearErr as ConflictException).getResponse()).toMatchObject({ reason: "fresh_review_required" });
    // Deadline beyond the payment deadline - margin is rejected.
    const boundPlan = plan({ expiresAt: new Date((nowSec + 200) * 1000).toISOString() });
    const bound = intent({ fundingPlan: boundPlan, expiresAt: new Date((nowSec + 200) * 1000), executionExpiresAt: new Date((nowSec + 200) * 1000) });
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(bound);
    const tooLong = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto(call, { ...binding(bound), deadline: nowSec + 300 }))
      .catch((e: unknown) => e);
    expect(tooLong).toBeInstanceOf(ConflictException);
    expect((tooLong as ConflictException).getResponse()).toMatchObject({ reason: "deadline_exceeds_payment" });
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).not.toHaveBeenCalled();
  });
});

describe("EVM agent-payment hardening round 3 (N2 operation binding)", () => {
  const SMART = chainRow().address;
  const RECIPIENT = `0x${"b".repeat(40)}`;
  const DEPOSIT = `0x${"d".repeat(40)}`;
  const TOKEN = `0x${"7".repeat(40)}`;
  const CHAIN = "eip155:97";
  const DIGEST = "a".repeat(64);
  const INTENT_ID = "pay-intent-1";
  const assertion = () => ({
    id: "cred-1",
    r: "0x" + "11".repeat(32),
    s: "0x" + "22".repeat(32),
    authenticatorData: "00".repeat(37),
    clientDataJSON: Buffer.from("{}").toString("base64url"),
  });
  function plan(overrides: Record<string, unknown> = {}) {
    return {
      intentId: INTENT_ID,
      digest: DIGEST,
      provider: "mock",
      providerVersion: "1.0.0",
      sourceChain: CHAIN,
      sourceAsset: `${CHAIN}/erc20:${TOKEN}`,
      sourceAmount: "1000000",
      destinationChain: CHAIN,
      destinationAsset: `${CHAIN}/slip44:60`,
      destinationAmount: "900000",
      destinationMinAmount: "900000",
      feeAsset: `${CHAIN}/erc20:${TOKEN}`,
      feeAmount: "100000",
      maxFeeAmount: "100000",
      depositAddress: DEPOSIT,
      refundAddress: SMART,
      recipient: RECIPIENT,
      privacyMode: "basic",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      ...overrides,
    };
  }
  function intent(overrides: Record<string, unknown> = {}) {
    const now = Date.now();
    return {
      id: INTENT_ID,
      pid: IDENTITY_ID,
      status: "submitting",
      version: 4,
      dispatchClaimId: "claim-1",
      approvalDigest: DIGEST,
      fundingPlan: plan(),
      sourceAccountId: "ca-1",
      sourceAddress: SMART,
      sourceChain: CHAIN,
      sourceAsset: `${CHAIN}/erc20:${TOKEN}`,
      expiresAt: new Date(now + 60_000),
      executionExpiresAt: new Date(now + 60_000),
      ...overrides,
    };
  }
  function erc20Call() {
    return { to: TOKEN, value: "0", data: "0x" + toHex(buildErc20Transfer(DEPOSIT, 1_000_000n)) };
  }
  function binding() {
    return { agentPaymentIntentId: INTENT_ID, agentPaymentVersion: 4, agentPaymentClaimId: "claim-1" };
  }
  function mockExecuteLeg(service: { estimateTxGas: unknown; sendExecuteTx: unknown }, hash = "0xexec") {
    (service as unknown as { estimateTxGas: jest.Mock }).estimateTxGas = jest.fn(async () => 100_000n);
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = jest.fn(async () => ({
      hash, from: "0xrelayer", costWei: "100000000000000", l1FeeWei: "0",
    }));
  }
  function executeDto(overrides: Record<string, unknown> = {}) {
    return {
      ...erc20Call(),
      deadline: 1_000_000_300,
      feePolicyVersion: 2,
      maxTotalFeeWei: "150000000000000",
      quotedNetworkFeeWei: "100000000000000",
      assertion: assertion(),
      ...binding(),
      ...overrides,
    };
  }

  it("binds the signed operation before broadcast and keys the relayer slot on the claim", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xbound");
    await service.execute({ pid: IDENTITY_ID }, "97", executeDto());
    expect(gate.admitOperation).toHaveBeenCalledTimes(1);
    const args = (gate.admitOperation as jest.Mock).mock.calls[0][0];
    expect(args).toMatchObject({
      pid: IDENTITY_ID,
      intentId: INTENT_ID,
      claimId: "claim-1",
      expectedVersion: 4,
    });
    expect(args.operationHash).toMatch(/^[0-9a-f]{64}$/);
    expect(args.operation).toMatchObject({ kind: "evm_execute", chain: CHAIN, deadline: 1_000_000_300 });
    expect(gate.admitOperation.mock.invocationCallOrder[0]).toBeLessThan(
      (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx.mock.invocationCallOrder[0],
    );
    const idem = (service as unknown as { idempotency: { claimSlot: jest.Mock } }).idempotency;
    expect(idem.claimSlot).toHaveBeenCalledWith(IDENTITY_ID, "agent:claim-1", "97", expect.any(String), "execute");
  });

  it("N2: after a broadcast whose attachment failed, a fresh deadline on the same claim is rejected claim_bound before any broadcast", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xfirst");
    let boundHash: string | null = null;
    (gate.admitOperation as jest.Mock).mockImplementation(async (args: { operationHash: string }) => {
      if (boundHash && boundHash !== args.operationHash) {
        throw new AgentPaymentGateError("conflict", "claim_bound", "Payment dispatch claim is already bound to a different signed operation");
      }
      const replay = boundHash === args.operationHash;
      boundHash = args.operationHash;
      return { intent: {}, attempt: {}, replay };
    });
    // First broadcast lands on chain, but the response/attachment is lost.
    gate.markBroadcast.mockRejectedValueOnce(new Error("db write failed"));
    const first = await service.execute({ pid: IDENTITY_ID }, "97", executeDto());
    expect(first.txHash).toBe("0xfirst");
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).toHaveBeenCalledTimes(1);

    // Same claim/version, fresh valid deadline -> different signed operation -> rejected before broadcast.
    const fresh = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto({ deadline: 1_000_000_400 }))
      .catch((e: unknown) => e);
    expect(fresh).toBeInstanceOf(ConflictException);
    expect((fresh as ConflictException).getResponse()).toMatchObject({ reason: "claim_bound" });
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).toHaveBeenCalledTimes(1);

    // Identical signed operation replay stays idempotent and never double-broadcasts.
    const idem = (service as unknown as { idempotency: { claimSlot: jest.Mock } }).idempotency;
    idem.claimSlot.mockResolvedValue({ decision: "duplicate", signature: "0xfirst" });
    const replay = await service.execute({ pid: IDENTITY_ID }, "97", executeDto());
    expect(replay.txHash).toBe("0xfirst");
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).toHaveBeenCalledTimes(1);
  });

  it("N2: concurrent execute calls with different operations on one claim bind/broadcast exactly one", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xrace");
    let boundHash: string | null = null;
    (gate.admitOperation as jest.Mock).mockImplementation(async (args: { operationHash: string }) => {
      if (boundHash && boundHash !== args.operationHash) {
        throw new AgentPaymentGateError("conflict", "claim_bound", "Payment dispatch claim is already bound to a different signed operation");
      }
      const replay = boundHash === args.operationHash;
      boundHash = args.operationHash;
      return { intent: {}, attempt: {}, replay };
    });
    const results = await Promise.allSettled([
      service.execute({ pid: IDENTITY_ID }, "97", executeDto({ deadline: 1_000_000_310 })),
      service.execute({ pid: IDENTITY_ID }, "97", executeDto({ deadline: 1_000_000_320 })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
    expect((rejected?.reason as ConflictException).getResponse()).toMatchObject({ reason: "claim_bound" });
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).toHaveBeenCalledTimes(1);
  });

  it("N2: quote refuses a claim already bound to a signed operation (claim_bound)", async () => {
    code = "0x6080604052";
    const { service, gate, prisma } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    gate.precheck.mockRejectedValueOnce(
      new AgentPaymentGateError("conflict", "claim_bound", "Payment dispatch claim is already bound to a signed operation"),
    );
    const err = await service
      .quoteExecute({ pid: IDENTITY_ID }, "97", { ...erc20Call(), ...binding() })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ reason: "claim_bound" });
  });

  function installStatefulGate(gate: ReturnType<typeof makeGate>) {
    const state: {
      hash: string | null;
      operation: unknown;
      chainTxHash: string | null;
      signedOperationRef: string | null;
    } = { hash: null, operation: null, chainTxHash: null, signedOperationRef: null };
    Object.assign(gate, {
      findBoundOperation: jest.fn(async () =>
        state.hash
          ? {
              operationHash: state.hash,
              operation: state.operation,
              chainTxHash: state.chainTxHash,
              signedOperationRef: state.signedOperationRef,
            }
          : null,
      ),
      admitOperation: jest.fn(async (args: { operationHash: string; operation: unknown }) => {
        if (state.hash) {
          if (state.hash !== args.operationHash) {
            throw new AgentPaymentGateError(
              "conflict",
              "claim_bound",
              "Payment dispatch claim is already bound to a different signed operation — recover the original operation",
            );
          }
          return {
            intent: {},
            attempt: { boundOperationHash: state.hash, boundOperation: state.operation },
            replay: true,
          };
        }
        state.hash = args.operationHash;
        state.operation = args.operation;
        return { intent: {}, attempt: { boundOperationHash: state.hash, boundOperation: state.operation }, replay: false };
      }),
      markBroadcast: jest.fn(async (args: { chainTxHash: string; signedOperationRef: string }) => {
        state.chainTxHash = args.chainTxHash;
        state.signedOperationRef = args.signedOperationRef;
        return { intent: {}, attempt: null };
      }),
    });
    return state;
  }

  function useRealIdempotency(service: unknown, security: unknown) {
    const prisma = inMemoryRelayerPrisma();
    (service as { idempotency: unknown }).idempotency = new RelayerIdempotencyService(
      prisma as never,
      security as never,
    );
    return prisma;
  }

  it("N6: identical DTO replays the original result across a gas-price change without claim_bound or rebroadcast", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate, security } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xfirst");
    const state = installStatefulGate(gate);
    useRealIdempotency(service, security);
    gate.markBroadcast.mockRejectedValueOnce(new Error("db write failed"));
    const dto = executeDto();
    const first = await service.execute({ pid: IDENTITY_ID }, "97", dto);
    expect(first.txHash).toBe("0xfirst");
    const boundHash = state.hash;
    const firstData = (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx.mock.calls[0][3];
    // Gas price rises 1% — within the drift bound, but changes fresh fee data.
    gasPrice = "0x" + Math.floor(1_000_000_000 * 1.01).toString(16);
    const replay = await service.execute({ pid: IDENTITY_ID }, "97", dto);
    expect(replay.txHash).toBe("0xfirst");
    expect(replay.networkFeeWei).toBe(first.networkFeeWei);
    expect(replay.protocolFeeWei).toBe(first.protocolFeeWei);
    expect(state.hash).toBe(boundHash);
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).toHaveBeenCalledTimes(1);
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx.mock.calls[0][3]).toBe(firstData);
  });

  it("N6: crash after admission before slot/broadcast resumes the original signed operation with persisted parameters", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate, security } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xresumed");
    const state = installStatefulGate(gate);
    const idem = (service as unknown as { idempotency: { claimSlot: jest.Mock } }).idempotency;
    idem.claimSlot.mockRejectedValueOnce(new Error("crash before slot"));
    const dto = executeDto();
    await expect(service.execute({ pid: IDENTITY_ID }, "97", dto)).rejects.toThrow("crash before slot");
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).not.toHaveBeenCalled();
    expect(state.hash).toBeTruthy();
    const boundHash = state.hash;
    const persisted = state.operation as { relay: { execData: string; networkFeeWei: string; protocolFeeWei: string } };
    // Gas price moves within drift before the retry; persisted parameters must win.
    gasPrice = "0x" + Math.floor(1_000_000_000 * 1.02).toString(16);
    useRealIdempotency(service, security);
    const resumed = await service.execute({ pid: IDENTITY_ID }, "97", dto);
    expect(resumed.txHash).toBe("0xresumed");
    expect(state.hash).toBe(boundHash);
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).toHaveBeenCalledTimes(1);
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx.mock.calls[0][3]).toBe(persisted.relay.execData);
    expect(resumed.networkFeeWei).toBe(persisted.relay.networkFeeWei);
    expect(resumed.protocolFeeWei).toBe(persisted.relay.protocolFeeWei);
  });

  it("N6: a genuinely different signed authorization on a bound claim is rejected claim_bound before broadcast", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate, security } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xfirst");
    const state = installStatefulGate(gate);
    useRealIdempotency(service, security);
    gate.markBroadcast.mockRejectedValueOnce(new Error("db write failed"));
    const dto = executeDto();
    await service.execute({ pid: IDENTITY_ID }, "97", dto);
    const boundHash = state.hash;
    const other = await service
      .execute({ pid: IDENTITY_ID }, "97", executeDto({ deadline: 1_000_000_320 }))
      .catch((e: unknown) => e);
    expect(other).toBeInstanceOf(ConflictException);
    expect((other as ConflictException).getResponse()).toMatchObject({ reason: "claim_bound" });
    expect(state.hash).toBe(boundHash);
    expect((service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx).toHaveBeenCalledTimes(1);
  });

  it("N8: concurrent identical executions broadcast exactly once under an exclusive send lease", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate, security } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xrace");
    installStatefulGate(gate);
    useRealIdempotency(service, security);
    let release!: (receipt: unknown) => void;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const send = jest.fn(() => pending);
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = send;
    const dto = executeDto();
    const settle = (p: Promise<{ txHash: string }>) =>
      p.then(
        (v) => ({ ok: true as const, v }),
        (e: unknown) => ({ ok: false as const, e }),
      );
    const p1 = settle(service.execute({ pid: IDENTITY_ID }, "97", dto));
    const p2 = settle(service.execute({ pid: IDENTITY_ID }, "97", dto));
    for (let i = 0; i < 50 && send.mock.calls.length === 0; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(send).toHaveBeenCalledTimes(1);
    release({ hash: "0xrace", from: "0xrelayer", costWei: "100000000000000", l1FeeWei: "0" });
    const outcomes = await Promise.all([p1, p2]);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.find((o) => o.ok)).toMatchObject({ ok: true, v: { txHash: "0xrace" } });
    const rejected = outcomes.find((o) => !o.ok) as { ok: false; e: unknown };
    expect(rejected.e).toBeInstanceOf(ServiceUnavailableException);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("N8-A: live sender beyond TTL is not duplicated; B parks and old owner cannot overwrite", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate, security } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    mockExecuteLeg(service as never, "0xdead");
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    let releaseA!: (receipt: unknown) => void;
    const pending = new Promise((resolve) => {
      releaseA = resolve;
    });
    const sender = jest.fn(() => pending);
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = sender;
    const dto = executeDto();
    const a = service.execute({ pid: IDENTITY_ID }, "97", dto).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    for (let i = 0; i < 100 && relayerPrisma.rows.size === 0; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    const row = [...relayerPrisma.rows.values()][0];
    expect(row).toBeDefined();
    row.sendLeaseToken = "dead-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    const bErr = await service.execute({ pid: IDENTITY_ID }, "97", dto).catch((e: unknown) => e);
    expect(bErr).toBeInstanceOf(ServiceUnavailableException);
    expect(sender).toHaveBeenCalledTimes(1);
    releaseA({ hash: "0xdead", from: "0xrelayer", costWei: "100000000000000", l1FeeWei: "0" });
    const aOut = await a;
    expect(aOut.ok).toBe(false);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(row.signature).toBeNull();
    expect(row.status).toBe("parked-unreconciled");
  });

  it("N8-B: delayed creator does not broadcast after another sender records the signature", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate, security } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    installStatefulGate(gate);
    (service as unknown as { estimateTxGas: jest.Mock }).estimateTxGas = jest.fn(async () => 100_000n);
    const relayerPrisma = useRealIdempotency(service, security);
    let releaseA!: () => void;
    let firstAdmission = true;
    const realIdem = (service as unknown as { idempotency: RelayerIdempotencyService }).idempotency;
    const originalAcquire = realIdem.acquireSendLease.bind(realIdem);
    jest.spyOn(realIdem, "acquireSendLease").mockImplementation(async (...args) => {
      if (firstAdmission) {
        firstAdmission = false;
        await new Promise<void>((resolve) => {
          releaseA = resolve;
        });
      }
      return originalAcquire(...args);
    });
    const sender = jest.fn(async () => ({
      hash: "0xsecond",
      from: "0xrelayer",
      costWei: "100000000000000",
      l1FeeWei: "0",
    }));
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = sender;
    const dto = executeDto();
    const a = service.execute({ pid: IDENTITY_ID }, "97", dto);
    for (let i = 0; i < 100 && relayerPrisma.rows.size === 0; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    const b = await service.execute({ pid: IDENTITY_ID }, "97", dto);
    expect(b.txHash).toBe("0xsecond");
    expect(sender).toHaveBeenCalledTimes(1);
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.signature).toBe("0xsecond");
    releaseA();
    const aOut = await a;
    expect(aOut.txHash).toBe("0xsecond");
    expect(sender).toHaveBeenCalledTimes(1);
    expect(row.signature).toBe("0xsecond");
  });

  it("N8-A: persisted signed identity is recovered by identical raw bytes (no new envelope)", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate, security } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    installStatefulGate(gate);
    (service as unknown as { estimateTxGas: jest.Mock }).estimateTxGas = jest.fn(async () => 100_000n);
    const relayerPrisma = useRealIdempotency(service, security);
    let releaseA!: (receipt: unknown) => void;
    const pending = new Promise((resolve) => {
      releaseA = resolve;
    });
    const sender = jest.fn(async (...args: unknown[]) => {
      const onSigned = args[4] as ((p: { signature: string; raw: string }) => Promise<void>) | undefined;
      await onSigned?.({ signature: "0xprepared", raw: "0xraw" });
      return pending;
    });
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = sender;
    const resend = jest.fn(async () => ({
      hash: "0xprepared",
      from: "0xrelayer",
      costWei: "100000000000000",
      l1FeeWei: "0",
    }));
    (service as unknown as { resendPreparedExecuteTx: jest.Mock }).resendPreparedExecuteTx = resend;
    const dto = executeDto();
    const a = service.execute({ pid: IDENTITY_ID }, "97", dto).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    for (let i = 0; i < 100 && relayerPrisma.rows.size === 0; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    const row = [...relayerPrisma.rows.values()][0];
    for (let i = 0; i < 100 && !row.preparedSignature; i++) await new Promise((r) => setTimeout(r, 0));
    expect(row.preparedSignature).toBe("0xprepared");
    row.sendLeaseToken = "dead-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    const b = await service.execute({ pid: IDENTITY_ID }, "97", dto);
    expect(b.txHash).toBe("0xprepared");
    expect(sender).toHaveBeenCalledTimes(1);
    expect(resend).toHaveBeenCalledTimes(1);
    expect(resend).toHaveBeenCalledWith("97", "0xraw");
    releaseA({ hash: "0xprepared", from: "0xrelayer", costWei: "100000000000000", l1FeeWei: "0" });
    await a;
    expect(sender).toHaveBeenCalledTimes(1);
    expect(row.signature).toBe("0xprepared");
  });

  it("N11: pre-upgrade legacy slot after lease expiry parks without a new signed envelope", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate, security } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    installStatefulGate(gate);
    (service as unknown as { estimateTxGas: jest.Mock }).estimateTxGas = jest.fn(async () => 100_000n);
    const relayerPrisma = useRealIdempotency(service, security);
    const failing = jest.fn(async () => {
      throw new Error("execution reverted");
    });
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = failing;
    const dto = executeDto();
    await expect(service.execute({ pid: IDENTITY_ID }, "97", dto)).rejects.toThrow("execution reverted");
    const row = [...relayerPrisma.rows.values()][0];
    expect(row).toBeDefined();
    expect(row.sendProtocol).toBe(2);
    expect(row.preparedSignature).toBeNull();
    // Migration-shaped pre-upgrade legacy row: sendProtocol NULL, expired lease.
    row.sendProtocol = null;
    row.sendLeaseToken = "old-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    row.status = "claimed";
    row.signature = null;
    row.broadcastStartedAt = null;
    const sender = jest.fn(async () => ({
      hash: "0xnew",
      from: "0xrelayer",
      costWei: "100000000000000",
      l1FeeWei: "0",
    }));
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = sender;
    const err = await service.execute({ pid: IDENTITY_ID }, "97", dto).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(sender).not.toHaveBeenCalled();
    expect(failing).toHaveBeenCalledTimes(1);
    expect(row.status).toBe("parked-unreconciled");
    expect(row.signature).toBeNull();
  });

  it("N11: legacy slot with exact persisted prepared identity still recovers without a new envelope", async () => {
    code = "0x6080604052";
    balance = "0x" + (10n ** 18n).toString(16);
    const { service, prisma, gate, security } = setup("0x" + "11".repeat(32));
    (prisma.agentPaymentIntent.findFirst as jest.Mock).mockResolvedValue(intent());
    installStatefulGate(gate);
    (service as unknown as { estimateTxGas: jest.Mock }).estimateTxGas = jest.fn(async () => 100_000n);
    const relayerPrisma = useRealIdempotency(service, security);
    const sender = jest.fn(async (...args: unknown[]) => {
      const onSigned = args[4] as ((p: { signature: string; raw: string }) => Promise<void>) | undefined;
      await onSigned?.({ signature: "0xlegacy-prepared", raw: "0xlegacy-raw" });
      throw new Error("execution reverted");
    });
    (service as unknown as { sendExecuteTx: jest.Mock }).sendExecuteTx = sender;
    const dto = executeDto();
    await expect(service.execute({ pid: IDENTITY_ID }, "97", dto)).rejects.toThrow("execution reverted");
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.preparedSignature).toBe("0xlegacy-prepared");
    row.sendProtocol = null;
    row.sendLeaseToken = "old-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    row.status = "claimed";
    row.signature = null;
    row.broadcastStartedAt = null;
    const status = jest.fn(async () => "landed" as const);
    (service as unknown as { preparedExecuteStatus: unknown }).preparedExecuteStatus = status;
    const res = await service.execute({ pid: IDENTITY_ID }, "97", dto);
    expect(res.txHash).toBe("0xlegacy-prepared");
    expect(sender).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledWith("97", "0xlegacy-prepared");
  });
});


describe("EvmActivationService H4 poll hardening", () => {
  it("bounds the poll query and excludes steady active rows", async () => {
    const { service, prisma } = setup();
    await service.poll();
    const args = (prisma.chainAccount.findMany as jest.Mock).mock.calls[0][0];
    expect(args.take).toBeGreaterThan(0);
    expect(args.where.status.in).not.toContain("active");
    expect(args.where.chain).toEqual({ namespace: "eip155" });
  });

  it("skips the DB write when the classified status is unchanged", async () => {
    code = "0x";
    balance = "0x0";
    const { service, prisma } = setup();
    (prisma.chainAccount.findMany as jest.Mock).mockResolvedValueOnce([chainRow({ status: "inactivated" })]);
    await service.poll();
    expect(prisma.chainAccount.update).not.toHaveBeenCalled();
  });

  it("is single-flight: a re-entrant poll tick is skipped", async () => {
    const { service, prisma } = setup();
    let release!: (v: unknown) => void;
    (prisma.chainAccount.findMany as jest.Mock).mockImplementationOnce(
      () => new Promise((resolve) => { release = resolve; }),
    );
    const first = service.poll();
    await service.poll();
    expect(prisma.chainAccount.findMany).toHaveBeenCalledTimes(1);
    release([]);
    await first;
  });
});
