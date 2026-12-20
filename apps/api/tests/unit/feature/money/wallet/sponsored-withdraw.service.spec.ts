import { BadRequestException, ConflictException, ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";
import { SponsoredWithdrawService } from "../../../../../src/modules/money/services/wallet/sponsored-withdraw.service";
import { SOLANA_DEVNET_REFERENCE, SOLANA_TESTNET_REFERENCE } from "../../../../../src/shared/chains";
import { AgentPaymentGateError } from "../../../../../src/shared/agent-payment-dispatch";
import { mockSecurity, mockIdempotency, mockBreaker, solanaRelayerConfig, minimalChainsStub, inMemoryRelayerPrisma, COSE_HEX } from "../../../../fixtures/factories";
import { RelayerIdempotencyService } from "../../../../../src/modules/money/services/relayer/relayer-idempotency.service";


const ACCOUNT_ID = "50997bcf-f3e3-406b-bc77-7108593ef5cb";
const IDENTITY_ID = "pid_01HASH";
const SMART_ADDR = "CNostmskLqp9bRX2StVVQ7cTJymAgNRweH1UxMsJQib7";
const RELAYER = "3KKrsVy9Xc5QdnxnekmZpLM5wqCarrraBm1zGFTeDL5W";
const DEST = "DeSt1111111111111111111111111111111111111";
// ANT-635: fee vault is the ["treasury"] PDA per program id (valid base58).
const TREASURY_PDA = "VzTreasuryPDA11111111111111111111111111111";

class MockPublicKey {
  constructor(public readonly addr: string) {
    // Mirror the real constructor: reject non-base58 input so the service's
    // 400-mapping (pubkeyOr400) is actually exercised by tests.
    if (/[^1-9A-HJ-NP-Za-km-z]/.test(addr)) throw new Error("Invalid public key");
  }
  toBase58(): string {
    return this.addr;
  }
}

let relayerBalance = 1_000_000_000;
const adapterMock = {
  isActivated: jest.fn(async () => true),
  estimateWithdrawFee: jest.fn(async () => 5000n),
  chainTime: jest.fn(async () => 1_000_000),
  getNonce: jest.fn(async () => 7n),
  getNonceOf: jest.fn(async () => 7n),
  getAuthorityOf: jest.fn(async () => new Uint8Array(33).fill(9)),
  getBalanceOf: jest.fn(async (addr: { toBase58: () => string } | string) => {
    const s = typeof addr === "string" ? addr : addr.toBase58();
    return s === RELAYER ? relayerBalance : 100_000_000;
  }),
  hasAccount: jest.fn(async () => true),
  resolveTokenDepositTarget: jest.fn(async () => ({
    tokenAccount: new MockPublicKey("AtAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaAAA"),
    kind: "wallet_ata" as const,
  })),
  tokenAta: jest.fn(async () => new MockPublicKey("AtAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaAAA")),
  getTokenBalancesOf: jest.fn(async () => [
    { mint: "USDCmint11111111111111111111111111111111", amount: "10000000", decimals: 6, account: "AtAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaAAA" },
  ]),
  treasuryAddress: jest.fn(() => new MockPublicKey(TREASURY_PDA)),
  parseTransaction: jest.fn(async () => ({ signature: "sig", fee: 5000 })),
  getHistory: jest.fn(async (): Promise<{ signature: string; err: unknown }[]> => []),
  estimateExecuteFee: jest.fn(async () => 10000n) as jest.Mock,
  waitForConfirmation: jest.fn(async () => "confirmed" as const),
  // ANT-729 (WS3) lazy-activation doubles.
  estimateCompositeWithdrawFee: jest.fn(async () => 8000n) as jest.Mock,
  estimateCompositeExecuteFee: jest.fn(async () => 12000n) as jest.Mock,
  rentExemption: jest.fn(async () => 900000n) as jest.Mock,
  sponsoredActivatePlusWithdrawSolV4: jest.fn(async () => "sig-first-action") as jest.Mock,
  sponsoredActivatePlusWithdrawTokenV4: jest.fn(async () => "sig-first-action-token") as jest.Mock,
  sponsoredActivatePlusExecuteV4: jest.fn(async () => "sig-first-action-exec") as jest.Mock,
  activateV4: jest.fn(async (...args: unknown[]) => {
    const hooks = args[9] as
      | { beforeSend?: (p: { signature: string; raw: string }) => Promise<void> }
      | undefined;
    await hooks?.beforeSend?.({ signature: "sig-activate", raw: "cmF3LWFjdGl2YXRl" });
    return "sig-activate";
  }) as jest.Mock,
  sponsoredWithdrawSolV4: jest.fn(async () => "sig-spend-sol") as jest.Mock,
  sponsoredWithdrawTokenV4: jest.fn(async () => "sig-spend-token") as jest.Mock,
  sponsoredExecuteV4: jest.fn(async () => "sig-spend-exec") as jest.Mock,
  sendRawTransaction: jest.fn(async () => "sig-raw") as jest.Mock,
};

jest.mock("@peridotvault/pid-solana", () => ({
  Keypair: { fromSecretKey: jest.fn(() => ({ publicKey: new MockPublicKey(RELAYER) })) },
  PublicKey: MockPublicKey,
  PID_PROGRAM_ID: "PidProgram1111111111111111111111111111111",
  SolanaAdapter: jest.fn(() => adapterMock),
  SolanaRpc: jest.fn(() => ({})),
  fromHex: jest.fn((hex: string) => Uint8Array.from(Buffer.from(hex, "hex"))),
  b64urlToBytes: jest.fn((s: string) => Uint8Array.from(Buffer.from(s, "base64url"))),
}));

function makeGate() {
  return {
    precheck: jest.fn(async () => ({
      intent: { id: "payment-intent-1" },
      plan: agentPlan(),
      deadlineMs: Date.now() + 60_000,
    })),
    claim: jest.fn(async (input: { expectedVersion: number }) => ({
      intent: { id: "payment-intent-1", version: input.expectedVersion + 1 },
      attempt: {},
      claimId: "claim-1",
      plan: agentPlan(),
      deadlineMs: Date.now() + 60_000,
    })),
    recheck: jest.fn(async () => ({ intent: {}, plan: agentPlan(), deadlineMs: Date.now() + 60_000 })),
    admitOperation: jest.fn(async () => ({ intent: {}, attempt: {}, replay: false })),
    findBoundOperation: jest.fn(async () => null),
    markBroadcast: jest.fn(async () => ({ intent: {}, attempt: null })),
    chainExpiryBound: (deadlineMs: number) => Math.floor(deadlineMs / 1000) - 30,
  };
}

function agentPlan(overrides: Record<string, unknown> = {}) {
  return {
    intentId: "payment-intent-1",
    digest: "a".repeat(64),
    provider: "mock",
    providerVersion: "1.0.0",
    simulated: false,
    sourceChain: "solana:devnet",
    sourceAsset: "solana:devnet/SOL",
    sourceAmount: "5000000",
    destinationChain: "solana:devnet",
    destinationAsset: "solana:devnet/SOL",
    destinationAmount: "4990000",
    destinationMinAmount: "4900000",
    feeAsset: "solana:devnet/SOL",
    feeAmount: "10000",
    maxFeeAmount: "22000",
    depositAddress: DEST,
    refundAddress: SMART_ADDR,
    recipient: DEST,
    privacyMode: "basic",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  };
}

function setup(fees?: unknown) {
  const config = solanaRelayerConfig();
  const security = mockSecurity();
  const prisma = {
    chainAccount: {
      findFirst: jest.fn(async () => ({
        id: "chain-1",
        pid: IDENTITY_ID,
        chainId: "chain-sol",
        accountType: "smart_account",
        address: SMART_ADDR,
        status: "active",
      })),
    },
    authority: { findFirst: jest.fn(async () => ({ id: "auth-1", publicKey: Buffer.from(COSE_HEX, "hex"), pid: IDENTITY_ID, status: "active", credentialId: "cred-1" })) },
  };
  const chains = minimalChainsStub();
  chains.solanaProgramId.mockResolvedValue("PidProgram1111111111111111111111111111111");
  const idempotency = mockIdempotency();
  const breaker = mockBreaker();
  const gate = makeGate();
  const service = new SponsoredWithdrawService(prisma as never, config as never, security as never, chains as never, idempotency as never, breaker as never, gate as never, fees as never);
  return { service, security, idempotency, prisma, gate, config };
}

const assertion = {
  id: "cred-1",
  signature: "A".repeat(86),
  authenticatorData: "B".repeat(50),
  clientDataJSON: "C".repeat(60),
};

const base = {
  asset: "SOL",
  to: DEST,
  amount: "5000000",
  nonce: "7",
  expiry: 1_000_300,
  feePolicyVersion: 2,
  quotedNetworkFeeLamports: "5000",
  maxTotalFeeLamports: "22000",
  assertion: assertion as never,
};

beforeEach(() => {
  jest.clearAllMocks();
  relayerBalance = 1_000_000_000;
  adapterMock.isActivated.mockResolvedValue(true);
  adapterMock.getNonce.mockResolvedValue(7n);
  adapterMock.getNonceOf.mockResolvedValue(7n);
  adapterMock.getBalanceOf.mockImplementation(async (addr: { toBase58: () => string } | string) => {
    const s = typeof addr === "string" ? addr : addr.toBase58();
    return s === RELAYER ? relayerBalance : 100_000_000;
  });
  adapterMock.waitForConfirmation.mockResolvedValue("confirmed");
  adapterMock.sponsoredWithdrawSolV4.mockResolvedValue("sig-sponsor-sol");
  adapterMock.sponsoredWithdrawTokenV4.mockResolvedValue("sig-sponsor-token");
  adapterMock.sponsoredExecuteV4.mockResolvedValue("sig-execute");
  adapterMock.resolveTokenDepositTarget.mockResolvedValue({
    tokenAccount: new MockPublicKey("AtAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaAAA"),
    kind: "wallet_ata" as const,
  });
});

describe("SponsoredWithdrawService", () => {
  it("quote returns network fee, fixed protocol percentage and chain time", async () => {
    const { service } = setup();
    const q = await service.quote(IDENTITY_ID);
    expect(BigInt(q.networkFeeLamports)).toBe(5000n);
    expect(q.protocolFeeBps).toBe(5000);
    expect(BigInt(q.totalFeeLamports)).toBe(7500n);
    expect(q.feePolicyVersion).toBe(2);
    expect(q.chainTime).toBe(1_000_000);
    // ANT-635: the quote names the ["treasury"] PDA, never an env const.
    expect(q.treasury).toBe(TREASURY_PDA);
  });

  it("quote on an ACTIVE account carries activation mode none (AC-15)", async () => {
    const { service } = setup();
    const q = await service.quote(IDENTITY_ID);
    expect(q.activation).toEqual({
      required: false,
      includedInTotal: false,
      estimate: "0",
      estimateBasis: "account-active",
      mode: "none",
    });
  });

  it("quote on an inactive wallet returns a lazy first-action quote (no gate)", async () => {
    const { service } = setup();
    adapterMock.isActivated.mockResolvedValue(false);
    adapterMock.getNonce.mockResolvedValue(0n);
    const q = await service.quote(IDENTITY_ID);
    // networkFee = rent(80B) + composite message fee; ANT-743 pure percentage.
    expect(BigInt(q.networkFeeLamports)).toBe(900000n + 8000n);
    expect(q.activation.required).toBe(true);
    expect(q.activation.includedInTotal).toBe(true);
    expect(q.activation.estimate).toBe((900000n + 8000n).toString());
    expect(q.activation.mode).toBe("svm-composite");
    // platformFee = pure 50% of 908000 = 454000 (minima removed, ANT-743).
    expect(q.platformFee).toBe("454000");
    expect(q.chainMinBaseUnits).toBe("0");
  });

  describe("ANT-729 lazy first-action submit", () => {
    const firstActionBase = {
      ...base,
      nonce: "0",
      quotedNetworkFeeLamports: "908000", // rent 900000 + composite 8000
      maxTotalFeeLamports: "1362000", // 908000 + pure-50% 454000 (ANT-743)
      activation: {
        expiry: 1_000_300,
        feePolicyVersion: 2,
        quotedActivationLamports: "908000",
        maxTotalFeeLamports: "1362000",
        assertion: assertion as never,
      },
    };

    beforeEach(() => {
      adapterMock.isActivated.mockResolvedValue(false);
      adapterMock.getNonce.mockResolvedValue(0n);
    });

    it("routes an inactive first action to the atomic composite (no gate)", async () => {
      const { service } = setup();
      const res = await service.withdraw(IDENTITY_ID, firstActionBase);
      expect(res.signature).toBe("sig-first-action");
      expect(res.status).toBe("confirmed");
      expect(res.activation).toEqual({ mode: "svm-composite" });
      expect(adapterMock.sponsoredActivatePlusWithdrawSolV4).toHaveBeenCalledTimes(1);
      expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    });

    it("fail-closed re-quote when the activation leg is missing (never the legacy gate)", async () => {
      const { service } = setup();
      const { activation: _dropped, ...noLeg } = firstActionBase;
      await expect(service.withdraw(IDENTITY_ID, noLeg)).rejects.toThrow(ConflictException);
      await expect(service.withdraw(IDENTITY_ID, noLeg)).rejects.toThrow(/re-quote for first action/);
      expect(adapterMock.sponsoredActivatePlusWithdrawSolV4).not.toHaveBeenCalled();
      expect(adapterMock.activateV4).not.toHaveBeenCalled();
    });

    it("falls back to 2-step on TxTooLarge with identical UX + mode report", async () => {
      const { service } = setup();
      adapterMock.sponsoredActivatePlusWithdrawSolV4.mockRejectedValueOnce(new Error("TxTooLarge: composite exceeds packet ceiling"));
      adapterMock.sponsoredWithdrawSolV4.mockResolvedValueOnce("sig-spend-sol");
      const res = await service.withdraw(IDENTITY_ID, firstActionBase);
      expect(res.signature).toBe("sig-spend-sol");
      expect(res.activation).toEqual({ mode: "svm-fallback-2step" });
      expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
      expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
    });

    it("enforces FeeExceedsMax pre-claim (no half-activated state)", async () => {
      const { service } = setup();
      await expect(
        service.withdraw(IDENTITY_ID, { ...firstActionBase, maxTotalFeeLamports: "1000" }),
      ).rejects.toThrow(ConflictException);
      expect(adapterMock.sponsoredActivatePlusWithdrawSolV4).not.toHaveBeenCalled();
      expect(adapterMock.activateV4).not.toHaveBeenCalled();
    });

    it("requires the same passkey on both legs", async () => {
      const { service } = setup();
      const other = { ...firstActionBase, activation: { ...firstActionBase.activation, assertion: { ...assertion, id: "cred-2" } as never } };
      await expect(service.withdraw(IDENTITY_ID, other)).rejects.toThrow(BadRequestException);
      expect(adapterMock.sponsoredActivatePlusWithdrawSolV4).not.toHaveBeenCalled();
    });
  });

  it("withdraw broadcasts with the relayer and returns the confirmed signature", async () => {
    const { service } = setup();
    const res = await service.withdraw(IDENTITY_ID, base);
    expect(res.signature).toBe("sig-sponsor-sol");
    expect(res.status).toBe("confirmed");
    expect(res.networkFeeLamports).toBe("5000");
    expect(res.protocolFeeLamports).toBe("2500");
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawSolV4.mock.calls[0][0]).toBe("pid_01HASH");
    expect(adapterMock.sponsoredWithdrawSolV4.mock.calls[0][4]).toBe(2); // policy version
    expect(adapterMock.sponsoredWithdrawSolV4.mock.calls[0][5]).toBe(5000n); // attested networkFee
    expect(adapterMock.sponsoredWithdrawSolV4.mock.calls[0][6]).toBe(22000n); // user-approved maxTotalFee (ANT-800 H1)
    // ANT-635: the service omits treasury — the adapter derives the ["treasury"] PDA.
    expect(adapterMock.sponsoredWithdrawSolV4.mock.calls[0][11]).toBeUndefined();
  });

  it("rejects a stale nonce before broadcasting", async () => {
    const { service } = setup();
    adapterMock.getNonce.mockResolvedValue(9n); // differs from dto.nonce=7
    await expect(service.withdraw(IDENTITY_ID, base)).rejects.toThrow(ConflictException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("rejects insufficient wallet balance (amount + network + protocol)", async () => {
    const { service } = setup();
    adapterMock.getBalanceOf.mockImplementation(async (addr: { toBase58: () => string } | string) => {
      const s = typeof addr === "string" ? addr : addr.toBase58();
      return s === RELAYER ? relayerBalance : 1000; // wallet has ~nothing
    });
    await expect(service.withdraw(IDENTITY_ID, base)).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("503 and no broadcast when the relayer float is unfunded", async () => {
    const { service } = setup();
    relayerBalance = 0;
    await expect(service.withdraw(IDENTITY_ID, base)).rejects.toThrow(ServiceUnavailableException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("rejects an unknown/inactive credential", async () => {
    const { service, security } = setup();
    (security as unknown as { prisma: unknown }).prisma;
    const prisma = (service as unknown as { prisma: { authority: { findFirst: jest.Mock } } }).prisma;
    prisma.authority.findFirst.mockResolvedValue(null);
    await expect(service.withdraw(IDENTITY_ID, base)).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("rejects a garbage SPL mint with 400 (never 500) before broadcasting", async () => {
    const { service } = setup();
    await expect(service.withdraw(IDENTITY_ID, { ...base, asset: "!!!not-a-mint" })).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    expect(adapterMock.sponsoredWithdrawTokenV4).not.toHaveBeenCalled();
  });

  it("routes token withdrawals through the token sponsor and requires an existing ATA", async () => {
    const { service } = setup();
    adapterMock.hasAccount.mockResolvedValue(false);
    await expect(service.withdraw(IDENTITY_ID, { ...base, asset: "USDCmint11111111111111111111111111111111" })).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredWithdrawTokenV4).not.toHaveBeenCalled();

    adapterMock.hasAccount.mockResolvedValue(true);
    const res = await service.withdraw(IDENTITY_ID, { ...base, asset: "USDCmint11111111111111111111111111111111" });
    expect(res.signature).toBe("sig-sponsor-token");
    expect(adapterMock.sponsoredWithdrawTokenV4).toHaveBeenCalledTimes(1);
  });

  it("binds a provider depositAddress to the resolved SPL token account (exact target)", async () => {
    const { service } = setup();
    const resolvedAta = "AtAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaAAA";
    const res = await service.withdraw(IDENTITY_ID, {
      ...base,
      asset: "USDCmint11111111111111111111111111111111",
      to: resolvedAta,
      depositAddress: DEST,
    });
    expect(res.signature).toBe("sig-sponsor-token");
    expect(adapterMock.resolveTokenDepositTarget).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawTokenV4).toHaveBeenCalledTimes(1);
    const args = adapterMock.sponsoredWithdrawTokenV4.mock.calls[0];
    expect((args[3] as { toBase58(): string }).toBase58()).toBe(resolvedAta);
  });

  it("rejects a depositAddress whose resolved token account differs from the signed destination", async () => {
    const { service } = setup();
    adapterMock.resolveTokenDepositTarget.mockResolvedValueOnce({
      tokenAccount: new MockPublicKey("AtBbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbB"),
      kind: "wallet_ata" as const,
    });
    await expect(
      service.withdraw(IDENTITY_ID, {
        ...base,
        asset: "USDCmint11111111111111111111111111111111",
        to: "AtAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaAAA",
        depositAddress: DEST,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredWithdrawTokenV4).not.toHaveBeenCalled();
  });

  it("fails closed when the provider deposit target cannot be resolved safely", async () => {
    const { service } = setup();
    adapterMock.resolveTokenDepositTarget.mockRejectedValueOnce(
      Object.assign(new Error("The provider deposit address has no verified token account for this mint — nothing was signed or sent."), {
        code: "deposit_target_unresolved",
      }),
    );
    const err = await service
      .withdraw(IDENTITY_ID, {
        ...base,
        asset: "USDCmint11111111111111111111111111111111",
        to: "AtAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaAAA",
        depositAddress: DEST,
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({ code: "DepositTargetUnresolved" });
    expect(adapterMock.sponsoredWithdrawTokenV4).not.toHaveBeenCalled();
  });

  it("requires SOL depositAddress equality when supplied", async () => {
    const { service } = setup();
    await expect(
      service.withdraw(IDENTITY_ID, { ...base, to: DEST, depositAddress: "DeSt2222222222222222222222222222222222222" }),
    ).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    const ok = await service.withdraw(IDENTITY_ID, { ...base, to: DEST, depositAddress: DEST });
    expect(ok.signature).toBe("sig-sponsor-sol");
  });

  it("rejects drift beyond 120% of the quoted network fee without broadcasting", async () => {
    const { service, security } = setup();
    await expect(service.withdraw(IDENTITY_ID, { ...base, quotedNetworkFeeLamports: "1000" })).rejects.toThrow(ConflictException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    // H1.v + H1.ii: drift pair with the exact contract keys.
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "quote.drift_rejected",
      expect.objectContaining({ chain: "solana", entryPoint: "withdraw", quoted: "1000", attested: "5000" }),
    );
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "intent.rejected",
      expect.objectContaining({ chain: "solana", entryPoint: "withdraw", cause: "drift", nonce: "7" }),
    );
  });

  it("accepts attestation at exactly 120% of the quote", async () => {
    // attested 5000 vs quoted 4167: 5000×100 == 500000 < 4167×120 == 500040 → passes.
    const { service } = setup();
    const res = await service.withdraw(IDENTITY_ID, { ...base, quotedNetworkFeeLamports: "4167" });
    expect(res.signature).toBe("sig-sponsor-sol");
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
  });

  it("rejects attestation one unit above the 120% boundary", async () => {
    // attested 5000 vs quoted 4166: 5000×100 == 500000 > 4166×120 == 499920 → rejects.
    const { service } = setup();
    await expect(service.withdraw(IDENTITY_ID, { ...base, quotedNetworkFeeLamports: "4166" })).rejects.toThrow(ConflictException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("rejects an authorization lifetime beyond 600 seconds", async () => {
    const { service } = setup();
    await expect(service.withdraw(IDENTITY_ID, { ...base, expiry: 1_000_601 })).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("rejects an unsupported fee policy version", async () => {
    const { service } = setup();
    await expect(service.withdraw(IDENTITY_ID, { ...base, feePolicyVersion: 99 })).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("rejects a token withdrawal exceeding the SPL balance", async () => {
    const { service } = setup();
    adapterMock.hasAccount.mockResolvedValue(true);
    await expect(
      service.withdraw(IDENTITY_ID, { ...base, asset: "USDCmint11111111111111111111111111111111", amount: "99999999" }),
    ).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredWithdrawTokenV4).not.toHaveBeenCalled();
  });

  it("logs reconciliation with formula-exact protocol fee", async () => {
    const { service, security } = setup();
    await service.withdraw(IDENTITY_ID, base);
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "withdraw.reconciled",
      expect.objectContaining({
        networkFee: "5000",
        protocolFee: "2500",
        protocolFeeExpected: "2500",
        actualNetworkFee: "5000",
        overAttested: false,
      }),
    );
  });

  it("flags over-attestation beyond 120% of the actual network fee", async () => {
    const { service, security } = setup();
    // attested 5000 vs actual 4000: 5000×100 == 500000 > 4000×120 == 480000.
    adapterMock.parseTransaction.mockResolvedValueOnce({ signature: "sig", fee: 4000 });
    await service.withdraw(IDENTITY_ID, base);
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "withdraw.reconciled",
      expect.objectContaining({ actualNetworkFee: "4000", overAttested: true }),
    );
    // H1.iii + H1.iv canonical rows with base-unit money strings.
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "reconcile.over_attested",
      expect.objectContaining({
        chain: "solana",
        entryPoint: "withdraw",
        signature: "sig-sponsor-sol",
        attested: "5000",
        actual: "4000",
        expected: "4000",
        absorbed: "0",
      }),
    );
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "relayer.pnl",
      expect.objectContaining({
        chain: "solana",
        entryPoint: "withdraw",
        signature: "sig-sponsor-sol",
        absorbed: "0",
        attested: "5000",
        actual: "4000",
      }),
    );
  });

  it("emits relay.resolve_landed on confirmed sponsored withdraw", async () => {
    const { service, security } = setup();
    await service.withdraw(IDENTITY_ID, base);
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "relay.resolve_landed",
      expect.objectContaining({ chain: "solana", entryPoint: "withdraw", nonce: "7", signature: "sig-sponsor-sol" }),
    );
  });

  it("emits intent.rejected with a typed cause on stale nonce", async () => {
    const { service, security } = setup();
    adapterMock.getNonce.mockResolvedValue(9n); // differs from dto.nonce=7
    await expect(service.withdraw(IDENTITY_ID, base)).rejects.toThrow(ConflictException);
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "intent.rejected",
      expect.objectContaining({ chain: "solana", entryPoint: "withdraw", cause: "stale-nonce", nonce: "7" }),
    );
  });

  const executeBase = {
    target: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    metas: [
      { address: "AtAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaAAA", writable: true, signer: false },
      { address: SMART_ADDR, writable: false, signer: true },
    ],
    data: Buffer.from([3, 100, 0, 0, 0, 0, 0, 0, 0]).toString("base64url"),
    nonce: "7",
    expiry: 1_000_300,
    feePolicyVersion: 2,
    quotedNetworkFeeLamports: "10000",
    maxTotalFeeLamports: "27000",
    assertion: assertion as never,
  };

  it("execute broadcasts the generic call and returns the confirmed signature", async () => {
    const { service, security } = setup();
    adapterMock.estimateExecuteFee.mockResolvedValue(10000n);
    const res = await service.execute(IDENTITY_ID, executeBase);
    expect(res.signature).toBe("sig-execute");
    expect(res.status).toBe("confirmed");
    expect(res.networkFeeLamports).toBe("10000");
    expect(res.protocolFeeLamports).toBe("5000");
    expect(adapterMock.sponsoredExecuteV4).toHaveBeenCalledTimes(1);
    const call = adapterMock.sponsoredExecuteV4.mock.calls[0];
    expect(call[0]).toBe("pid_01HASH");
    expect(call[5]).toBe(2); // policy version
    expect(call[6]).toBe(10000n); // attested networkFee
    expect(call[7]).toBe(27000n); // user-approved maxTotalFee (ANT-800 H1)
    expect(call[12]).toBeUndefined(); // ANT-635: adapter derives the ["treasury"] PDA
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "execute.submitted",
      expect.objectContaining({ networkFee: "10000", protocolFee: "5000", dataLen: 9, metaCount: 2 }),
    );
  });

  it("quoteExecute returns the shape-faithful network estimate plus policy", async () => {
    const { service } = setup();
    adapterMock.estimateExecuteFee.mockResolvedValue(10000n);
    const q = await service.quoteExecute(IDENTITY_ID, {
      target: executeBase.target,
      metas: executeBase.metas,
      data: executeBase.data,
    });
    expect(BigInt(q.networkFeeLamports)).toBe(10000n);
    expect(q.protocolFeeBps).toBe(5000);
    expect(BigInt(q.totalFeeLamports)).toBe(15000n);
    // The estimate saw the real call shape (target + metas + data length).
    const shapeCall = adapterMock.estimateExecuteFee.mock.calls[0];
    expect(shapeCall[0]).toEqual(new MockPublicKey(executeBase.target));
    expect(shapeCall[1]).toHaveLength(2);
    expect(shapeCall[2]).toBe(9);
  });

  it("execute rejects the program itself as target", async () => {
    const { service } = setup();
    await expect(
      service.execute(IDENTITY_ID, { ...executeBase, target: "PidProgram1111111111111111111111111111111" }),
    ).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredExecuteV4).not.toHaveBeenCalled();
  });

  it("execute rejects a call that does not delegate the PDA as signer", async () => {
    const { service } = setup();
    await expect(
      service.execute(IDENTITY_ID, {
        ...executeBase,
        metas: [{ address: "AtAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaAAA", writable: true, signer: false }],
      }),
    ).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredExecuteV4).not.toHaveBeenCalled();
  });

  it("execute rejects drift beyond 120% of the quoted network fee", async () => {
    const { service } = setup();
    adapterMock.estimateExecuteFee.mockResolvedValue(12001n); // 12001×100 > 10000×120
    await expect(service.execute(IDENTITY_ID, executeBase)).rejects.toThrow(ConflictException);
    expect(adapterMock.sponsoredExecuteV4).not.toHaveBeenCalled();
  });

  it("execute rejects a total above the user-authorized maxTotalFee without broadcasting", async () => {
    const { service, security } = setup();
    adapterMock.estimateExecuteFee.mockResolvedValue(10000n);
    await expect(
      service.execute(IDENTITY_ID, { ...executeBase, maxTotalFeeLamports: "14999" }),
    ).rejects.toThrow(ConflictException);
    expect(adapterMock.sponsoredExecuteV4).not.toHaveBeenCalled();
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "execute.max_total_exceeded",
      expect.objectContaining({ totalFee: "15000", maxTotalFee: "14999" }),
    );
  });

  it("execute logs reconciliation under the execute namespace", async () => {
    const { service, security } = setup();
    adapterMock.estimateExecuteFee.mockResolvedValue(10000n);
    adapterMock.parseTransaction.mockResolvedValueOnce({ signature: "sig-execute", fee: 10000 });
    await service.execute(IDENTITY_ID, executeBase);
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "execute.reconciled",
      expect.objectContaining({
        networkFee: "10000",
        protocolFee: "5000",
        protocolFeeExpected: "5000",
        actualNetworkFee: "10000",
        overAttested: false,
      }),
    );
  });

  it("quote exposes the v2 canonical shape (contract-first field names)", async () => {
    const { service } = setup();
    const q = await service.quote(IDENTITY_ID);
    // Canonical six (ANT-544 §4.1 — Thomas integrates against these names).
    expect(q.networkFee).toBe("5000");
    expect(q.platformFee).toBe("2500");
    expect(q.feePolicyVersion).toBe(2);
    expect(q.totalFee).toBe("7500");
    expect(q.maxTotalFee).toBe("7500");
    expect(q.chainTime).toBe(1_000_000);
    // Compat aliases + policy introspection.
    expect(q.totalFeeLamports).toBe("7500");
    expect(q.protocolFeeLamports).toBe("2500");
    expect(q.suggestedMaxTotalFee).toBe("7500");
    expect(q.chainMinBaseUnits).toBe("0");
    expect(new Date(q.expiresAt).getTime() - new Date(q.quotedAt).getTime()).toBe(300_000);
  });

  it("withdraw rejects a total above the user-authorized maxTotalFee without broadcasting", async () => {
    const { service, security } = setup();
    await expect(
      service.withdraw(IDENTITY_ID, { ...base, maxTotalFeeLamports: "7499" }),
    ).rejects.toThrow(ConflictException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "withdraw.max_total_exceeded",
      expect.objectContaining({ totalFee: "7500", maxTotalFee: "7499" }),
    );
  });

  it("withdraw rejects a non-numeric maxTotalFee as a bad request", async () => {
    const { service } = setup();
    await expect(
      service.withdraw(IDENTITY_ID, { ...base, maxTotalFeeLamports: "unlimited" }),
    ).rejects.toThrow(BadRequestException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("quote omits the chain echo when the registry has no Solana row", async () => {
    const { service } = setup();
    const q = await service.quote(IDENTITY_ID);
    expect(q.chain).toBeUndefined();
  });

  it("quote echoes the active Solana chain when the registry has one", async () => {
    const { service } = setup();
    const chains = (service as unknown as { chains: { solanaChain: jest.Mock } }).chains;
    chains.solanaChain.mockResolvedValue({ namespace: "solana", reference: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z" });
    const q = await service.quote(IDENTITY_ID);
    expect(q.chain).toEqual({ namespace: "solana", reference: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z" });
  });

  it("quote echoes the selected Solana chain when a selection is passed (ANT-626)", async () => {
    const { service } = setup();
    const chains = (service as unknown as { chains: { solanaChain: jest.Mock } }).chains;
    chains.solanaChain.mockImplementation(async (selection?: string) => ({
      namespace: "solana",
      reference: selection === "testnet" ? SOLANA_TESTNET_REFERENCE : SOLANA_DEVNET_REFERENCE,
    }));
    const q = await service.quote(IDENTITY_ID, "testnet");
    expect(chains.solanaChain).toHaveBeenCalledWith("testnet");
    expect(q.chain).toEqual({ namespace: "solana", reference: SOLANA_TESTNET_REFERENCE });
  });

  it("quoteExecute echoes the selected Solana chain when a selection is passed (ANT-626)", async () => {
    const { service } = setup();
    const chains = (service as unknown as { chains: { solanaChain: jest.Mock } }).chains;
    chains.solanaChain.mockImplementation(async (selection?: string) => ({
      namespace: "solana",
      reference: selection === "testnet" ? SOLANA_TESTNET_REFERENCE : SOLANA_DEVNET_REFERENCE,
    }));
    adapterMock.estimateExecuteFee.mockResolvedValue(10000n);
    const q = await service.quoteExecute(
      IDENTITY_ID,
      {
        target: executeBase.target,
        metas: executeBase.metas,
        data: executeBase.data,
      },
      "testnet",
    );
    expect(chains.solanaChain).toHaveBeenCalledWith("testnet");
    expect(q.chain).toEqual({ namespace: "solana", reference: SOLANA_TESTNET_REFERENCE });
  });

  it("quoteExecute echoes the active Solana chain when the registry has one", async () => {
    const { service } = setup();
    const chains = (service as unknown as { chains: { solanaChain: jest.Mock } }).chains;
    chains.solanaChain.mockResolvedValue({ namespace: "solana", reference: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z" });
    adapterMock.estimateExecuteFee.mockResolvedValue(10000n);
    const q = await service.quoteExecute(IDENTITY_ID, {
      target: executeBase.target,
      metas: executeBase.metas,
      data: executeBase.data,
    });
    expect(q.chain).toEqual({ namespace: "solana", reference: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z" });
  });

  it("quoteExecute omits the chain echo when the registry has no Solana row", async () => {
    const { service } = setup();
    adapterMock.estimateExecuteFee.mockResolvedValue(10000n);
    const q = await service.quoteExecute(IDENTITY_ID, {
      target: executeBase.target,
      metas: executeBase.metas,
      data: executeBase.data,
    });
    expect(q.chain).toBeUndefined();
  });

  it("emits typed rejection + quote.drift_rejected on fee drift (H-AC2/H-AC6)", async () => {
    const { service, security } = setup();
    adapterMock.estimateWithdrawFee.mockResolvedValueOnce(7000n);
    await expect(service.withdraw(IDENTITY_ID, base)).rejects.toThrow(ConflictException);
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "intent.rejected",
      expect.objectContaining({ entryPoint: "withdraw", cause: "drift" }),
    );
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "quote.drift_rejected",
      expect.objectContaining({ entryPoint: "withdraw", quoted: "5000", attested: "7000" }),
    );
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("emits over_attested + pnl on reconcile divergence, never rebroadcasts (H-AC4)", async () => {
    const { service, security } = setup();
    adapterMock.parseTransaction.mockResolvedValueOnce({ signature: "sig", fee: 1000 });
    const res = await service.withdraw(IDENTITY_ID, base);
    expect(res.status).toBe("confirmed");
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "reconcile.over_attested",
      expect.objectContaining({ entryPoint: "withdraw", attested: "5000", actual: "1000" }),
    );
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      "relayer.pnl",
      expect.objectContaining({ entryPoint: "withdraw", absorbed: "0" }),
    );
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
  });

  it("N9: never attributes another account transaction from history to a duplicate claim", async () => {
    const { service, idempotency } = setup();
    idempotency.claimSlot.mockResolvedValue({ decision: "duplicate", signature: null });
    (idempotency.readSlot as jest.Mock).mockResolvedValue({
      txBytesHash: "h",
      signature: null,
      status: "claimed",
      preparedSignature: null,
      preparedRaw: null,
      broadcastStartedAt: new Date(),
      sendLeaseToken: null,
      sendLeaseUntil: null,
    });
    adapterMock.getNonceOf.mockResolvedValue(8n);
    (adapterMock.getHistory as jest.Mock).mockResolvedValue([{ signature: "sig-unrelated-incoming", err: null }]);
    const err = await service.withdraw(IDENTITY_ID, base).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    expect(adapterMock.getHistory).not.toHaveBeenCalled();
  });

  it("derives the vault from the RECORDED claiming key after rotation (ANT-866/F1)", async () => {
    // Post-rotation state: K0 revoked, K1 oldest-active AND asserting — but
    // the vault binds K0 (recorded at activation-heal). Derivation must use
    // K0 or every op targets an unclaimable PDA (fail-closed on-chain,
    // availability outage off-chain).
    const { service, prisma } = setup();
    const CLAIM = Buffer.from("02" + "11".repeat(32), "hex");
    (prisma.chainAccount.findFirst as jest.Mock).mockResolvedValue({
      id: "chain-1",
      pid: IDENTITY_ID,
      chainId: "chain-sol",
      accountType: "smart_account",
      address: SMART_ADDR,
      status: "active",
      claimAuthority: CLAIM,
    });
    const res = await service.withdraw(IDENTITY_ID, base);
    expect(res.status).toBe("confirmed");
    const call = (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mock.calls[0];
    const derivationArg = call.filter((arg: unknown) => arg instanceof Uint8Array).at(-1);
    expect(Buffer.from(derivationArg as Uint8Array)).toEqual(CLAIM);
  });
});

describe("SponsoredWithdrawService — DB fee legs ignored (ANT-743 pure percentage)", () => {
  const dbFees = {
    minFeeFor: jest.fn<Promise<{ minFee: bigint; version: number; bps: number }>, []>(),
    minFeeForVersion: jest.fn<Promise<{ minFee: bigint; bps: number }>, []>(),
    checkSubmitVersion: jest.fn<Promise<unknown>, []>(),
  };

  beforeEach(() => {
    dbFees.minFeeFor.mockResolvedValue({ minFee: 50_000n, version: 2, bps: 5000 });
    dbFees.minFeeForVersion.mockResolvedValue({ minFee: 50_000n, bps: 5000 });
    dbFees.checkSubmitVersion.mockResolvedValue({ ok: true as const });
  });

  it("quote ignores the DB MIN_FEE leg (network 5000 → platform 2500 pure 50%)", async () => {
    const { service } = setup(dbFees);
    const q = await service.quote(IDENTITY_ID);
    expect(q.feePolicyVersion).toBe(2);
    expect(q.chainMinBaseUnits).toBe("0");
    expect(q.platformFee).toBe("2500");
    expect(q.totalFee).toBe("7500");
    expect(q.maxTotalFee).toBe("7500");
  });

  it("withdraw rejects a superseded version as StaleQuote (410) with the typed cause", async () => {
    dbFees.checkSubmitVersion.mockResolvedValue({
      ok: false as const,
      code: "StaleQuote",
      status: 410 as const,
      message: "Fee policy superseded — re-quote and try again",
    });
    const { service, security } = setup(dbFees);
    const err = await service.withdraw(IDENTITY_ID, { ...base, feePolicyVersion: 1 }).catch((e) => e);
    expect(err.getStatus()).toBe(410);
    expect(err.getResponse()).toMatchObject({ code: "StaleQuote" });
    expect(security.log).toHaveBeenCalledWith(
      IDENTITY_ID,
      expect.anything(),
      expect.objectContaining({ entryPoint: "withdraw", cause: "policy-unknown" }),
    );
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("withdraw accepts one version back with a warning and settles under the signed version", async () => {
    dbFees.checkSubmitVersion.mockResolvedValue({ ok: true as const, warning: "Quote uses fee-policy v1; current is v2" });
    dbFees.minFeeForVersion.mockResolvedValue({ minFee: 0n, bps: 5000 });
    const { service } = setup(dbFees);
    // v1 math: network 5000 → platform 2500 → total 7500 ≤ maxTotalFee 22000.
    const out = await service.withdraw(IDENTITY_ID, { ...base, feePolicyVersion: 1 });
    expect(out.signature).toBe("sig-sponsor-sol");
    expect(out.protocolFeeLamports).toBe("2500");
    expect(out.feePolicyWarning).toMatch(/v1.*v2/);
  });


});

describe("SponsoredWithdrawService — agent payment funding binding", () => {
  const agentDto = {
    ...base,
    agentPaymentIntentId: "payment-intent-1",
    agentPaymentVersion: 3,
    agentPaymentClaimId: "claim-1",
  };

  it("requires the pre-signature claim (never creates one), rechecks live policy and records the signature", async () => {
    const { service, gate } = setup();
    const res = await service.withdraw(IDENTITY_ID, agentDto);
    expect(res.signature).toBe("sig-sponsor-sol");
    expect(gate.precheck).toHaveBeenCalledWith(
      expect.objectContaining({
        pid: IDENTITY_ID,
        intentId: "payment-intent-1",
        version: 3,
        claimId: "claim-1",
        sourceAccountId: "chain-1",
      }),
    );
    // The claim is created ONLY via POST /v1/agent/payments/:id/dispatch.
    expect(gate.claim).not.toHaveBeenCalled();
    expect(gate.recheck).toHaveBeenCalledWith(
      expect.objectContaining({ pid: IDENTITY_ID, intentId: "payment-intent-1", claimId: "claim-1" }),
    );
    expect(gate.markBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({
        intentId: "payment-intent-1",
        claimId: "claim-1",
        expectedVersion: 3,
        chainTxHash: "sig-sponsor-sol",
        signedOperationRef: "solana:sig-sponsor-sol",
      }),
    );
    expect(gate.recheck.mock.invocationCallOrder[0]).toBeLessThan(
      adapterMock.sponsoredWithdrawSolV4.mock.invocationCallOrder[0],
    );
  });

  it("refuses a bound withdraw without a pre-signature claim (dispatch_required)", async () => {
    const { service, gate } = setup();
    const { agentPaymentClaimId: _omit, ...unclaimed } = agentDto;
    const err = await service.withdraw(IDENTITY_ID, unclaimed).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ reason: "dispatch_required" });
    expect(gate.precheck).not.toHaveBeenCalled();
    expect(gate.claim).not.toHaveBeenCalled();
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("refuses live revocation / kill switch / simulated provider before any broadcast", async () => {
    for (const error of [
      new AgentPaymentGateError("feature_disabled", "kill_switch", "Agent payments are disabled"),
      new AgentPaymentGateError("capability_error", "grant_unavailable", "Payment grant is no longer active or sufficient"),
      new AgentPaymentGateError("capability_error", "simulated_provider", "Simulated payment providers cannot fund real transfers"),
      new AgentPaymentGateError("capability_error", "source_unavailable", "Payment source is no longer active"),
      new AgentPaymentGateError("capability_error", "identity_inactive", "Identity is not active"),
    ]) {
      const { service, gate } = setup();
      jest.clearAllMocks();
      gate.precheck.mockRejectedValueOnce(error);
      await expect(service.withdraw(IDENTITY_ID, agentDto)).rejects.toThrow(
        error.code === "feature_disabled" ? ServiceUnavailableException : UnprocessableEntityException,
      );
      expect(gate.claim).not.toHaveBeenCalled();
      expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
      expect(adapterMock.sponsoredActivatePlusWithdrawSolV4).not.toHaveBeenCalled();
    }
  });

  it("does not broadcast when the claim validation fails or the pre-broadcast recheck fails", async () => {
    const { service, gate } = setup();
    gate.precheck.mockRejectedValueOnce(new AgentPaymentGateError("conflict", "already_dispatched", "Payment was already dispatched"));
    const replay = await service.withdraw(IDENTITY_ID, agentDto).catch((e: unknown) => e);
    expect(replay).toBeInstanceOf(ConflictException);
    expect((replay as ConflictException).getResponse()).toMatchObject({ reason: "already_dispatched" });
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();

    const second = setup();
    second.gate.recheck.mockRejectedValueOnce(new AgentPaymentGateError("capability_error", "grant_unavailable", "Payment grant is no longer active or sufficient"));
    const revoked = await second.service.withdraw(IDENTITY_ID, agentDto).catch((e: unknown) => e);
    expect(revoked).toBeInstanceOf(UnprocessableEntityException);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("rejects a stale nonce before claiming or broadcasting", async () => {
    const { service, gate } = setup();
    adapterMock.getNonce.mockResolvedValueOnce(9n);
    await expect(service.withdraw(IDENTITY_ID, agentDto)).rejects.toThrow(ConflictException);
    expect(gate.claim).not.toHaveBeenCalled();
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("binds the frozen plan (amount, asset, deposit target) and rejects mismatches before claim/broadcast", async () => {
    const amount = setup();
    amount.gate.precheck.mockResolvedValueOnce({
      intent: { id: "payment-intent-1" },
      plan: agentPlan({ sourceAmount: "6000000" }),
      deadlineMs: Date.now() + 60_000,
    });
    await expect(amount.service.withdraw(IDENTITY_ID, agentDto)).rejects.toThrow(UnprocessableEntityException);

    const asset = setup();
    asset.gate.precheck.mockResolvedValueOnce({
      intent: { id: "payment-intent-1" },
      plan: agentPlan({ sourceAsset: "solana:devnet/spl:USDCmint11111111111111111111111111111111" }),
      deadlineMs: Date.now() + 60_000,
    });
    await expect(asset.service.withdraw(IDENTITY_ID, agentDto)).rejects.toThrow(UnprocessableEntityException);

    const dest = setup();
    dest.gate.precheck.mockResolvedValueOnce({
      intent: { id: "payment-intent-1" },
      plan: agentPlan({ depositAddress: "DeSt2222222222222222222222222222222222222" }),
      deadlineMs: Date.now() + 60_000,
    });
    await expect(dest.service.withdraw(IDENTITY_ID, agentDto)).rejects.toThrow(UnprocessableEntityException);
    expect(dest.gate.claim).not.toHaveBeenCalled();
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("clamps the Solana chain authorization expiry to the payment deadline", async () => {
    // chainTime mock is 1_000_000. Deadline 10s away leaves no margin.
    const near = setup();
    near.gate.precheck.mockResolvedValueOnce({
      intent: { id: "payment-intent-1" },
      plan: agentPlan(),
      deadlineMs: (1_000_000 + 10) * 1000,
    });
    const nearErr = await near.service.withdraw(IDENTITY_ID, agentDto).catch((e: unknown) => e);
    expect(nearErr).toBeInstanceOf(ConflictException);
    expect((nearErr as ConflictException).getResponse()).toMatchObject({ reason: "fresh_review_required" });

    // Signed expiry beyond deadline - margin is rejected.
    const bound = setup();
    bound.gate.precheck.mockResolvedValueOnce({
      intent: { id: "payment-intent-1" },
      plan: agentPlan(),
      deadlineMs: (1_000_000 + 200) * 1000,
    });
    const tooLong = await bound.service.withdraw(IDENTITY_ID, agentDto).catch((e: unknown) => e);
    expect(tooLong).toBeInstanceOf(ConflictException);
    expect((tooLong as ConflictException).getResponse()).toMatchObject({ reason: "deadline_exceeds_payment" });
    expect(bound.gate.claim).not.toHaveBeenCalled();
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("uses the pre-created claim for the first-action composite broadcast too", async () => {
    adapterMock.isActivated.mockResolvedValue(false);
    adapterMock.getNonce.mockResolvedValue(0n);
    const { service, gate } = setup();
    const firstAction = {
      ...base,
      nonce: "0",
      quotedNetworkFeeLamports: "908000",
      maxTotalFeeLamports: "1362000",
      agentPaymentIntentId: "payment-intent-1",
      agentPaymentVersion: 3,
      agentPaymentClaimId: "claim-1",
      activation: {
        expiry: 1_000_300,
        feePolicyVersion: 2,
        quotedActivationLamports: "908000",
        maxTotalFeeLamports: "1362000",
        assertion: assertion as never,
      },
    };
    const res = await service.withdraw(IDENTITY_ID, firstAction);
    expect(res.signature).toBe("sig-first-action");
    expect(gate.claim).not.toHaveBeenCalled();
    expect(gate.precheck).toHaveBeenCalledWith(
      expect.objectContaining({ claimId: "claim-1", version: 3 }),
    );
    expect(gate.recheck).toHaveBeenCalled();
    expect(gate.markBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({ expectedVersion: 3, chainTxHash: "sig-first-action", signedOperationRef: "solana:sig-first-action" }),
    );
    adapterMock.isActivated.mockResolvedValue(true);
    adapterMock.getNonce.mockResolvedValue(7n);
  });
});

describe("SponsoredWithdrawService hardening round 3 (N2 Solana operation binding)", () => {
  const agentDto = {
    ...base,
    agentPaymentIntentId: "payment-intent-1",
    agentPaymentVersion: 3,
    agentPaymentClaimId: "claim-1",
  };

  it("binds the exact signed withdraw operation before the relayer slot/broadcast and keys the slot on the claim", async () => {
    const { service, gate, idempotency } = setup();
    const res = await service.withdraw(IDENTITY_ID, agentDto);
    expect(res.signature).toBe("sig-sponsor-sol");
    expect(gate.admitOperation).toHaveBeenCalledTimes(1);
    const args = (gate.admitOperation as jest.Mock).mock.calls[0][0];
    expect(args).toMatchObject({
      pid: IDENTITY_ID,
      intentId: "payment-intent-1",
      claimId: "claim-1",
      expectedVersion: 3,
    });
    expect(args.operationHash).toMatch(/^[0-9a-f]{64}$/);
    expect(args.operation).toMatchObject({
      kind: "solana_withdraw",
      asset: "SOL",
      to: DEST,
      amount: "5000000",
      nonce: "7",
      expiry: 1_000_300,
    });
    expect(gate.admitOperation.mock.invocationCallOrder[0]).toBeLessThan(
      adapterMock.sponsoredWithdrawSolV4.mock.invocationCallOrder[0],
    );
    expect(idempotency.claimSlot).toHaveBeenCalledWith(
      IDENTITY_ID,
      "agent:claim-1",
      "solana",
      expect.any(String),
      "withdraw",
    );
    expect(idempotency.broadcastWithResolveThenAct).toHaveBeenCalledWith(
      expect.objectContaining({ nonce: "agent:claim-1" }),
    );
  });

  it("N2: after a broadcast whose attachment failed, a fresh nonce/expiry on the same claim is rejected claim_bound before broadcast", async () => {
    const { service, gate, idempotency } = setup();
    adapterMock.sponsoredWithdrawSolV4.mockResolvedValue("sig-first");
    let boundHash: string | null = null;
    (gate.admitOperation as jest.Mock).mockImplementation(async (args: { operationHash: string }) => {
      if (boundHash && boundHash !== args.operationHash) {
        throw new AgentPaymentGateError("conflict", "claim_bound", "Payment dispatch claim is already bound to a different signed operation");
      }
      const replay = boundHash === args.operationHash;
      boundHash = args.operationHash;
      return { intent: {}, attempt: {}, replay };
    });
    gate.markBroadcast.mockRejectedValueOnce(new Error("db write failed"));
    const first = await service.withdraw(IDENTITY_ID, agentDto);
    expect(first.signature).toBe("sig-first");
    const calls = adapterMock.sponsoredWithdrawSolV4.mock.calls.length;

    // Fresh expiry (re-signed operation) on the same claim -> rejected before broadcast.
    const fresh = await service
      .withdraw(IDENTITY_ID, { ...agentDto, expiry: 1_000_350 })
      .catch((e: unknown) => e);
    expect(fresh).toBeInstanceOf(ConflictException);
    expect((fresh as ConflictException).getResponse()).toMatchObject({ reason: "claim_bound" });
    expect(adapterMock.sponsoredWithdrawSolV4.mock.calls.length).toBe(calls);

    // Identical signed operation replay is idempotent (relayer duplicate -> same signature, no second broadcast).
    idempotency.claimSlot.mockResolvedValueOnce({ decision: "duplicate", signature: "sig-first" });
    const replay = await service.withdraw(IDENTITY_ID, agentDto);
    expect(replay.signature).toBe("sig-first");
    expect(adapterMock.sponsoredWithdrawSolV4.mock.calls.length).toBe(calls);
  });

  it("N2: concurrent withdraw calls with different operations on one claim bind/broadcast exactly one", async () => {
    const { service, gate } = setup();
    let boundHash: string | null = null;
    (gate.admitOperation as jest.Mock).mockImplementation(async (args: { operationHash: string }) => {
      if (boundHash && boundHash !== args.operationHash) {
        throw new AgentPaymentGateError("conflict", "claim_bound", "Payment dispatch claim is already bound to a different signed operation");
      }
      const replay = boundHash === args.operationHash;
      boundHash = args.operationHash;
      return { intent: {}, attempt: {}, replay };
    });
    const before = adapterMock.sponsoredWithdrawSolV4.mock.calls.length;
    const results = await Promise.allSettled([
      service.withdraw(IDENTITY_ID, { ...agentDto, expiry: 1_000_310 }),
      service.withdraw(IDENTITY_ID, { ...agentDto, expiry: 1_000_320 }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
    expect((rejected?.reason as ConflictException).getResponse()).toMatchObject({ reason: "claim_bound" });
    expect(adapterMock.sponsoredWithdrawSolV4.mock.calls.length).toBe(before + 1);
  });

  it("N3: first-action bound withdraw admits before broadcast and keys the slot on the claim", async () => {
    adapterMock.isActivated.mockResolvedValue(false);
    adapterMock.getNonce.mockResolvedValue(0n);
    const { service, gate, idempotency } = setup();
    const firstAction = {
      ...base,
      nonce: "0",
      quotedNetworkFeeLamports: "908000",
      maxTotalFeeLamports: "1362000",
      agentPaymentIntentId: "payment-intent-1",
      agentPaymentVersion: 3,
      agentPaymentClaimId: "claim-1",
      activation: {
        expiry: 1_000_300,
        feePolicyVersion: 2,
        quotedActivationLamports: "908000",
        maxTotalFeeLamports: "1362000",
        assertion: assertion as never,
      },
    };
    const res = await service.withdraw(IDENTITY_ID, firstAction);
    expect(res.signature).toBe("sig-first-action");
    expect(gate.admitOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        claimId: "claim-1",
        expectedVersion: 3,
        operation: expect.objectContaining({ firstAction: true }),
      }),
    );
    expect(idempotency.claimSlot).toHaveBeenCalledWith(
      IDENTITY_ID,
      "agent:claim-1",
      "solana",
      expect.any(String),
      "withdraw",
    );
  });
});

describe("SponsoredWithdrawService hardening round 4 (N7 restart, N8 lease)", () => {
  const agentDto = {
    ...base,
    agentPaymentIntentId: "payment-intent-1",
    agentPaymentVersion: 3,
    agentPaymentClaimId: "claim-1",
  };
  const firstActionDto = {
    ...base,
    nonce: "0",
    quotedNetworkFeeLamports: "908000",
    maxTotalFeeLamports: "1362000",
    agentPaymentIntentId: "payment-intent-1",
    agentPaymentVersion: 3,
    agentPaymentClaimId: "claim-1",
    activation: {
      expiry: 1_000_300,
      feePolicyVersion: 2,
      quotedActivationLamports: "908000",
      maxTotalFeeLamports: "1362000",
      assertion: assertion as never,
    },
  };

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

  async function waitForRow(prisma: ReturnType<typeof inMemoryRelayerPrisma>) {
    for (let i = 0; i < 100; i++) {
      const row = [...prisma.rows.values()][0];
      if (row && row.sendLeaseToken) return row;
      await new Promise((r) => setTimeout(r, 0));
    }
    throw new Error("relayer slot row not created");
  }

  it("N7: restart after activation resumes the originally authorized spend leg under the same binding", async () => {
    adapterMock.isActivated.mockResolvedValue(false);
    adapterMock.getNonce.mockResolvedValue(0n);
    adapterMock.getNonceOf.mockResolvedValue(0n);
    adapterMock.sponsoredActivatePlusWithdrawSolV4.mockReset();
    adapterMock.sponsoredActivatePlusWithdrawSolV4.mockRejectedValue(
      new Error("TxTooLarge: composite exceeds packet ceiling"),
    );
    adapterMock.sponsoredWithdrawSolV4.mockRejectedValue(new Error("interrupted-before-spend"));
    (adapterMock.parseTransaction as jest.Mock).mockImplementation(async (sig: string) =>
      sig === "sig-activate" ? { signature: "sig-activate", err: null, fee: 5000 } : { signature: sig, fee: 5000 },
    );
    const { service, gate, security } = setup();
    const state = installStatefulGate(gate);
    useRealIdempotency(service, security);

    await expect(service.withdraw(IDENTITY_ID, firstActionDto)).rejects.toThrow("interrupted-before-spend");
    expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
    expect(state.hash).toBeTruthy();
    const boundHash = state.hash;
    const compositeCalls = adapterMock.sponsoredActivatePlusWithdrawSolV4.mock.calls.length;
    const activateCalls = adapterMock.activateV4.mock.calls.length;
    const spendCalls = adapterMock.sponsoredWithdrawSolV4.mock.calls.length;

    // Activation succeeded; the spend leg was interrupted. The account is now
    // ACTIVE and the spend nonce is still unconsumed.
    adapterMock.isActivated.mockResolvedValue(true);
    adapterMock.sponsoredWithdrawSolV4.mockResolvedValue("sig-spend-resumed");
    const retry = await service.withdraw(IDENTITY_ID, firstActionDto);
    expect(retry.signature).toBe("sig-spend-resumed");
    expect(retry.activation).toEqual({ mode: "svm-fallback-2step" });
    expect(state.hash).toBe(boundHash);
    expect(adapterMock.sponsoredActivatePlusWithdrawSolV4).toHaveBeenCalledTimes(compositeCalls);
    expect(adapterMock.activateV4).toHaveBeenCalledTimes(activateCalls);
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(spendCalls + 1);
  });

  it("N7/stale-nonce: identical bound replay after landing returns+attaches the original signature before stale-nonce rejection", async () => {
    const { service, gate, security } = setup();
    const state = installStatefulGate(gate);
    useRealIdempotency(service, security);
    gate.markBroadcast.mockRejectedValueOnce(new Error("db write failed"));
    const first = await service.withdraw(IDENTITY_ID, agentDto);
    expect(first.signature).toBe("sig-sponsor-sol");
    const sends = adapterMock.sponsoredWithdrawSolV4.mock.calls.length;
    const boundHash = state.hash;
    // Spend landed → chain nonce advanced; attachment was lost.
    adapterMock.getNonce.mockResolvedValue(8n);
    adapterMock.getNonceOf.mockResolvedValue(8n);
    const replay = await service.withdraw(IDENTITY_ID, agentDto);
    expect(replay.signature).toBe("sig-sponsor-sol");
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(sends);
    expect(gate.markBroadcast).toHaveBeenCalledTimes(2);
    expect(gate.markBroadcast).toHaveBeenLastCalledWith(
      expect.objectContaining({ chainTxHash: "sig-sponsor-sol", signedOperationRef: "solana:sig-sponsor-sol" }),
    );
    expect(state.hash).toBe(boundHash);

    // Genuinely different operation on the same bound claim is still rejected.
    const different = await service
      .withdraw(IDENTITY_ID, { ...agentDto, expiry: 1_000_350 })
      .catch((e: unknown) => e);
    expect(different).toBeInstanceOf(ConflictException);
    expect((different as ConflictException).getResponse()).toMatchObject({ reason: "claim_bound" });
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(sends);
  });

  it("N7: a landed first-action spend replays and attaches the original signature while active", async () => {
    adapterMock.isActivated.mockResolvedValue(false);
    adapterMock.getNonce.mockResolvedValue(0n);
    adapterMock.getNonceOf.mockResolvedValue(0n);
    adapterMock.sponsoredActivatePlusWithdrawSolV4.mockReset();
    adapterMock.sponsoredActivatePlusWithdrawSolV4.mockResolvedValue("sig-composite-landed");
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    useRealIdempotency(service, security);
    gate.markBroadcast.mockRejectedValueOnce(new Error("db write failed"));
    const first = await service.withdraw(IDENTITY_ID, firstActionDto);
    expect(first.signature).toBe("sig-composite-landed");
    const compositeCalls = adapterMock.sponsoredActivatePlusWithdrawSolV4.mock.calls.length;

    // Composite landed (activation + spend), attachment was lost, nonce advanced.
    adapterMock.isActivated.mockResolvedValue(true);
    adapterMock.getNonce.mockResolvedValue(1n);
    adapterMock.getNonceOf.mockResolvedValue(1n);
    const replay = await service.withdraw(IDENTITY_ID, firstActionDto);
    expect(replay.signature).toBe("sig-composite-landed");
    expect(adapterMock.sponsoredActivatePlusWithdrawSolV4).toHaveBeenCalledTimes(compositeCalls);
    expect(adapterMock.activateV4).not.toHaveBeenCalled();
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    expect(gate.markBroadcast).toHaveBeenCalledTimes(2);
    expect(gate.markBroadcast).toHaveBeenLastCalledWith(
      expect.objectContaining({ chainTxHash: "sig-composite-landed", signedOperationRef: "solana:sig-composite-landed" }),
    );
  });

  it("N8: concurrent identical withdrawals broadcast exactly once under an exclusive send lease (active)", async () => {
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    useRealIdempotency(service, security);
    let release!: (sig: string) => void;
    const pending = new Promise<string>((resolve) => {
      release = resolve;
    });
    adapterMock.sponsoredWithdrawSolV4.mockImplementation(() => pending);
    const settle = (p: Promise<{ signature: string }>) =>
      p.then(
        (v) => ({ ok: true as const, v }),
        (e: unknown) => ({ ok: false as const, e }),
      );
    const p1 = settle(service.withdraw(IDENTITY_ID, agentDto));
    const p2 = settle(service.withdraw(IDENTITY_ID, agentDto));
    for (let i = 0; i < 50 && adapterMock.sponsoredWithdrawSolV4.mock.calls.length === 0; i++) {
      await Promise.resolve();
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
    release("sig-race");
    const outcomes = await Promise.all([p1, p2]);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.find((o) => o.ok)).toMatchObject({ ok: true, v: { signature: "sig-race" } });
    const rejected = outcomes.find((o) => !o.ok) as { ok: false; e: unknown };
    expect(rejected.e).toBeInstanceOf(ServiceUnavailableException);
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
  });

  it("N8: concurrent identical first-action withdrawals broadcast exactly once under a send lease", async () => {
    adapterMock.isActivated.mockResolvedValue(false);
    adapterMock.getNonce.mockResolvedValue(0n);
    adapterMock.getNonceOf.mockResolvedValue(0n);
    adapterMock.sponsoredActivatePlusWithdrawSolV4.mockReset();
    let release!: (sig: string) => void;
    const pending = new Promise<string>((resolve) => {
      release = resolve;
    });
    adapterMock.sponsoredActivatePlusWithdrawSolV4.mockImplementation(() => pending);
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    useRealIdempotency(service, security);
    const settle = (p: Promise<{ signature: string }>) =>
      p.then(
        (v) => ({ ok: true as const, v }),
        (e: unknown) => ({ ok: false as const, e }),
      );
    const p1 = settle(service.withdraw(IDENTITY_ID, firstActionDto));
    const p2 = settle(service.withdraw(IDENTITY_ID, firstActionDto));
    for (let i = 0; i < 50 && adapterMock.sponsoredActivatePlusWithdrawSolV4.mock.calls.length === 0; i++) {
      await Promise.resolve();
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(adapterMock.sponsoredActivatePlusWithdrawSolV4).toHaveBeenCalledTimes(1);
    release("sig-first-race");
    const outcomes = await Promise.all([p1, p2]);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.find((o) => o.ok)).toMatchObject({ ok: true, v: { signature: "sig-first-race" } });
    const rejected = outcomes.find((o) => !o.ok) as { ok: false; e: unknown };
    expect(rejected.e).toBeInstanceOf(ServiceUnavailableException);
    expect(adapterMock.sponsoredActivatePlusWithdrawSolV4).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    expect(adapterMock.activateV4).not.toHaveBeenCalled();
  });

  it("N8-A: live sender beyond TTL is not duplicated; B parks and old owner cannot overwrite", async () => {
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    let releaseA!: (sig: string) => void;
    const pending = new Promise<string>((resolve) => {
      releaseA = resolve;
    });
    const sender = jest.fn(() => pending);
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockImplementation(sender);
    const a = service.withdraw(IDENTITY_ID, agentDto).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    const row = await waitForRow(relayerPrisma);
    // Lease deadline passes / is stolen while A's send is still alive.
    row.sendLeaseToken = "dead-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    const bErr = await service.withdraw(IDENTITY_ID, agentDto).catch((e: unknown) => e);
    expect(bErr).toBeInstanceOf(ServiceUnavailableException);
    expect(sender).toHaveBeenCalledTimes(1);
    releaseA("sig-A-only");
    const aOut = await a;
    expect(aOut.ok).toBe(false);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(row.signature).toBeNull();
    expect(row.status).toBe("parked-unreconciled");
  });

  it("N8-B: delayed creator (active) does not broadcast after another sender records a pending signature", async () => {
    const { service, gate, security } = setup();
    installStatefulGate(gate);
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
    const sender = jest.fn(async () => "sig-B-pending");
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockImplementation(sender);
    (adapterMock.waitForConfirmation as jest.Mock).mockResolvedValue("pending");
    const a = service.withdraw(IDENTITY_ID, agentDto);
    for (let i = 0; i < 100 && relayerPrisma.rows.size === 0; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    const b = await service.withdraw(IDENTITY_ID, agentDto);
    expect(b.signature).toBe("sig-B-pending");
    expect(sender).toHaveBeenCalledTimes(1);
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.signature).toBe("sig-B-pending");
    releaseA();
    const aOut = await a;
    expect(aOut.signature).toBe("sig-B-pending");
    expect(sender).toHaveBeenCalledTimes(1);
    expect(row.signature).toBe("sig-B-pending");
  });

  it("N8-B: delayed creator (first-action) does not broadcast after another sender records a signature", async () => {
    adapterMock.isActivated.mockResolvedValue(false);
    adapterMock.getNonce.mockResolvedValue(0n);
    adapterMock.getNonceOf.mockResolvedValue(0n);
    adapterMock.sponsoredActivatePlusWithdrawSolV4.mockReset();
    const { service, gate, security } = setup();
    installStatefulGate(gate);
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
    const sender = jest.fn(async () => "sig-first-B");
    (adapterMock.sponsoredActivatePlusWithdrawSolV4 as jest.Mock).mockImplementation(sender);
    const a = service.withdraw(IDENTITY_ID, firstActionDto);
    for (let i = 0; i < 100 && relayerPrisma.rows.size === 0; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    const b = await service.withdraw(IDENTITY_ID, firstActionDto);
    expect(b.signature).toBe("sig-first-B");
    expect(sender).toHaveBeenCalledTimes(1);
    const row = [...relayerPrisma.rows.values()][0];
    releaseA();
    const aOut = await a;
    expect(aOut.signature).toBe("sig-first-B");
    expect(sender).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    expect(row.signature).toBe("sig-first-B");
  });

  it("N8-A: persisted signed identity is recovered by identical raw bytes (no new envelope)", async () => {
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    let releaseA!: (sig: string) => void;
    const pending = new Promise<string>((resolve) => {
      releaseA = resolve;
    });
    const sender = jest.fn(async (...args: unknown[]) => {
      const hookArg = args[args.length - 1] as { beforeSend?: (p: { signature: string; raw: string }) => Promise<void> };
      await hookArg?.beforeSend?.({ signature: "sig-prepared", raw: "cmF3" });
      return pending;
    });
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockImplementation(sender);
    (adapterMock.parseTransaction as jest.Mock).mockImplementation(async (sig: string) =>
      sig === "sig-prepared" ? null : { signature: sig, fee: 5000 },
    );
    (adapterMock.sendRawTransaction as jest.Mock).mockResolvedValueOnce("sig-prepared");
    adapterMock.waitForConfirmation.mockResolvedValue("confirmed");
    const a = service.withdraw(IDENTITY_ID, agentDto).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    const row = await waitForRow(relayerPrisma);
    for (let i = 0; i < 100 && !row.preparedSignature; i++) await new Promise((r) => setTimeout(r, 0));
    expect(row.preparedSignature).toBe("sig-prepared");
    row.sendLeaseToken = "dead-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    const b = await service.withdraw(IDENTITY_ID, agentDto);
    expect(b.signature).toBe("sig-prepared");
    expect(sender).toHaveBeenCalledTimes(1);
    expect(adapterMock.sendRawTransaction).toHaveBeenCalledWith("cmF3");
    releaseA("sig-prepared");
    await a;
    expect(sender).toHaveBeenCalledTimes(1);
  });

  it("N9: unrelated history and another op consuming the nonce never attach a signature", async () => {
    const { service, gate, security } = setup();
    const state = installStatefulGate(gate);
    useRealIdempotency(service, security);
    adapterMock.sponsoredWithdrawSolV4.mockRejectedValue(new Error("interrupted-before-spend"));
    await expect(service.withdraw(IDENTITY_ID, agentDto)).rejects.toThrow("interrupted-before-spend");
    // A different operation consumed the nonce; newest history row is an unrelated incoming transfer.
    adapterMock.getNonce.mockResolvedValue(8n);
    adapterMock.getNonceOf.mockResolvedValue(8n);
    (adapterMock.getHistory as jest.Mock).mockResolvedValue([{ signature: "sig-incoming", err: null }]);
    (adapterMock.parseTransaction as jest.Mock).mockResolvedValue({ signature: "sig-incoming", err: null, fee: 5000 });
    const err = await service.withdraw(IDENTITY_ID, agentDto).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(adapterMock.getHistory).not.toHaveBeenCalled();
    expect(state.chainTxHash).toBeNull();
    expect(gate.markBroadcast).not.toHaveBeenCalled();
  });

  it("N9: original spend outside history window is unknown unless exact persisted identity confirms", async () => {
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    const sender = jest.fn(async (...args: unknown[]) => {
      const hookArg = args[args.length - 1] as { beforeSend?: (p: { signature: string; raw: string }) => Promise<void> };
      await hookArg?.beforeSend?.({ signature: "sig-original", raw: "cmF3" });
      throw new Error("revert simulated");
    });
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockImplementationOnce(sender);
    await expect(service.withdraw(IDENTITY_ID, agentDto)).rejects.toThrow("revert simulated");
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.preparedSignature).toBe("sig-original");
    adapterMock.getNonce.mockResolvedValue(8n);
    adapterMock.getNonceOf.mockResolvedValue(8n);
    adapterMock.getHistory.mockResolvedValue([]);
    (adapterMock.parseTransaction as jest.Mock).mockImplementation(async (sig: string) =>
      sig === "sig-original" ? { signature: "sig-original", err: null, fee: 5000 } : null,
    );
    const replay = await service.withdraw(IDENTITY_ID, agentDto);
    expect(replay.signature).toBe("sig-original");
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
    expect(gate.markBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({ chainTxHash: "sig-original", signedOperationRef: "solana:sig-original" }),
    );
    expect(row.signature).toBe("sig-original");
    expect(row.status).toBe("resolved-landed");
  });

  it("N9: no persisted identity + consumed nonce yields unattributed 503 without attaching", async () => {
    const { service, gate, security } = setup();
    const state = installStatefulGate(gate);
    useRealIdempotency(service, security);
    adapterMock.sponsoredWithdrawSolV4.mockRejectedValue(new Error("interrupted-before-spend"));
    await expect(service.withdraw(IDENTITY_ID, agentDto)).rejects.toThrow("interrupted-before-spend");
    adapterMock.getNonce.mockResolvedValue(8n);
    adapterMock.getNonceOf.mockResolvedValue(8n);
    (adapterMock.getHistory as jest.Mock).mockResolvedValue([{ signature: "sig-incoming", err: null }]);
    (adapterMock.parseTransaction as jest.Mock).mockResolvedValue({ signature: "sig-incoming", err: null, fee: 5000 });
    const err = await service.withdraw(IDENTITY_ID, agentDto).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(adapterMock.getHistory).not.toHaveBeenCalled();
    expect(state.chainTxHash).toBeNull();
  });

  function resetFirstActionAdapter() {
    adapterMock.isActivated.mockResolvedValue(false);
    adapterMock.getNonce.mockResolvedValue(0n);
    adapterMock.getNonceOf.mockResolvedValue(0n);
    (adapterMock.sponsoredActivatePlusWithdrawSolV4 as jest.Mock).mockReset();
    (adapterMock.sponsoredActivatePlusWithdrawSolV4 as jest.Mock).mockRejectedValue(
      new Error("TxTooLarge: composite exceeds packet ceiling"),
    );
    (adapterMock.activateV4 as jest.Mock).mockImplementation(async (...args: unknown[]) => {
      const hooks = args[9] as
        | { beforeSend?: (p: { signature: string; raw: string }) => Promise<void> }
        | undefined;
      await hooks?.beforeSend?.({ signature: "sig-activate", raw: "cmF3LWFjdGl2YXRl" });
      return "sig-activate";
    });
    (adapterMock.parseTransaction as jest.Mock).mockImplementation(async (sig: string) => ({
      signature: sig,
      err: null,
      fee: 5000,
    }));
    adapterMock.waitForConfirmation.mockResolvedValue("confirmed");
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockResolvedValue("sig-spend-sol");
  }

  it("N10: old owner resuming before activation construction cannot broadcast after takeover", async () => {
    resetFirstActionAdapter();
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockResolvedValue("sig-spend-B");
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    const realIdem = (service as unknown as { idempotency: RelayerIdempotencyService }).idempotency;
    const realMark = realIdem.markActivationStarted.bind(realIdem);
    let releaseA!: () => void;
    const paused = new Promise<void>((r) => {
      releaseA = r;
    });
    let firstMark = true;
    jest.spyOn(realIdem, "markActivationStarted").mockImplementation(async (...args) => {
      if (firstMark) {
        firstMark = false;
        await paused;
      }
      return realMark(...args);
    });
    const a = service.withdraw(IDENTITY_ID, firstActionDto).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    const row = await waitForRow(relayerPrisma);
    for (let i = 0; i < 200 && !(row.broadcastStartedAt === null && row.sendLeaseToken !== null); i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    // A's lease expires while it is suspended before entering the activation leg.
    row.sendLeaseToken = "dead-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    const b = await service.withdraw(IDENTITY_ID, firstActionDto);
    expect(b.signature).toBe("sig-spend-B");
    expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
    releaseA();
    const aOut = await a;
    expect(aOut.ok).toBe(false);
    expect((aOut as { ok: false; e: unknown }).e).toBeInstanceOf(ServiceUnavailableException);
    expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
    expect(row.activationPreparedSignature).toBe("sig-activate");
    expect(row.preparedSignature).toBeNull();
  });

  it("N10: takeover while activation is being constructed parks and blocks the old owner's send", async () => {
    resetFirstActionAdapter();
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    let releaseConstruction!: () => void;
    const construction = new Promise<void>((r) => {
      releaseConstruction = r;
    });
    let activationSendAttempted = false;
    (adapterMock.activateV4 as jest.Mock).mockImplementation(async (...args: unknown[]) => {
      const hooks = args[9] as
        | { beforeSend?: (p: { signature: string; raw: string }) => Promise<void> }
        | undefined;
      await construction;
      await hooks?.beforeSend?.({ signature: "sig-activate", raw: "cmF3LWFjdGl2YXRl" });
      activationSendAttempted = true;
      return "sig-activate";
    });
    const a = service.withdraw(IDENTITY_ID, firstActionDto).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    const row = await waitForRow(relayerPrisma);
    for (let i = 0; i < 200 && !row.activationStartedAt; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(row.activationStartedAt).not.toBeNull();
    expect(row.activationPreparedSignature).toBeNull();
    row.sendLeaseToken = "dead-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    const bErr = await service.withdraw(IDENTITY_ID, firstActionDto).catch((e: unknown) => e);
    expect(bErr).toBeInstanceOf(ServiceUnavailableException);
    expect(row.status).toBe("parked-unreconciled");
    expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    releaseConstruction();
    const aOut = await a;
    expect(aOut.ok).toBe(false);
    expect((aOut as { ok: false; e: unknown }).e).toBeInstanceOf(ServiceUnavailableException);
    expect(activationSendAttempted).toBe(false);
    expect(row.activationPreparedSignature).toBeNull();
  });

  it("N10: live activation RPC beyond TTL keeps lease exclusivity and no competing activation", async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date("2026-12-20T12:00:00Z"));
      resetFirstActionAdapter();
      const { service, gate, security } = setup();
      installStatefulGate(gate);
      const relayerPrisma = useRealIdempotency(service, security);
      let releaseActivation!: (sig: string) => void;
      const pending = new Promise<string>((r) => {
        releaseActivation = r;
      });
      (adapterMock.activateV4 as jest.Mock).mockImplementation(async (...args: unknown[]) => {
        const hooks = args[9] as
          | { beforeSend?: (p: { signature: string; raw: string }) => Promise<void> }
          | undefined;
        await hooks?.beforeSend?.({ signature: "sig-activate", raw: "cmF3LWFjdGl2YXRl" });
        return pending;
      });
      const a = service.withdraw(IDENTITY_ID, firstActionDto).then(
        (v) => ({ ok: true as const, v }),
        (e: unknown) => ({ ok: false as const, e }),
      );
      let row = [...relayerPrisma.rows.values()][0];
      for (let i = 0; i < 500 && !row?.activationPreparedSignature; i++) {
        await Promise.resolve();
        row = [...relayerPrisma.rows.values()][0];
      }
      expect(row.activationPreparedSignature).toBe("sig-activate");
      await jest.advanceTimersByTimeAsync(125_000);
      const bErr = await service.withdraw(IDENTITY_ID, firstActionDto).catch((e: unknown) => e);
      expect(bErr).toBeInstanceOf(ServiceUnavailableException);
      expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
      expect(row.sendLeaseToken).not.toBeNull();
      releaseActivation("sig-activate");
      const aOut = await a;
      expect(aOut.ok).toBe(true);
      if (aOut.ok) expect(aOut.v.signature).toBe("sig-spend-sol");
      expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
      expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it("N10: restart after ambiguous activation recovers identical bytes and never treats activation as deposit", async () => {
    resetFirstActionAdapter();
    (adapterMock.activateV4 as jest.Mock).mockImplementationOnce(async (...args: unknown[]) => {
      const hooks = args[9] as
        | { beforeSend?: (p: { signature: string; raw: string }) => Promise<void> }
        | undefined;
      await hooks?.beforeSend?.({ signature: "sig-activate", raw: "cmF3LWFjdGl2YXRl" });
      throw new Error("rpc timeout after submit");
    });
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    await expect(service.withdraw(IDENTITY_ID, firstActionDto)).rejects.toThrow("rpc timeout after submit");
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.activationPreparedSignature).toBe("sig-activate");
    expect(row.activationPreparedRaw).toBe("cmF3LWFjdGl2YXRl");
    expect(row.preparedSignature).toBeNull();
    expect(row.signature).toBeNull();
    expect(gate.markBroadcast).not.toHaveBeenCalled();
    (adapterMock.parseTransaction as jest.Mock).mockImplementation(async (sig: string) =>
      sig === "sig-activate" ? null : { signature: sig, err: null, fee: 5000 },
    );
    (adapterMock.sendRawTransaction as jest.Mock).mockResolvedValue("sig-activate");
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockResolvedValue("sig-spend-after");
    const retry = await service.withdraw(IDENTITY_ID, firstActionDto);
    expect(retry.signature).toBe("sig-spend-after");
    expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
    expect(adapterMock.sendRawTransaction).toHaveBeenCalledWith("cmF3LWFjdGl2YXRl");
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
    expect(gate.markBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({ chainTxHash: "sig-spend-after", signedOperationRef: "solana:sig-spend-after" }),
    );
    expect(gate.markBroadcast).not.toHaveBeenCalledWith(
      expect.objectContaining({ chainTxHash: "sig-activate" }),
    );
  });

  it("N10: ambiguous activation outcome parks without a second activation envelope", async () => {
    resetFirstActionAdapter();
    (adapterMock.activateV4 as jest.Mock).mockImplementationOnce(async (...args: unknown[]) => {
      const hooks = args[9] as
        | { beforeSend?: (p: { signature: string; raw: string }) => Promise<void> }
        | undefined;
      await hooks?.beforeSend?.({ signature: "sig-activate", raw: "cmF3LWFjdGl2YXRl" });
      throw new Error("rpc timeout after submit");
    });
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    await expect(service.withdraw(IDENTITY_ID, firstActionDto)).rejects.toThrow("rpc timeout after submit");
    const row = [...relayerPrisma.rows.values()][0];
    (adapterMock.parseTransaction as jest.Mock).mockRejectedValue(new Error("rpc down"));
    const err = await service.withdraw(IDENTITY_ID, firstActionDto).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(row.status).toBe("parked-unreconciled");
    expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    expect(relayerPrisma.rows.size).toBe(1);
  });

  it("N10: spend is not attempted until activation is proven landed", async () => {
    resetFirstActionAdapter();
    (adapterMock.waitForConfirmation as unknown as jest.Mock).mockResolvedValueOnce("pending");
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    await expect(service.withdraw(IDENTITY_ID, firstActionDto)).rejects.toThrow("Activation is still confirming");
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.activationPreparedSignature).toBe("sig-activate");
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    // Retry: exact activation signature now observed landed -> spend proceeds.
    const retry = await service.withdraw(IDENTITY_ID, firstActionDto);
    expect(retry.signature).toBe("sig-spend-sol");
    expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
  });

  it("N10: normal fallback persists the activation identity before send, then spends; activation is not deposit provenance", async () => {
    resetFirstActionAdapter();
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    let persistedBeforeSend = false;
    (adapterMock.activateV4 as jest.Mock).mockImplementation(async (...args: unknown[]) => {
      const hooks = args[9] as
        | { beforeSend?: (p: { signature: string; raw: string }) => Promise<void> }
        | undefined;
      await hooks?.beforeSend?.({ signature: "sig-activate", raw: "cmF3LWFjdGl2YXRl" });
      persistedBeforeSend = [...relayerPrisma.rows.values()][0]?.activationPreparedSignature === "sig-activate";
      return "sig-activate";
    });
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockResolvedValue("sig-spend-sol");
    const res = await service.withdraw(IDENTITY_ID, firstActionDto);
    expect(res.signature).toBe("sig-spend-sol");
    expect(res.activation).toEqual({ mode: "svm-fallback-2step" });
    expect(persistedBeforeSend).toBe(true);
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.activationPreparedSignature).toBe("sig-activate");
    expect(row.preparedSignature).toBeNull();
    expect(row.signature).toBe("sig-spend-sol");
    expect(gate.markBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({ chainTxHash: "sig-spend-sol", signedOperationRef: "solana:sig-spend-sol" }),
    );
    expect(gate.markBroadcast).not.toHaveBeenCalledWith(
      expect.objectContaining({ chainTxHash: "sig-activate" }),
    );
  });

  it("N11: legacy pre-upgrade first-action slot after lease expiry parks with no activation or spend", async () => {
    resetFirstActionAdapter();
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    (adapterMock.sponsoredActivatePlusWithdrawSolV4 as jest.Mock).mockRejectedValueOnce(
      new Error("revert simulated"),
    );
    await expect(service.withdraw(IDENTITY_ID, firstActionDto)).rejects.toThrow("revert simulated");
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.sendProtocol).toBe(2);
    row.sendProtocol = null;
    row.sendLeaseToken = "old-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    const err = await service.withdraw(IDENTITY_ID, firstActionDto).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(row.status).toBe("parked-unreconciled");
    expect(adapterMock.activateV4).not.toHaveBeenCalled();
    expect(adapterMock.sponsoredActivatePlusWithdrawSolV4).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
  });

  it("N10: failed activation records terminal failure without storing activation as funding identity", async () => {
    resetFirstActionAdapter();
    (adapterMock.waitForConfirmation as unknown as jest.Mock).mockResolvedValueOnce("failed");
    const { service, gate, security } = setup();
    installStatefulGate(gate);
    const relayerPrisma = useRealIdempotency(service, security);
    await expect(service.withdraw(IDENTITY_ID, firstActionDto)).rejects.toThrow(
      "Activation transaction failed on chain",
    );
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.status).toBe("failed");
    expect(row.signature).toBeNull();
    expect(row.preparedSignature).toBeNull();
    expect(row.activationPreparedSignature).toBe("sig-activate");
    const err = await service.withdraw(IDENTITY_ID, firstActionDto).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(adapterMock.activateV4).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawSolV4).not.toHaveBeenCalled();
    expect(gate.markBroadcast).not.toHaveBeenCalled();
  });

  it("N11: legacy pre-upgrade slot after lease expiry parks with no new envelope", async () => {
    const { service, security } = setup();
    const relayerPrisma = useRealIdempotency(service, security);
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockRejectedValueOnce(new Error("revert simulated"));
    await expect(service.withdraw(IDENTITY_ID, base)).rejects.toThrow("revert simulated");
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.sendProtocol).toBe(2);
    expect(row.preparedSignature).toBeNull();
    // Migration-shaped pre-upgrade row: sendProtocol NULL, expired lease.
    row.sendProtocol = null;
    row.sendLeaseToken = "old-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    const fresh = jest.fn(async () => "sig-new-envelope");
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockImplementation(fresh);
    const err = await service.withdraw(IDENTITY_ID, base).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(fresh).not.toHaveBeenCalled();
    expect(row.status).toBe("parked-unreconciled");
    expect(row.signature).toBeNull();
  });

  it("N11: legacy slot with an exact persisted prepared identity still recovers identically", async () => {
    const { service, security } = setup();
    const relayerPrisma = useRealIdempotency(service, security);
    const sender = jest.fn(async (...args: unknown[]) => {
      const hooks = args[args.length - 1] as {
        beforeSend?: (p: { signature: string; raw: string }) => Promise<void>;
      };
      await hooks?.beforeSend?.({ signature: "sig-legacy-prep", raw: "cmF3" });
      throw new Error("revert simulated");
    });
    (adapterMock.sponsoredWithdrawSolV4 as jest.Mock).mockImplementationOnce(sender);
    await expect(service.withdraw(IDENTITY_ID, base)).rejects.toThrow("revert simulated");
    const row = [...relayerPrisma.rows.values()][0];
    expect(row.preparedSignature).toBe("sig-legacy-prep");
    row.sendProtocol = null;
    row.sendLeaseToken = "old-owner";
    row.sendLeaseUntil = new Date(Date.now() - 1000);
    (adapterMock.parseTransaction as jest.Mock).mockImplementation(async (sig: string) =>
      sig === "sig-legacy-prep" ? { signature: "sig-legacy-prep", err: null, fee: 5000 } : null,
    );
    const res = await service.withdraw(IDENTITY_ID, base);
    expect(res.signature).toBe("sig-legacy-prep");
    expect(res.status).toBe("confirmed");
    expect(sender).toHaveBeenCalledTimes(1);
    expect(adapterMock.sponsoredWithdrawSolV4).toHaveBeenCalledTimes(1);
    expect(row.status).toBe("resolved-landed");
  });
});
