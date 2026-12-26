import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import { AgentPaymentError } from "../../../../../src/shared/agent-payments";
import { McpService } from "../../../../../src/modules/identity/services/mcp/mcp.service";
import { MCP_TOOLS } from "../../../../../src/modules/identity/services/mcp/mcp-tools";
import type { McpAuth } from "../../../../../src/modules/identity/services/mcp/mcp-auth.types";

const CALLER = { pid: "ifal@pid", clientId: "claude", grantId: "grant-1" };
const AUTH: McpAuth = {
  pid: "ifal@pid",
  clientId: "claude",
  grantId: "grant-1",
  scopes: ["payments:request", "payments:read"],
  accountIds: [],
};

function rpc(method: string, params?: unknown, id: number = 1) {
  return { jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) };
}

const REQUEST_ARGS = {
  idempotencyKey: "idem-key-0001",
  sourceRef: "22222222-2222-4222-8222-222222222222",
  sourceChain: "eip155:56",
  sourceAsset: "eip155:56/slip44:60",
  amount: "1000000000000000000",
  amountMode: "exact_in",
  destinationChain: "eip155:56",
  destinationAsset: "eip155:56/slip44:60",
  recipient: "0x" + "b".repeat(40),
  purpose: "Pay for RPC credits",
  privacyMode: "basic",
  expiresInSeconds: "600",
};

function setup(overrides: { payments?: Record<string, jest.Mock> } = {}) {
  const payments = {
    requestPayment: jest.fn(async () => ({
      id: "pay-1",
      status: "pending_approval",
      version: 2,
      expiresAt: "2026-12-20T12:10:00.000Z",
      approvalUrl: "https://peridot.id/agent/payments/pay-1?env=mainnet",
      provider: "mock",
      providerVersion: "1.0.0",
      privacyMode: "basic",
    })),
    getPayment: jest.fn(async () => ({ id: "pay-1", status: "pending_approval", version: 2 })),
    listPayments: jest.fn(async () => ({ items: [], nextCursor: null })),
    getPaymentReceipt: jest.fn(async () => ({ id: "pay-1", status: "completed" })),
    ...overrides.payments,
  };
  const config = { get: jest.fn((_key: string, def?: unknown) => def) };
  const service = new McpService({} as PrismaService, payments as any, config as any);
  return { service, payments };
}

function toolContent(outcome: { body?: any }): any[] {
  return outcome.body.result.content as any[];
}

function toolText(outcome: { body?: any }): string {
  return toolContent(outcome)[0].text as string;
}

function toolError(outcome: { body?: any }): boolean {
  return outcome.body.result.isError === true;
}

describe("MCP agent payment tools", () => {
  it("declares exactly the four payment tools with scopes and no authority tools", () => {
    const paymentTools = MCP_TOOLS.filter(
      (t) => t.name.startsWith("peridot.request_payment") || t.name.includes("_payment"),
    );
    expect(paymentTools.map((t) => t.name)).toEqual([
      "peridot.request_payment",
      "peridot.get_payment",
      "peridot.list_payments",
      "peridot.get_payment_receipt",
    ]);
    const byName = new Map(MCP_TOOLS.map((t) => [t.name, t]));
    expect(byName.get("peridot.request_payment")?.scope).toBe("payments:request");
    expect(byName.get("peridot.request_payment")?.readOnly).toBe(false);
    for (const name of ["peridot.get_payment", "peridot.list_payments", "peridot.get_payment_receipt"]) {
      expect(byName.get(name)?.scope).toBe("payments:read");
      expect(byName.get(name)?.readOnly).toBe(true);
    }
    for (const tool of MCP_TOOLS) {
      expect(tool.name).not.toMatch(/approve|sign|execute|withdraw|delegate|call/i);
    }
  });

  it("requests a payment through the shared seam and returns only the review link", async () => {
    const { service, payments } = setup();
    const out = await service.handle(
      rpc("tools/call", { name: "peridot.request_payment", arguments: REQUEST_ARGS }),
      AUTH,
    );
    expect(toolError(out)).toBe(false);
    expect(payments.requestPayment).toHaveBeenCalledWith({ ...CALLER, scopes: AUTH.scopes }, {
      idempotencyKey: REQUEST_ARGS.idempotencyKey,
      sourceRef: REQUEST_ARGS.sourceRef,
      sourceChain: REQUEST_ARGS.sourceChain,
      sourceAsset: REQUEST_ARGS.sourceAsset,
      amount: REQUEST_ARGS.amount,
      amountMode: "exact_in",
      destinationChain: REQUEST_ARGS.destinationChain,
      destinationAsset: REQUEST_ARGS.destinationAsset,
      recipient: REQUEST_ARGS.recipient,
      purpose: REQUEST_ARGS.purpose,
      privacyMode: "basic",
      expiresInSeconds: 600,
    });
    const body = JSON.parse(toolText(out));
    expect(body.approvalUrl).toBe("https://peridot.id/agent/payments/pay-1?env=mainnet");
    expect(JSON.stringify(body)).not.toMatch(/privateKey|signature|access_token/i);
  });

  it("exposes an explicit clickable Approve now link for request_payment only", async () => {
    const { service } = setup();
    // resource_link is a 2025-06-18+ content type; negotiate that version.
    const out = await service.handle(
      rpc("tools/call", { name: "peridot.request_payment", arguments: REQUEST_ARGS }),
      AUTH,
      "2025-06-18",
    );
    expect(toolError(out)).toBe(false);
    const content = toolContent(out);
    const url = "https://peridot.id/agent/payments/pay-1?env=mainnet";
    // Backwards-compatible machine-readable JSON stays at content[0].
    expect(JSON.parse(content[0].text).approvalUrl).toBe(url);
    const linkText = content.find((c) => c.type === "text" && c.text === `[Approve now](${url})`);
    expect(linkText).toBeDefined();
    const resourceLink = content.find((c) => c.type === "resource_link");
    expect(resourceLink).toMatchObject({
      type: "resource_link",
      uri: url,
      name: "Approve now",
      title: "Approve now",
    });

    const status = await service.handle(
      rpc("tools/call", { name: "peridot.get_payment", arguments: { id: "00000000-0000-4000-8000-000000000000" } }),
      AUTH,
    );
    expect(toolError(status)).toBe(false);
    expect(toolContent(status)).toHaveLength(1);
    expect(JSON.stringify(toolContent(status))).not.toContain("Approve now");

    // Older protocol versions (and the 2025-03-26 default) keep only the markdown link.
    for (const version of [undefined, "2025-03-26"]) {
      const legacy = await service.handle(
        rpc("tools/call", { name: "peridot.request_payment", arguments: REQUEST_ARGS }),
        AUTH,
        version,
      );
      const legacyContent = toolContent(legacy);
      expect(legacyContent.some((c) => c.type === "text" && c.text === `[Approve now](${url})`)).toBe(true);
      expect(legacyContent.some((c) => c.type === "resource_link")).toBe(false);
    }
  });

  it("never emits the approval action on errors, denied scopes, invalid args or non-http URLs", async () => {
    const failed = setup({
      payments: {
        requestPayment: jest.fn(async () => {
          throw new AgentPaymentError("not_found", "Payment rejected");
        }),
      },
    });
    const errored = await failed.service.handle(
      rpc("tools/call", { name: "peridot.request_payment", arguments: REQUEST_ARGS }),
      AUTH,
    );
    expect(toolError(errored)).toBe(true);
    expect(toolContent(errored)).toHaveLength(1);
    expect(JSON.stringify(toolContent(errored))).not.toMatch(/Approve now|resource_link/);

    const { service } = setup();
    for (const outcome of [
      await service.handle(
        rpc("tools/call", { name: "peridot.request_payment", arguments: REQUEST_ARGS }),
        { ...AUTH, scopes: ["payments:read"] },
      ),
      await service.handle(
        rpc("tools/call", { name: "peridot.request_payment", arguments: { ...REQUEST_ARGS, amount: "1.5" } }),
        AUTH,
      ),
    ]) {
      expect(toolError(outcome)).toBe(true);
      expect(toolContent(outcome)).toHaveLength(1);
      expect(JSON.stringify(toolContent(outcome))).not.toMatch(/Approve now|resource_link/);
    }

    const settled = setup({
      payments: {
        requestPayment: jest.fn(async () => ({
          id: "pay-1",
          status: "approved",
          version: 3,
          expiresAt: "2026-12-20T12:10:00.000Z",
          approvalUrl: "https://peridot.id/agent/payments/pay-1?env=mainnet",
          provider: "mock",
          providerVersion: "1.0.0",
          privacyMode: "basic",
        })),
      },
    });
    const settledOutcome = await settled.service.handle(
      rpc("tools/call", { name: "peridot.request_payment", arguments: REQUEST_ARGS }),
      AUTH,
    );
    expect(toolError(settledOutcome)).toBe(false);
    expect(toolContent(settledOutcome)).toHaveLength(1);
    expect(JSON.stringify(toolContent(settledOutcome))).not.toMatch(/Approve now|resource_link/);

    for (const badUrl of ["javascript:alert(1)", "http://", "not-a-url"]) {
      const bad = setup({
        payments: {
          requestPayment: jest.fn(async () => ({
            id: "pay-1",
            status: "pending_approval",
            version: 2,
            expiresAt: "2026-12-20T12:10:00.000Z",
            approvalUrl: badUrl,
            provider: "mock",
            providerVersion: "1.0.0",
            privacyMode: "basic",
          })),
        },
      });
      const outcome = await bad.service.handle(
        rpc("tools/call", { name: "peridot.request_payment", arguments: REQUEST_ARGS }),
        AUTH,
      );
      expect(toolError(outcome)).toBe(false);
      expect(toolContent(outcome)).toHaveLength(1);
      expect(JSON.stringify(toolContent(outcome))).not.toMatch(/Approve now|resource_link/);
    }
  });

  it("instructs ChatGPT to present Approve now and never treat chat text as approval", async () => {
    const { service } = setup();
    const init = await service.handle(rpc("initialize", { protocolVersion: "2025-06-18" }), AUTH);
    const instructions = (init.body as any).result.instructions as string;
    expect(instructions).toContain("Approve now");
    expect(instructions).toMatch(/never treat chat text/i);
    expect(instructions).toContain("peridot.get_payment");
    expect(instructions).toMatch(/never.*approve, sign or move funds/i);

    const requestTool = MCP_TOOLS.find((t) => t.name === "peridot.request_payment")!;
    expect(requestTool.description).toContain("Approve now");
    expect(requestTool.description).toMatch(/clickable/i);
    expect(requestTool.description).toContain("peridot.get_payment");
    expect(requestTool.description).toMatch(/never treat chat text/i);
    expect(requestTool.readOnly).toBe(false);
    expect(requestTool.scope).toBe("payments:request");
  });

  it("requires the matching scope per tool (narrower rights enforced)", async () => {
    const { service, payments } = setup();
    const deniedRequest = await service.handle(
      rpc("tools/call", { name: "peridot.request_payment", arguments: REQUEST_ARGS }),
      { ...AUTH, scopes: ["payments:read"] },
    );
    expect(toolError(deniedRequest)).toBe(true);
    expect(payments.requestPayment).not.toHaveBeenCalled();

    const deniedRead = await service.handle(
      rpc("tools/call", { name: "peridot.get_payment", arguments: { id: "00000000-0000-4000-8000-000000000000" } }),
      { ...AUTH, scopes: ["payments:request"] },
    );
    expect(toolError(deniedRead)).toBe(true);
    expect(payments.getPayment).not.toHaveBeenCalled();

    const allowedRead = await service.handle(
      rpc("tools/call", { name: "peridot.get_payment", arguments: { id: "00000000-0000-4000-8000-000000000000" } }),
      { ...AUTH, scopes: ["payments:read"] },
    );
    expect(toolError(allowedRead)).toBe(false);
    expect(payments.getPayment).toHaveBeenCalledWith(
      { ...CALLER, scopes: ["payments:read"] },
      "00000000-0000-4000-8000-000000000000",
    );
  });

  it("validates bounded tool arguments before calling the seam", async () => {
    const { service, payments } = setup();
    const badAmount = await service.handle(
      rpc("tools/call", { name: "peridot.request_payment", arguments: { ...REQUEST_ARGS, amount: "1.5" } }),
      AUTH,
    );
    expect(toolError(badAmount)).toBe(true);
    const missing = await service.handle(
      rpc("tools/call", { name: "peridot.request_payment", arguments: { ...REQUEST_ARGS, recipient: undefined } }),
      AUTH,
    );
    expect(toolError(missing)).toBe(true);
    const extra = await service.handle(
      rpc("tools/call", { name: "peridot.request_payment", arguments: { ...REQUEST_ARGS, refundAddress: "0x" } }),
      AUTH,
    );
    expect(toolError(extra)).toBe(true);
    expect(payments.requestPayment).not.toHaveBeenCalled();
  });

  it("calls list/receipt tools with the bound caller and parsed bounds", async () => {
    const { service, payments } = setup();
    await service.handle(
      rpc("tools/call", {
        name: "peridot.list_payments",
        arguments: { cursor: "00000000-0000-4000-8000-000000000000", limit: "10" },
      }),
      AUTH,
    );
    expect(payments.listPayments).toHaveBeenCalledWith(
      { ...CALLER, scopes: AUTH.scopes },
      "00000000-0000-4000-8000-000000000000",
      10,
    );
    const receipt = await service.handle(
      rpc("tools/call", {
        name: "peridot.get_payment_receipt",
        arguments: { id: "00000000-0000-4000-8000-000000000000" },
      }),
      AUTH,
    );
    expect(payments.getPaymentReceipt).toHaveBeenCalledWith(
      { ...CALLER, scopes: AUTH.scopes },
      "00000000-0000-4000-8000-000000000000",
    );
    expect(toolError(receipt)).toBe(false);
  });

  it("returns nested privacy disclosure on get payment and receipt results", async () => {
    const PAYMENT_ID = "00000000-0000-4000-8000-000000000000";
    const disclosure = {
      hides: ["Requested confidential swap execution on the provider's private shard."],
      leaks: ["Source-chain deposit and destination-chain payout remain public."],
      trust: ["The provider's private shard infrastructure."],
      notes: "Based on provider documentation.",
      basis: "documented",
    };
    const { service } = setup({
      payments: {
        getPayment: jest.fn(async () => ({
          id: "pay-1",
          status: "pending_approval",
          version: 2,
          quote: { privacyMode: "basic", privacyDisclosure: disclosure },
        })),
        getPaymentReceipt: jest.fn(async () => ({
          id: "pay-1",
          status: "completed",
          privacyDisclosure: disclosure,
        })),
      },
    });
    const payment = await service.handle(
      rpc("tools/call", { name: "peridot.get_payment", arguments: { id: PAYMENT_ID } }),
      AUTH,
    );
    expect(toolError(payment)).toBe(false);
    expect(JSON.parse(toolText(payment)).quote.privacyDisclosure).toEqual(disclosure);

    const receipt = await service.handle(
      rpc("tools/call", { name: "peridot.get_payment_receipt", arguments: { id: PAYMENT_ID } }),
      AUTH,
    );
    expect(toolError(receipt)).toBe(false);
    expect(JSON.parse(toolText(receipt)).privacyDisclosure).toEqual(disclosure);
  });

  it("surfaces structured non-disclosing errors and hides unexpected failures", async () => {
    const notFound = jest.fn(async () => {
      throw new AgentPaymentError("not_found", "Payment not found");
    });
    const { service } = setup({ payments: { getPayment: notFound } });
    const out = await service.handle(
      rpc("tools/call", { name: "peridot.get_payment", arguments: { id: "00000000-0000-4000-8000-000000000000" } }),
      AUTH,
    );
    expect(toolError(out)).toBe(true);
    expect(JSON.parse(toolText(out))).toEqual({
      error: { code: "not_found", message: "Payment not found" },
    });

    const leaked = jest.fn(async () => {
      throw new Error("db down internal detail");
    });
    const second = setup({ payments: { listPayments: leaked } });
    const hidden = await second.service.handle(
      rpc("tools/call", { name: "peridot.list_payments", arguments: {} }),
      AUTH,
    );
    expect(toolError(hidden)).toBe(true);
    expect(toolText(hidden)).not.toContain("db down");
  });
});
