import { HttpException } from "@nestjs/common";
import { AgentLinkService } from "../../../../../src/modules/identity/services/agent/agent-link.service";
import { PrismaService } from "../../../../../src/shared/db/prisma.service";
import type { McpAuth } from "../../../../../src/modules/identity/api/mcp/mcp-auth.guard";
import { McpService } from "../../../../../src/modules/identity/services/mcp/mcp.service";

const AUTH: McpAuth = {
  pid: "ifal@pid",
  grantId: "grant-1",
  clientId: "claude",
  scopes: ["wallet:read", "agent:link"],
  accountIds: [],
};

function setup() {
  const prisma = {
    profile: { findUnique: jest.fn(async () => ({ displayName: "Ifal" })) },
    identityCredential: { findMany: jest.fn(async () => [{ provider: "google" }]) },
  };
  const links = {
    list: jest.fn(async () => [{ id: "link-1", reportedName: "ifal.ai", status: "proof_verified" }]),
    start: jest.fn(async () => ({ challengeId: "ch-1", typedData: {} })),
    finish: jest.fn(async () => ({ id: "link-1", status: "proof_verified" })),
  };
  const service = new McpService(prisma as unknown as PrismaService, links as unknown as AgentLinkService);
  return { service, prisma, links };
}

function rpc(method: string, params?: unknown, id: string | number | null = 1): Record<string, unknown> {
  return { jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) };
}

describe("McpService", () => {
  it("accepts notifications with an empty 202", async () => {
    const { service } = setup();
    await expect(service.handle({ jsonrpc: "2.0", method: "notifications/initialized" }, AUTH)).resolves.toEqual({
      status: 202,
    });
  });

  it("rejects batches", async () => {
    const { service } = setup();
    const out = await service.handle([rpc("ping")], AUTH);
    expect((out.body as any).error.code).toBe(-32600);
  });

  it("negotiates a supported protocol version and refuses others", async () => {
    const { service } = setup();
    const ok = await service.handle(rpc("initialize", { protocolVersion: "2025-06-18" }), AUTH);
    expect((ok.body as any).result.protocolVersion).toBe("2025-06-18");
    const bad = await service.handle(rpc("initialize", { protocolVersion: "1999-01-01" }), AUTH);
    expect((bad.body as any).error.code).toBe(-32602);
  });

  it("lists only read-only, scoped tools", async () => {
    const { service } = setup();
    const out = await service.handle(rpc("tools/list"), AUTH);
    const tools = (out.body as any).result.tools as Array<Record<string, any>>;
    expect(tools.map((t) => t.name)).toEqual([
      "peridot.get_identity",
      "agent_id.link_start",
      "agent_id.link_finish",
    ]);
    expect(tools[0].annotations.readOnlyHint).toBe(true);
    expect(tools.every((t) => t.inputSchema.additionalProperties === false)).toBe(true);
  });

  it("refuses a tool the grant did not consent to", async () => {
    const { service, links } = setup();
    const out = await service.handle(
      rpc("tools/call", { name: "agent_id.link_start", arguments: { reportedName: "a", holderAddress: "0x" + "1".repeat(40) } }),
      { ...AUTH, scopes: ["wallet:read"] },
    );
    expect((out.body as any).result.isError).toBe(true);
    expect(links.start).not.toHaveBeenCalled();
  });

  it("rejects unknown arguments instead of passing them through", async () => {
    const { service, links } = setup();
    const out = await service.handle(
      rpc("tools/call", {
        name: "agent_id.link_start",
        arguments: { reportedName: "a", holderAddress: "0x" + "1".repeat(40), extra: "x" },
      }),
      AUTH,
    );
    expect((out.body as any).result.isError).toBe(true);
    expect(links.start).not.toHaveBeenCalled();
  });

  it("returns the identity with bounded lists and no email", async () => {
    const { service } = setup();
    const out = await service.handle(rpc("tools/call", { name: "peridot.get_identity", arguments: {} }), AUTH);
    const text = JSON.parse((out.body as any).result.content[0].text);
    expect(text).toMatchObject({ pid: "ifal@pid", displayName: "Ifal", providers: ["google"] });
    expect(text.agentLinks).toHaveLength(1);
  });

  it("surfaces deliberate tool failures and hides unexpected ones", async () => {
    const { service, links } = setup();
    links.start.mockRejectedValueOnce(new HttpException("Agent ID holder status is not verified", 409));
    const known = await service.handle(
      rpc("tools/call", { name: "agent_id.link_start", arguments: { reportedName: "a", holderAddress: "0x" + "1".repeat(40) } }),
      AUTH,
    );
    expect((known.body as any).result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Agent ID holder status is not verified" }],
    });

    links.start.mockRejectedValueOnce(new Error("rpc down"));
    const unknown = await service.handle(
      rpc("tools/call", { name: "agent_id.link_start", arguments: { reportedName: "a", holderAddress: "0x" + "1".repeat(40) } }),
      AUTH,
    );
    expect((unknown.body as any).result.content[0].text).not.toContain("rpc down");
  });
});
