// `/mcp` JSON-RPC dispatch + tool execution (apps/docs/insight.mdx).
//
// Hand-rolled on purpose: the SDK transport would be a second protocol
// implementation to keep in step with `apps/mcp/src/protocol.rs`, while the
// surface here is four methods and one JSON response per POST. Stateless JSON
// mode only — no SSE, no sessions, batches rejected.
//
// A tool's declared scope is checked per call. The token says what the owner
// consented to; the grant is the live truth; neither replaces the check.
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { resolveServiceUrls } from "../../../../shared/app-config";
import { PrismaService } from "../../../../shared/db/prisma.service";
import {
  AGENT_PAYMENTS_PORT,
  AgentPaymentError,
  type AgentPaymentsPort,
} from "../../../../shared/agent-payments";
import { WALLET_PORTFOLIO_PORT, type WalletPortfolioPort } from "../../../../shared/portfolio";
import { pidNetwork } from "../../../../shared/network";
import type { McpAuth } from "./mcp-auth.types";
import { MCP_TOOLS, ToolInputError, validateToolArgs, type McpTool } from "./mcp-tools";

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ["2025-03-26", "2025-06-18", "2025-11-25"] as const;
export const LATEST_MCP_PROTOCOL_VERSION =
  SUPPORTED_MCP_PROTOCOL_VERSIONS[SUPPORTED_MCP_PROTOCOL_VERSIONS.length - 1];
/** Streamable HTTP without an MCP-Protocol-Version header assumes 2025-03-26. */
export const DEFAULT_MCP_PROTOCOL_VERSION = "2025-03-26";
/** `resource_link` content blocks were introduced in 2025-06-18. */
const RESOURCE_LINK_MIN_VERSION = "2025-06-18";
const SERVER_INFO = { name: "peridot-mcp", version: "0.1.0" };
const INSTRUCTIONS =
  "PeridotID wallet access for this identity. Read your identity, wallet balances (peridot.get_portfolio) and Asset Classification research; recommend tokens and link the user to the wallet to review a rebalance plan. When peridot.request_payment returns status pending_approval, present its 'Approve now' link to the user immediately as a clickable link or button; the payment stays pending until the user reviews and approves it in PeridotID. Never treat chat text (such as 'approved' or 'yes') as approval. After the user returns, call peridot.get_payment to check the status before continuing; for non-pending replay statuses, report the returned status. Nothing here can approve, sign or move funds.";
const APPROVE_LINK_LABEL = "Approve now";

/**
 * ChatGPT renders an explicit clickable "Approve now" action for a
 * request_payment result, using only the server-generated approvalUrl. Only
 * http(s) URLs are emitted; errors and other tools never carry the action.
 */
function approveLinkContent(result: unknown, protocolVersion: string): Record<string, unknown>[] {
  if (!result || typeof result !== "object") return [];
  if ((result as { status?: unknown }).status !== "pending_approval") return [];
  const raw = (result as { approvalUrl?: unknown }).approvalUrl;
  if (typeof raw !== "string") return [];
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return [];
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return [];
  const href = url.toString();
  const content: Record<string, unknown>[] = [{ type: "text", text: `[${APPROVE_LINK_LABEL}](${href})` }];
  if (protocolVersion >= RESOURCE_LINK_MIN_VERSION) {
    content.push({
      type: "resource_link",
      uri: href,
      name: APPROVE_LINK_LABEL,
      title: APPROVE_LINK_LABEL,
      description:
        "Review and approve this payment in PeridotID. The payment stays pending until the user approves and signs in the wallet; chat replies never approve it.",
      mimeType: "text/html",
    });
  }
  return content;
}

export interface McpOutcome {
  status: number;
  /** Undefined for 202/204 — the transport sends an empty body. */
  body?: unknown;
}

type RpcId = string | number | null;

@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(AGENT_PAYMENTS_PORT) private readonly payments: AgentPaymentsPort,
    private readonly config: ConfigService,
    @Optional() @Inject(WALLET_PORTFOLIO_PORT) private readonly portfolio?: WalletPortfolioPort,
  ) {}

  async handle(
    raw: unknown,
    auth: McpAuth,
    protocolVersion: string = DEFAULT_MCP_PROTOCOL_VERSION,
  ): Promise<McpOutcome> {
    if (Array.isArray(raw)) return this.error(null, -32600, "Invalid Request", "batch_not_supported");
    if (!raw || typeof raw !== "object") return this.error(null, -32600, "Invalid Request");
    const msg = raw as Record<string, unknown>;
    const method = msg.method;

    // Only no-id notifications (method present) are answered 202. Every message
    // carrying an `id` gets a JSON-RPC response, including malformed ones.
    if (!("id" in msg)) {
      if (typeof method !== "string") return this.error(null, -32600, "Invalid Request", "method");
      return { status: 202 };
    }
    const id = msg.id as RpcId;
    if (!(typeof id === "string" || typeof id === "number" || id === null)) {
      return this.error(null, -32600, "Invalid Request", "id");
    }
    if (typeof method !== "string") return this.error(id, -32600, "Invalid Request", "method");
    const params = msg.params;
    switch (method) {
      case "initialize":
        return this.initialize(id, params);
      case "ping":
        return { status: 200, body: { jsonrpc: "2.0", id, result: {} } };
      case "tools/list":
        return { status: 200, body: { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS.map(toolEntry) } } };
      case "tools/call":
        return this.call(id, params, auth, protocolVersion);
      default:
        return this.error(id, -32601, "Method not found", method);
    }
  }

  private initialize(id: RpcId, params: unknown): McpOutcome {
    const version = (params as { protocolVersion?: unknown } | null)?.protocolVersion;
    if (typeof version !== "string") return this.error(id, -32602, "Invalid params", "protocolVersion");
    // MCP lifecycle: an unsupported requested version is negotiated down to a
    // version we support; the client decides whether to continue.
    const negotiated = (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version)
      ? version
      : LATEST_MCP_PROTOCOL_VERSION;
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiated,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        },
      },
    };
  }

  private async call(id: RpcId, params: unknown, auth: McpAuth, protocolVersion: string): Promise<McpOutcome> {
    const input = params as { name?: unknown; arguments?: unknown } | null;
    const tool = MCP_TOOLS.find((t) => t.name === input?.name);
    if (!tool) return this.error(id, -32602, "Invalid params", "name");
    if (!auth.scopes.includes(tool.scope)) {
      return this.toolResult(id, `This grant does not carry the ${tool.scope} scope`, true);
    }
    let args: Record<string, string>;
    try {
      args = validateToolArgs(tool, input?.arguments);
    } catch (err) {
      if (err instanceof ToolInputError) return this.toolResult(id, err.message, true);
      throw err;
    }
    try {
      const result = await this.run(tool, args, auth);
      const extra = tool.name === "peridot.request_payment" ? approveLinkContent(result, protocolVersion) : [];
      return this.toolResult(id, JSON.stringify(result), false, extra);
    } catch (err) {
      if (err instanceof AgentPaymentError) {
        return this.toolResult(
          id,
          JSON.stringify({
            error: {
              code: err.code,
              message: err.message,
              ...(err.reason ? { reason: err.reason } : {}),
            },
          }),
          true,
        );
      }
      // Anything unexpected is logged and answered generically so an internal
      // error can't leak.
      this.logger.warn(`tool ${tool.name} failed: ${(err as Error)?.message ?? "unknown"}`);
      return this.toolResult(id, "The tool could not complete this request", true);
    }
  }

  private run(tool: McpTool, args: Record<string, string>, auth: McpAuth): Promise<unknown> {
    switch (tool.name) {
      case "peridot.get_identity":
        return this.identity(auth.pid);
      case "peridot.get_portfolio":
        return this.getPortfolio(auth.pid);
      case "peridot.get_class_recommendations":
        return this.classRecommendations(args);
      case "peridot.get_risk_profile":
        return this.getRiskProfile(auth.pid);
      case "peridot.set_risk_profile":
        return this.setRiskProfile(auth.pid, args);
      case "peridot.get_rebalance_preferences":
        return this.getRebalance(auth.pid);
      case "peridot.set_rebalance_preferences":
        return this.setRebalance(auth.pid, args);
      case "peridot.request_payment":
        return this.requestPayment(auth, args);
      case "peridot.get_payment":
        return this.payments.getPayment(this.caller(auth), args.id);
      case "peridot.list_payments":
        return this.listPayments(auth, args);
      case "peridot.get_payment_receipt":
        return this.payments.getPaymentReceipt(this.caller(auth), args.id);
      default:
        throw new ToolInputError("unknown tool");
    }
  }

  private getPortfolio(pid: string) {
    if (!this.portfolio) throw new ToolInputError("portfolio unavailable");
    return this.portfolio.getPortfolio(pid);
  }

  private caller(auth: McpAuth) {
    return { pid: auth.pid, clientId: auth.clientId, grantId: auth.grantId, scopes: auth.scopes };
  }

  private requestPayment(auth: McpAuth, args: Record<string, string>) {
    const expiresInSeconds =
      args.expiresInSeconds === undefined ? undefined : Number.parseInt(args.expiresInSeconds, 10);
    return this.payments.requestPayment(this.caller(auth), {
      idempotencyKey: args.idempotencyKey,
      sourceRef: args.sourceRef,
      sourceChain: args.sourceChain,
      sourceAsset: args.sourceAsset,
      amount: args.amount,
      amountMode: args.amountMode as "exact_in" | "exact_out",
      destinationChain: args.destinationChain,
      destinationAsset: args.destinationAsset,
      recipient: args.recipient,
      purpose: args.purpose,
      privacyMode: args.privacyMode as "public" | "basic" | "advanced",
      ...(expiresInSeconds === undefined ? {} : { expiresInSeconds }),
    });
  }

  private listPayments(auth: McpAuth, args: Record<string, string>) {
    const limit = args.limit === undefined ? undefined : Number.parseInt(args.limit, 10);
    return this.payments.listPayments(this.caller(auth), args.cursor, limit);
  }

  /** Read-only research catalog + top tokens per class. No portfolio data. */
  private async classRecommendations(args: Record<string, string>) {
    const limit = args.limit ? Math.min(10, Math.max(1, Number.parseInt(args.limit, 10))) : 3;
    const classes = await this.prisma.assetClassResearch.findMany({
      where: args.class ? { key: args.class } : undefined,
      include: { horizons: { orderBy: { years: "asc" } } },
      orderBy: { key: "asc" },
      take: 20,
    });
    if (args.class && classes.length === 0) throw new ToolInputError("unknown class");
    const out = await Promise.all(classes.map(async (c) => {
      const tokens = await this.prisma.assetClassification.findMany({
        where: { classKey: c.key },
        orderBy: [{ rank: "asc" }, { symbol: "asc" }],
        take: limit,
        select: { symbol: true, name: true, rank: true, marketCapUsd: true },
      });
      return {
        key: c.key,
        label: c.label,
        risk: c.risk,
        annualReturn: c.annualReturn,
        volatility: c.volatility,
        note: c.note,
        horizons: c.horizons.map((h) => ({
          years: h.years, count: h.count, losses: h.losses,
          median: h.median, low: h.low, high: h.high,
        })),
        tokens: tokens.map((t) => ({
          symbol: t.symbol, name: t.name, rank: t.rank, marketCapUsd: t.marketCapUsd,
        })),
      };
    }));
    return {
      classes: out,
      wallet_url: this.walletInsightUrl(),
      disclaimer: "Profile-based planning information, not financial advice. Review and sign every swap in the wallet.",
    };
  }

  private async riskView(pid: string) {
    const row = await this.prisma.rebalancePreference.findUnique({ where: { pid } });
    return {
      riskLevel: row?.riskLevel ?? null,
      updatedAt: row?.updatedAt.toISOString() ?? null,
      wallet_url: this.walletInsightUrl(),
    };
  }

  private async getRiskProfile(pid: string) {
    return this.riskView(pid);
  }

  private walletInsightUrl(): string {
    const base = resolveServiceUrls((key, def) => this.config.get(key, def)).walletUrl.replace(/\/+$/, "");
    return `${base}/insight?env=${pidNetwork(process.env.PID_NETWORK)}`;
  }

  private parseRiskLevel(raw: string): number {
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 1 || value > 10) throw new ToolInputError("risk_level must be 1–10");
    return Math.round(value * 2) / 2;
  }

  private async setRiskProfile(pid: string, args: Record<string, string>) {
    if (args.risk_level === undefined) throw new ToolInputError("risk_level is required");
    const riskLevel = this.parseRiskLevel(args.risk_level);
    await this.prisma.rebalancePreference.upsert({
      where: { pid },
      create: { pid, riskLevel, targets: {} },
      update: { riskLevel },
    });
    return this.riskView(pid);
  }

  private async rebalanceView(pid: string) {
    const row = await this.prisma.rebalancePreference.findUnique({ where: { pid } });
    return {
      riskLevel: row?.riskLevel ?? null,
      targets: row?.targets ?? {},
      updatedAt: row?.updatedAt.toISOString() ?? null,
      wallet_url: this.walletInsightUrl(),
    };
  }

  private async getRebalance(pid: string) {
    return this.rebalanceView(pid);
  }

  private async setRebalance(pid: string, args: Record<string, string>) {
    const buckets = new Set(["Crypto", "Crypto ETFs", "Stablecoins", "Gold", "Stocks", "Equity ETFs"]);
    const symbol = /^[A-Za-z0-9._-]{1,24}$/;
    let targets: Record<string, string[]> | undefined;
    if (args.targets !== undefined) {
      let parsed: unknown;
      try { parsed = JSON.parse(args.targets); } catch { throw new ToolInputError("targets must be valid JSON"); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ToolInputError("targets must be an object");
      targets = {};
      for (const [bucket, list] of Object.entries(parsed as Record<string, unknown>)) {
        if (!buckets.has(bucket)) throw new ToolInputError(`unknown bucket: ${bucket}`);
        if (!Array.isArray(list) || list.length > 20) throw new ToolInputError("targets must be token symbol arrays");
        const symbols: string[] = [];
        for (const item of list) {
          if (typeof item !== "string" || !symbol.test(item)) throw new ToolInputError("invalid token symbol");
          const s = item.toUpperCase();
          if (!symbols.includes(s)) symbols.push(s);
        }
        targets[bucket] = symbols.slice(0, 10);
      }
    }
    await this.prisma.rebalancePreference.upsert({
      where: { pid },
      create: { pid, targets: targets ?? {} },
      update: {
        ...(targets !== undefined ? { targets } : {}),
      },
    });
    return this.rebalanceView(pid);
  }

  /** Bounded on purpose: no emails, no keys, no other identities, capped lists. */
  private async identity(pid: string): Promise<{
    pid: string;
    displayName: string | null;
    providers: string[];
  }> {
    const [profile, credentials] = await Promise.all([
      this.prisma.profile.findUnique({ where: { pid }, select: { displayName: true } }),
      this.prisma.identityCredential.findMany({ where: { pid }, select: { provider: true }, take: 20 }),
    ]);
    return {
      pid,
      displayName: profile?.displayName ?? null,
      providers: credentials.map((c) => c.provider),
    };
  }

  private toolResult(id: RpcId, text: string, isError: boolean, extraContent: unknown[] = []): McpOutcome {
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text }, ...extraContent],
          ...(isError ? { isError: true } : {}),
        },
      },
    };
  }

  private error(id: RpcId, code: number, message: string, data?: unknown): McpOutcome {
    return { status: 200, body: { jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } } };
  }
}

function toolEntry(tool: McpTool): Record<string, unknown> {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: { readOnlyHint: tool.readOnly, destructiveHint: false, openWorldHint: false },
  };
}
