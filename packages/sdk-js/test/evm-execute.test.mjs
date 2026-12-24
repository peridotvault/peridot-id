// EVM smart-account owner execute (agent-payment funding): fee quote gate,
// V4 passkey-signed payload binding and plan-bound submit body.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Peridot, FeeApprovalDeniedError } from "../dist/esm/index.js";
import { buildExecuteV4Payload, fromHex, keccak256, toHex } from "@peridotvault/pid-core/dist/evm";

const ACCOUNT = "0x883c7FcF54967D2Fc3F769E44Cd78f74560909D6";
const TOKEN = "0x55d398326f99059ff775485246999027b3197955";
const DEPOSIT = "0x2222222222222222222222222222222222222222";
const FEE_RECIPIENT = "0x4444444444444444444444444444444444444444";
const DATA = "0xa9059cbb" + "00".repeat(24) + DEPOSIT.slice(2) + (1000000).toString(16).padStart(64, "0");

function quote(overrides = {}) {
  return {
    networkFee: "100000000000000",
    platformFee: "50000000000000",
    serviceFee: "50000000000000",
    feePolicyVersion: 2,
    totalFee: "150000000000000",
    maxTotalFee: "150000000000000",
    chainTime: 1_000_000_000,
    protocolFeeBps: 5000,
    quoteId: "q_evm_1",
    quotedAt: new Date(1_000_000_000 * 1000).toISOString(),
    expiresAt: new Date(1_000_000_300 * 1000).toISOString(),
    suggestedMaxTotalFee: "150000000000000",
    chainMinBaseUnits: "0",
    networkFeeWei: "100000000000000",
    serviceFeeWei: "50000000000000",
    totalFeeWei: "150000000000000",
    maxTotalFeeWei: "150000000000000",
    nonce: "7",
    smartAccountAddress: ACCOUNT,
    chainId: "97",
    chain: { namespace: "eip155", reference: "97" },
    feeRecipient: FEE_RECIPIENT,
    ...overrides,
  };
}

function fakeSigner(events) {
  const challenges = [];
  return {
    challenges,
    signer: {
      async sign(challenge) {
        events?.push("sign");
        challenges.push(challenge);
        const signature = new Uint8Array(64);
        signature.fill(0x11, 0, 32);
        signature.fill(0x22, 32);
        return {
          credentialId: "cred-1",
          signature,
          authenticatorData: new Uint8Array(37).fill(0x33),
          clientDataJSON: new TextEncoder().encode("{}"),
        };
      },
    },
  };
}

function captureFetch(handler) {
  const calls = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: String(url), method: init?.method, body });
    const out = await handler(String(url), body, calls);
    return new Response(JSON.stringify(out.body), {
      status: out.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = saved;
    },
  };
}

test("evmExecute quotes, gates on onQuote, runs the claim check BEFORE signing, signs the bound V4 payload and submits", async () => {
  const order = [];
  const { signer, challenges } = fakeSigner(order);
  const cap = captureFetch((url) => {
    if (url.endsWith("/dispatch/check")) {
      order.push("check");
      return { body: { ok: true } };
    }
    if (url.endsWith("/execute/quote")) return { body: quote() };
    if (url.endsWith("/execute")) {
      return {
        body: {
          txHash: "0x" + "ab".repeat(32),
          status: "confirmed",
          networkFeeWei: "100000000000000",
          protocolFeeWei: "50000000000000",
        },
      };
    }
    return { status: 404, body: { message: "unexpected" } };
  });
  try {
    const peridot = Peridot({ baseUrl: "http://localhost:3301", passkeySigner: signer });
    const seen = [];
    const res = await peridot.wallet.evmExecute(
      {
        chainReference: "97",
        to: TOKEN,
        value: "0",
        data: DATA,
        agentPaymentIntentId: "intent-1",
        agentPaymentVersion: 4,
        agentPaymentClaimId: "claim-1",
        agentPaymentExpiresAt: new Date((1_000_000_000 + 400) * 1000).toISOString(),
      },
      {
        onQuote: async (q) => {
          seen.push(q);
          return true;
        },
      },
    );
    assert.equal(res.txHash, "0x" + "ab".repeat(32));
    assert.equal(seen.length, 1);
    assert.equal(seen[0].totalFee, "150000000000000");
    // quote → claim-bound live check → signer → submit
    assert.deepEqual(order, ["check", "sign"]);
    assert.equal(cap.calls[0].url, "http://localhost:3301/v1/account/evm/97/execute/quote");
    assert.equal(cap.calls[0].body.agentPaymentIntentId, "intent-1");
    assert.equal(cap.calls[0].body.agentPaymentVersion, 4);
    assert.equal(cap.calls[0].body.agentPaymentClaimId, "claim-1");
    assert.equal(cap.calls[1].url, "http://localhost:3301/v1/agent/payments/intent-1/dispatch/check");
    assert.deepEqual(cap.calls[1].body, { claimId: "claim-1" });

    const expected = buildExecuteV4Payload({
      chainId: 97n,
      account: ACCOUNT,
      nonce: 7n,
      target: TOKEN,
      value: 0n,
      dataHash: keccak256(fromHex(DATA)),
      deadline: 1_000_000_300,
      feePolicyVersion: 2,
      maxTotalFee: 150_000_000_000_000n,
      feeRecipient: FEE_RECIPIENT,
    });
    assert.equal(challenges.length, 1);
    assert.deepEqual(Array.from(challenges[0]), Array.from(expected));

    const submit = cap.calls[2];
    assert.equal(submit.url, "http://localhost:3301/v1/account/evm/97/execute");
    assert.equal(submit.body.agentPaymentClaimId, "claim-1");
    assert.equal(submit.body.to, TOKEN);
    assert.equal(submit.body.value, "0");
    assert.equal(submit.body.data, DATA);
    assert.equal(submit.body.deadline, 1_000_000_300);
    assert.equal(submit.body.feePolicyVersion, 2);
    assert.equal(submit.body.maxTotalFeeWei, "150000000000000");
    assert.equal(submit.body.quotedNetworkFeeWei, "100000000000000");
    assert.equal(submit.body.agentPaymentIntentId, "intent-1");
    assert.equal(submit.body.agentPaymentVersion, 4);
    assert.equal(submit.body.assertion.id, "cred-1");
    assert.equal(submit.body.assertion.r, "0x" + "11".repeat(32));
    assert.equal(submit.body.assertion.s, "0x" + "22".repeat(32));
    assert.equal(submit.body.assertion.authenticatorData, "0x" + "33".repeat(37));
  } finally {
    cap.restore();
  }
});

test("denied fee approval signs nothing and posts no execute", async () => {
  const { signer, challenges } = fakeSigner();
  const cap = captureFetch((url) => {
    if (url.endsWith("/dispatch/check")) return { body: { ok: true } };
    if (url.endsWith("/execute/quote")) return { body: quote() };
    return { body: {} };
  });
  try {
    const peridot = Peridot({ baseUrl: "http://localhost:3301", passkeySigner: signer });
    await assert.rejects(
      () =>
        peridot.wallet.evmExecute(
          { chainReference: "97", to: TOKEN, value: "0", data: DATA },
          { onQuote: async () => false },
        ),
      (e) => e instanceof FeeApprovalDeniedError,
    );
    assert.equal(challenges.length, 0);
    assert.equal(cap.calls.some((c) => c.url.endsWith("/execute")), false);
  } finally {
    cap.restore();
  }
});

test("mismatched quote chain and API errors fail closed before signing", async () => {
  const { signer, challenges } = fakeSigner();
  const cap = captureFetch((url) => {
    if (url.endsWith("/execute/quote")) {
      return { body: quote({ chain: { namespace: "eip155", reference: "56" } }) };
    }
    return { body: {} };
  });
  try {
    const peridot = Peridot({ baseUrl: "http://localhost:3301", passkeySigner: signer });
    await assert.rejects(
      () => peridot.wallet.evmExecute({ chainReference: "97", to: TOKEN, value: "0", data: DATA }),
      /does not match the selected EVM chain/,
    );
    assert.equal(challenges.length, 0);
  } finally {
    cap.restore();
  }

  const cap2 = captureFetch((url) => {
    if (url.endsWith("/execute/quote")) return { body: quote() };
    return {
      status: 422,
      body: { code: "capability_error", message: "Funding operation does not match the approved payment plan" },
    };
  });
  try {
    const peridot = Peridot({ baseUrl: "http://localhost:3301", passkeySigner: signer });
    await assert.rejects(
      () =>
        peridot.wallet.evmExecute({
          chainReference: "97",
          to: TOKEN,
          value: "0",
          data: DATA,
          agentPaymentIntentId: "intent-1",
          agentPaymentVersion: 4,
          agentPaymentClaimId: "claim-1",
          agentPaymentExpiresAt: new Date((1_000_000_000 + 400) * 1000).toISOString(),
        }),
      /does not match the approved payment plan/,
    );
  } finally {
    cap2.restore();
  }
});

test("clamps the EVM chain deadline to the payment deadline minus the safety margin", async () => {
  const { signer, challenges } = fakeSigner();
  const cap = captureFetch((url) => {
    if (url.endsWith("/dispatch/check")) return { body: { ok: true } };
    if (url.endsWith("/execute/quote")) return { body: quote() };
    return { body: { txHash: "0x" + "ab".repeat(32), status: "confirmed", networkFeeWei: "1", protocolFeeWei: "1" } };
  });
  try {
    const peridot = Peridot({ baseUrl: "http://localhost:3301", passkeySigner: signer });
    await peridot.wallet.evmExecute({
      chainReference: "97",
      to: TOKEN,
      value: "0",
      data: DATA,
      agentPaymentIntentId: "intent-1",
      agentPaymentVersion: 4,
      agentPaymentClaimId: "claim-1",
      agentPaymentExpiresAt: new Date((1_000_000_000 + 100) * 1000).toISOString(),
    });
    assert.equal(challenges.length, 1);
    // Signed deadline = min(chainTime + 300, paymentDeadline - 30) = chainTime + 70.
    const expected = buildExecuteV4Payload({
      chainId: 97n,
      account: ACCOUNT,
      nonce: 7n,
      target: TOKEN,
      value: 0n,
      dataHash: keccak256(fromHex(DATA)),
      deadline: 1_000_000_070,
      feePolicyVersion: 2,
      maxTotalFee: 150_000_000_000_000n,
      feeRecipient: FEE_RECIPIENT,
    });
    assert.deepEqual(Array.from(challenges[0]), Array.from(expected));
    assert.equal(cap.calls[2].body.deadline, 1_000_000_070);
  } finally {
    cap.restore();
  }
});

test("refuses to sign when the payment deadline leaves no safety margin", async () => {
  const { signer, challenges } = fakeSigner();
  const cap = captureFetch((url) => {
    if (url.endsWith("/dispatch/check")) return { body: { ok: true } };
    if (url.endsWith("/execute/quote")) return { body: quote() };
    return { body: {} };
  });
  try {
    const peridot = Peridot({ baseUrl: "http://localhost:3301", passkeySigner: signer });
    await assert.rejects(
      () =>
        peridot.wallet.evmExecute({
          chainReference: "97",
          to: TOKEN,
          value: "0",
          data: DATA,
          agentPaymentIntentId: "intent-1",
          agentPaymentVersion: 4,
          agentPaymentClaimId: "claim-1",
          agentPaymentExpiresAt: new Date((1_000_000_000 + 10) * 1000).toISOString(),
        }),
      /deadline is too close/i,
    );
    assert.equal(challenges.length, 0);
    assert.equal(cap.calls.some((c) => c.url.endsWith("/execute")), false);
  } finally {
    cap.restore();
  }
});

test("dispatch/check refusal blocks the passkey signer and submits nothing", async () => {
  const order = [];
  const { signer, challenges } = fakeSigner(order);
  const cap = captureFetch((url) => {
    if (url.endsWith("/dispatch/check")) {
      return { status: 422, body: { statusCode: 422, code: "capability_error", reason: "grant_unavailable", message: "Payment grant is no longer active or sufficient" } };
    }
    if (url.endsWith("/execute/quote")) return { body: quote() };
    return { body: {} };
  });
  try {
    const peridot = Peridot({ baseUrl: "http://localhost:3301", passkeySigner: signer });
    await assert.rejects(
      () =>
        peridot.wallet.evmExecute({
          chainReference: "97",
          to: TOKEN,
          value: "0",
          data: DATA,
          agentPaymentIntentId: "intent-1",
          agentPaymentVersion: 4,
          agentPaymentClaimId: "claim-1",
          agentPaymentExpiresAt: new Date((1_000_000_000 + 400) * 1000).toISOString(),
        }),
      (e) => e.code === "dispatch_check_refused" && /grant|no longer active/i.test(e.message),
    );
    assert.equal(challenges.length, 0);
    assert.equal(order.includes("sign"), false);
    assert.equal(cap.calls.some((c) => c.url.endsWith("/execute")), false);
  } finally {
    cap.restore();
  }
});

test("agent-bound evmExecute and withdraw refuse to sign without a pre-signature dispatch claim", async () => {
  const { signer } = fakeSigner();
  const cap = captureFetch(() => ({ status: 500, body: {} }));
  try {
    const peridot = Peridot({ baseUrl: "http://localhost:3301", passkeySigner: signer });
    await assert.rejects(
      () =>
        peridot.wallet.evmExecute({
          chainReference: "97",
          to: TOKEN,
          value: "0",
          data: DATA,
          agentPaymentIntentId: "intent-1",
          agentPaymentVersion: 4,
          agentPaymentExpiresAt: new Date((1_000_000_000 + 400) * 1000).toISOString(),
        }),
      /must be claimed before signing/i,
    );
    await assert.rejects(
      () =>
        peridot.wallet.withdraw({
          amount: "1000",
          asset: "SOL",
          to: "DeSt1111111111111111111111111111111111111",
          agentPaymentIntentId: "intent-1",
          agentPaymentVersion: 4,
          agentPaymentExpiresAt: new Date((1_000_000_000 + 400) * 1000).toISOString(),
        }),
      /must be claimed before signing/i,
    );
    assert.equal(cap.calls.length, 0);
  } finally {
    cap.restore();
  }
});
