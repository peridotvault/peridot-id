import { AGENT_PAYMENT_CHAIN_EXPIRY_MARGIN_SECONDS } from "@peridotvault/pid-types";
import {
  evaluateAgentPaymentDispatch,
  baseUnitsString,
  type DispatchPolicyInput,
} from "../../../../../src/shared/agent-payment-dispatch";
import { AgentPaymentDispatchGate } from "../../../../../src/modules/money/services/agent-payments/agent-payment-dispatch.gate";

// Relative to wall clock: the gate precheck evaluates against Date.now().
const NOW = new Date();
const DIGEST = "a".repeat(64);

function basePolicy(overrides: Record<string, any> = {}): DispatchPolicyInput {
  const plan: Record<string, unknown> = {
    intentId: "intent-1",
    digest: DIGEST,
    provider: "mock",
    providerVersion: "1.0.0",
    simulated: false,
    sourceChain: "eip155:56",
    sourceAsset: "eip155:56/slip44:60",
    sourceAmount: "1000",
    destinationChain: "eip155:56",
    destinationAsset: "eip155:56/slip44:60",
    destinationAmount: "900",
    destinationMinAmount: "900",
    feeAsset: "eip155:56/slip44:60",
    feeAmount: "100",
    maxFeeAmount: "100",
    depositAddress: "0x" + "d".repeat(40),
    refundAddress: "0x" + "a".repeat(40),
    recipient: "0x" + "b".repeat(40),
    privacyMode: "public",
    expiresAt: new Date(NOW.getTime() + 300_000).toISOString(),
    ...(overrides.plan ?? {}),
  };
  const intent: Record<string, unknown> = {
    id: "intent-1",
    pid: "ifal@pid",
    clientId: "claude",
    grantId: "grant-1",
    resource: "https://api.peridot.id/mcp",
    status: "approved",
    version: 3,
    approvalDigest: DIGEST,
    fundingPlan: plan,
    sourceAccountId: "acct-1",
    sourceAddress: "0x" + "a".repeat(40),
    sourceChain: "eip155:56",
    sourceAsset: "eip155:56/slip44:60",
    destinationChain: "eip155:56",
    destinationAsset: "eip155:56/slip44:60",
    provider: "mock",
    providerVersion: "1.0.0",
    quoteExpiresAt: new Date(NOW.getTime() + 300_000),
    expiresAt: new Date(NOW.getTime() + 600_000),
    executionExpiresAt: new Date(NOW.getTime() + 300_000),
    dispatchClaimId: null,
    depositAddress: "0x" + "d".repeat(40),
    ...(overrides.intent ?? {}),
  };
  return {
    intent: intent as any,
    identityStatus: "active",
    grant: {
      id: "grant-1",
      pid: "ifal@pid",
      clientId: "claude",
      resource: "https://api.peridot.id/mcp",
      scopes: ["wallet:read", "payments:request"],
      accountIds: ["acct-1"],
      status: "active",
    },
    source: {
      id: "acct-1",
      pid: "ifal@pid",
      status: "active",
      address: "0x" + "a".repeat(40),
      accountType: "smart_account",
      chain: { namespace: "eip155", reference: "56", isActive: true },
    },
    now: NOW,
    mockExecutionEnabled: false,
    providerSimulated: false,
    providerCaps: {
      chains: ["eip155:56"],
      assets: ["eip155:56/slip44:60"],
    },
    expected: { mode: "claim", version: 3, digest: DIGEST },
    ...overrides,
  };
}

describe("agent-payment shared pre-dispatch policy", () => {
  it("accepts a live approved intent and exposes the frozen plan/deadline", () => {
    const result = evaluateAgentPaymentDispatch(basePolicy());
    expect(result.ok).toBe(true);
    expect(result.deadlineMs).toBe(NOW.getTime() + 300_000);
    expect(result.plan?.digest).toBe(DIGEST);
  });

  it("enforces active identity, live grant scope/source selection and owned active source", () => {
    expect(evaluateAgentPaymentDispatch(basePolicy({ identityStatus: "inactive" })).error).toMatchObject({
      code: "capability_error",
      reason: "identity_inactive",
    });
    expect(evaluateAgentPaymentDispatch(basePolicy({ grant: null })).error).toMatchObject({
      reason: "grant_unavailable",
    });
    const grant = basePolicy().grant as NonNullable<DispatchPolicyInput["grant"]>;
    for (const mutated of [
      { ...grant, status: "revoked" },
      { ...grant, scopes: ["wallet:read", "payments:read"] },
      { ...grant, accountIds: [] },
    ]) {
      expect(evaluateAgentPaymentDispatch(basePolicy({ grant: mutated })).error).toMatchObject({
        code: "capability_error",
        reason: "grant_unavailable",
      });
    }
    expect(evaluateAgentPaymentDispatch(basePolicy({ source: null })).error).toMatchObject({
      reason: "source_unavailable",
    });
    const source = basePolicy().source as NonNullable<DispatchPolicyInput["source"]>;
    expect(evaluateAgentPaymentDispatch(basePolicy({ source: { ...source, status: "inactive" } })).error).toMatchObject({
      reason: "source_unavailable",
    });
    expect(
      evaluateAgentPaymentDispatch(basePolicy({ source: { ...source, chain: { ...source.chain, isActive: false } } })).error,
    ).toMatchObject({ reason: "source_chain_inactive" });
    expect(
      evaluateAgentPaymentDispatch(basePolicy({ source: { ...source, chain: { ...source.chain, reference: "1" } } })).error,
    ).toMatchObject({ reason: "source_chain_mismatch" });
    expect(evaluateAgentPaymentDispatch(basePolicy({ providerCaps: { chains: ["eip155:1"], assets: [] } })).error).toMatchObject({
      reason: "unsupported_chain",
    });
    expect(
      evaluateAgentPaymentDispatch(basePolicy({ providerCaps: { chains: ["eip155:56"], assets: ["eip155:56/erc20:0x0"] } })).error,
    ).toMatchObject({ reason: "unsupported_asset" });
  });

  it("refuses simulated providers unless mock execution is explicitly enabled", () => {
    expect(evaluateAgentPaymentDispatch(basePolicy({ providerSimulated: true })).error).toMatchObject({
      code: "capability_error",
      reason: "simulated_provider",
    });
    const simulatedPlan = basePolicy();
    (simulatedPlan.intent as { fundingPlan: { simulated: boolean } }).fundingPlan.simulated = true;
    expect(evaluateAgentPaymentDispatch(simulatedPlan).error).toMatchObject({
      code: "capability_error",
      reason: "simulated_provider",
    });
    expect(
      evaluateAgentPaymentDispatch(basePolicy({ providerSimulated: true, mockExecutionEnabled: true })).ok,
    ).toBe(true);
  });

  it("rejects stale digest/version, claimed dispatch, expiry and insufficient deadline margin", () => {
    expect(evaluateAgentPaymentDispatch(basePolicy({ expected: { mode: "claim", version: 2 } })).error).toMatchObject({
      reason: "stale_version",
    });
    expect(
      evaluateAgentPaymentDispatch(basePolicy({ expected: { mode: "claim", version: 3, digest: "b".repeat(64) } })).error,
    ).toMatchObject({ reason: "digest_mismatch" });
    expect(
      evaluateAgentPaymentDispatch(basePolicy({ intent: { ...basePolicy().intent, dispatchClaimId: "claim-1" } })).error,
    ).toMatchObject({ reason: "already_dispatched" });
    expect(
      evaluateAgentPaymentDispatch(
        basePolicy({
          intent: { ...basePolicy().intent, expiresAt: new Date(NOW.getTime() - 1000) },
        }),
      ).error,
    ).toMatchObject({ reason: "expired" });
    // Inside the safety margin the operation needs fresh review.
    const nearDeadline = new Date(NOW.getTime() + (AGENT_PAYMENT_CHAIN_EXPIRY_MARGIN_SECONDS - 5) * 1000).toISOString();
    const plan = { ...basePolicy().intent.fundingPlan as Record<string, unknown>, expiresAt: nearDeadline };
    const near = basePolicy({
      intent: {
        ...basePolicy().intent,
        fundingPlan: plan,
        expiresAt: new Date(NOW.getTime() + 60_000),
        executionExpiresAt: new Date(NOW.getTime() + 60_000),
        quoteExpiresAt: new Date(NOW.getTime() + 60_000),
      },
    });
    expect(evaluateAgentPaymentDispatch(near).error).toMatchObject({
      code: "conflict",
      reason: "fresh_review_required",
    });
  });

  it("recheck requires the matching claimed-in-progress state", () => {
    const claimedIntent = {
      ...basePolicy().intent,
      status: "submitting",
      dispatchClaimId: "claim-1",
    };
    expect(
      evaluateAgentPaymentDispatch(
        basePolicy({ intent: claimedIntent, expected: { mode: "recheck", claimId: "claim-1" } }),
      ).ok,
    ).toBe(true);
    expect(
      evaluateAgentPaymentDispatch(
        basePolicy({ intent: claimedIntent, expected: { mode: "recheck", claimId: "other" } }),
      ).error,
    ).toMatchObject({ reason: "already_dispatched" });
  });

  it("keeps Decimal base-unit conversion exact above 2^63-1", () => {
    expect(baseUnitsString({ toFixed: (_digits: number) => "10000000000000000000000000" })).toBe(
      "10000000000000000000000000",
    );
  });
});

describe("AgentPaymentDispatchGate wrapper", () => {
  function provider(simulated: boolean) {
    return {
      name: "p",
      version: "1",
      capabilities: () => ({
        name: "p",
        version: "1",
        simulated,
        chains: ["eip155:56"],
        assets: ["eip155:56/slip44:60"],
        privacyModes: ["public"],
        minAmount: "1",
        maxAmount: "1000000",
        quoteTtlMs: 60000,
      }),
      quote: async () => {
        throw new Error("unused");
      },
      prepareFunding: async () => {
        throw new Error("unused");
      },
      getStatus: async () => {
        throw new Error("unused");
      },
    };
  }

  function makeGate(providerSimulated: boolean, mockExecution: string | null = "false") {
    const policyInput = basePolicy();
    let current: any = policyInput.intent;
    const repo = {
      loadDispatchContext: jest.fn(async () => ({
        intent: current,
        policy: { ...policyInput, intent: current, expected: undefined, now: undefined },
      })),
      claimDispatchWithPolicy: jest.fn(async (args: { expectedVersion: number; dispatchClaimId: string }) => {
        current = {
          ...(policyInput.intent as any),
          status: "submitting",
          version: args.expectedVersion + 1,
          dispatchClaimId: args.dispatchClaimId,
        };
        return {
          intent: current,
          attempt: { id: "att-1", intentId: current.id, attemptNo: 1, kind: "dispatch", dispatchClaimId: args.dispatchClaimId, status: "claimed" },
        };
      }),
      completeDispatchClaim: jest.fn(async () => {
        current = { ...current, status: "submitted" };
        return { intent: current, attempt: { id: "att-1" } };
      }),
    };
    const values: Record<string, string> = {};
    if (mockExecution !== null) values.PID_AGENT_PAYMENTS_MOCK_EXECUTION = mockExecution;
    const config = { get: jest.fn((key: string, def?: string) => values[key] ?? def) };
    const gate = new AgentPaymentDispatchGate(repo as any, provider(providerSimulated) as any, config as any);
    return { gate, repo };
  }

  it("prechecks live state and provider simulation, claims atomically and maps recheck/markBroadcast", async () => {
    const live = makeGate(false);
    const checked = await live.gate.precheck({ pid: "ifal@pid", intentId: "intent-1", version: 3, digest: DIGEST });
    expect(checked.plan.digest).toBe(DIGEST);
    expect(checked.deadlineMs).toBe(NOW.getTime() + 300_000);

    const simulated = makeGate(true, "false");
    await expect(
      simulated.gate.precheck({ pid: "ifal@pid", intentId: "intent-1", version: 3 }),
    ).rejects.toMatchObject({ code: "capability_error", reason: "simulated_provider" });
    expect(simulated.repo.claimDispatchWithPolicy).not.toHaveBeenCalled();

    // M5: with the env key absent the default is off, so simulated providers are refused.
    const defaultOff = makeGate(true, null);
    await expect(
      defaultOff.gate.precheck({ pid: "ifal@pid", intentId: "intent-1", version: 3 }),
    ).rejects.toMatchObject({ code: "capability_error", reason: "simulated_provider" });
    expect(defaultOff.repo.claimDispatchWithPolicy).not.toHaveBeenCalled();

    const claimed = await live.gate.claim({
      pid: "ifal@pid",
      intentId: "intent-1",
      expectedVersion: 3,
      expectedDigest: DIGEST,
    });
    expect(claimed.claimId).toBeTruthy();
    expect(claimed.intent.version).toBe(4);
    expect(live.repo.claimDispatchWithPolicy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "intent-1",
        pid: "ifal@pid",
        expectedVersion: 3,
        expectedDigest: DIGEST,
            mockExecutionEnabled: false,
        providerSimulated: false,
      }),
    );
    const rechecked = await live.gate.recheck({ pid: "ifal@pid", intentId: "intent-1", claimId: claimed.claimId });
    expect(rechecked.plan.digest).toBe(DIGEST);
    await expect(live.gate.markBroadcast({
      pid: "ifal@pid",
      intentId: "intent-1",
      claimId: claimed.claimId,
      expectedVersion: 4,
      chainTxHash: "0x" + "a".repeat(64),
      signedOperationRef: "evm:56:" + "a".repeat(64),
    })).resolves.toMatchObject({ intent: { status: "submitted" } });
    // chainExpiryBound subtracts the shared safety margin.
    expect(live.gate.chainExpiryBound(NOW.getTime() + 300_000)).toBe(
      Math.floor((NOW.getTime() + 300_000) / 1000) - AGENT_PAYMENT_CHAIN_EXPIRY_MARGIN_SECONDS,
    );
  });
});
