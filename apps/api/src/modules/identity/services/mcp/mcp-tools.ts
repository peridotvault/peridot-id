// The MCP tool surface (apps/docs/insight.mdx).
//
// Declared as data, not as code paths: the name, the scope it needs and the
// argument schema live in one place, so a tool cannot be added without stating
// what it costs the user.
import type { McpScope } from "../oauth/mcp-clients";

interface StringProp {
  type: "string";
  description: string;
  pattern?: string;
  maxLength?: number;
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  /** Scope the grant must carry. Checked per call, never inferred from the token alone. */
  scope: McpScope;
  readOnly: boolean;
  inputSchema: {
    type: "object";
    properties: Record<string, StringProp>;
    required: string[];
    additionalProperties: false;
  };
}

export const MCP_TOOLS: McpTool[] = [
  {
    name: "peridot.get_identity",
    title: "Get PeridotID identity",
    description:
      "Read the identity this grant belongs to: PID, display name and linked credential providers. Never returns emails, keys or balances of other identities.",
    scope: "wallet:read",
    readOnly: true,
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "peridot.get_portfolio",
    title: "Get wallet balances",
    description:
      "Read the user's own wallet balances: fiat ledger balance (IDR) and crypto holdings (native coins and tokens) across PeridotID smart accounts and linked wallets. Returns exact human-readable amounts and USD values where a market price is available; unpriced assets show amounts only and totals.pricingComplete is false. Read-only — never returns addresses, keys or signing material and cannot move funds.",
    scope: "wallet:read",
    readOnly: true,
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "peridot.get_class_recommendations",
    title: "Get asset class recommendations",
    description:
      "Read PeridotID's Asset Classification research v1: risk presets, historical holding-period evidence and the top catalog tokens per asset class. Use it to explain allocation and suggest tokens; it never reads balances or executes trades. Link the user to the wallet to review a personal rebalance plan.",
    scope: "wallet:read",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        class: {
          type: "string",
          description: "Optional asset class key, e.g. cryptoLarge, cryptoEtf, gold, stable.",
          pattern: "^[A-Za-z0-9]{1,32}$",
        },
        limit: {
          type: "string",
          description: "Top tokens per class, 1–10 (default 3).",
          pattern: "^[0-9]{1,2}$",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "peridot.get_risk_profile",
    title: "Get risk profile",
    description:
      "Read the user's saved Insight risk profile level (1–10, where lower is more conservative) and last update time. Includes a wallet link for review.",
    scope: "wallet:read",
    readOnly: true,
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "peridot.set_risk_profile",
    title: "Update risk profile",
    description:
      "Update the user's saved risk profile level (1–10, half steps allowed). Writes only the preference — cannot move funds or execute trades; all swaps still require review and passkey signing in the wallet.",
    scope: "risk:write",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        risk_level: {
          type: "string",
          description: "Risk level 1–10, half steps allowed (e.g. 6 or 6.5).",
          pattern: "^[1-9](\\.[05])?$|^10(\\.0)?$",
        },
      },
      required: ["risk_level"],
      additionalProperties: false,
    },
  },
  {
    name: "peridot.get_rebalance_preferences",
    title: "Get rebalance preferences",
    description:
      "Read the user's saved Insight rebalance target token symbols per asset class (e.g. Stablecoins: [USDC, USDT]) plus the saved risk level (use peridot.get_risk_profile for risk profile). Includes a wallet link for review.",
    scope: "wallet:read",
    readOnly: true,
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "peridot.set_rebalance_preferences",
    title: "Update rebalance preferences",
    description:
      "Update the user's saved rebalance target token symbols per asset class. Only preferences are written — cannot move funds, sign, or execute swaps; use peridot.set_risk_profile for risk level.",
    scope: "rebalance:write",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        targets: {
          type: "string",
          description: "Optional JSON object mapping bucket to symbols, e.g. {\"Stablecoins\":[\"USDC\",\"USDT\"]}.",
          maxLength: 4000,
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "peridot.request_payment",
    title: "Request a payment for user review",
    description:
      "Create a bounded payment request for the user to review and approve in PeridotID. Returns the machine-readable payment JSON with status and approvalUrl. When status is pending_approval and approvalUrl is a valid http(s) URL, it also returns a clickable 'Approve now' link/resource pointing to that server-generated review URL; for other replay statuses no approval action is emitted, so report the returned status instead. For pending_approval, present the 'Approve now' link to the user immediately as a clickable link or button, tell them the payment stays pending until they review and approve it in PeridotID, never treat chat text ('approved', 'yes') as approval, and after the user returns call peridot.get_payment to check status before continuing. Never returns a signature, key or spending authority — this tool cannot approve, sign or move funds.",
    scope: "payments:request",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        idempotencyKey: {
          type: "string",
          description: "Caller-chosen unique key (8–128 chars) scoped to this PID, client and grant.",
          pattern: "^[A-Za-z0-9._:-]{8,128}$",
        },
        sourceRef: {
          type: "string",
          description: "Owned payment source reference consented in this grant.",
          pattern: "^[A-Za-z0-9._:-]{1,64}$",
        },
        sourceChain: {
          type: "string",
          description: "CAIP-2 source chain id.",
          pattern: "^(eip155|solana):[A-Za-z0-9._-]{1,64}$",
        },
        sourceAsset: {
          type: "string",
          description: "Canonical source asset id (<chain>/<asset>).",
          pattern: "^(eip155|solana):[A-Za-z0-9._-]{1,64}/[A-Za-z0-9:._-]{1,128}$",
        },
        amount: {
          type: "string",
          description: "Integer base units (never floats).",
          pattern: "^[0-9]{1,30}$",
        },
        amountMode: {
          type: "string",
          description: "exact_in (debit amount) or exact_out (recipient amount).",
          pattern: "^(exact_in|exact_out)$",
        },
        destinationChain: {
          type: "string",
          description: "CAIP-2 destination chain id.",
          pattern: "^(eip155|solana):[A-Za-z0-9._-]{1,64}$",
        },
        destinationAsset: {
          type: "string",
          description: "Canonical destination asset id (<chain>/<asset>).",
          pattern: "^(eip155|solana):[A-Za-z0-9._-]{1,64}/[A-Za-z0-9:._-]{1,128}$",
        },
        recipient: {
          type: "string",
          description: "Recipient address on the destination chain.",
          pattern: "^[A-Za-z0-9:_/.-]{8,128}$",
        },
        purpose: {
          type: "string",
          description: "Bounded plain-text purpose shown to the user during review (max 280 chars).",
          maxLength: 280,
        },
        privacyMode: {
          type: "string",
          description: "Requested privacy mode: public, basic or advanced (subject to route limits).",
          pattern: "^(public|basic|advanced)$",
        },
        expiresInSeconds: {
          type: "string",
          description: "Optional requested review expiry in seconds (60–900, default 600).",
          pattern: "^[0-9]{1,5}$",
        },
      },
      required: [
        "idempotencyKey",
        "sourceRef",
        "sourceChain",
        "sourceAsset",
        "amount",
        "amountMode",
        "destinationChain",
        "destinationAsset",
        "recipient",
        "purpose",
        "privacyMode",
      ],
      additionalProperties: false,
    },
  },
  {
    name: "peridot.get_payment",
    title: "Get payment request status",
    description:
      "Read one payment request created through this connection: status, version, amounts, provider/privacy summary and expiry. Call this after the user returns from the 'Approve now' review link to confirm the current status; chat text is never approval. Cannot approve, sign or move funds.",
    scope: "payments:read",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Payment request id.",
          pattern: "^[0-9a-fA-F-]{36}$",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "peridot.list_payments",
    title: "List payment requests",
    description:
      "List payment requests created through this connection, newest first, cursor-paginated. Bounded page size; cannot approve, sign or move funds.",
    scope: "payments:read",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        cursor: {
          type: "string",
          description: "Opaque cursor from the previous page.",
          pattern: "^[A-Za-z0-9._:-]{1,64}$",
        },
        limit: {
          type: "string",
          description: "Page size 1–50 (default 20).",
          pattern: "^[0-9]{1,2}$",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "peridot.get_payment_receipt",
    title: "Get payment receipt",
    description:
      "Read the minimal corroborated receipt for a completed settlement or refund. Pending, unknown or fake transaction references never produce a receipt.",
    scope: "payments:read",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Payment request id.",
          pattern: "^[0-9a-fA-F-]{36}$",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

/** Invalid arguments. A tool error (isError), never a protocol error. */
export class ToolInputError extends Error {}

/**
 * Enforce the declared schema server-side. The JSON Schema is a promise to the
 * client; this is the check that keeps it. Unknown keys are rejected so a tool
 * argument can never be smuggled past the definition.
 */
export function validateToolArgs(tool: McpTool, raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ToolInputError("arguments must be an object");
  const args = raw as Record<string, unknown>;
  for (const key of Object.keys(args)) {
    // Own-property membership only: inherited names (`toString`, `__proto__`, …)
    // are not schema properties and must never pass validation.
    if (!Object.hasOwn(tool.inputSchema.properties, key)) throw new ToolInputError(`unknown argument: ${key}`);
  }
  const out: Record<string, string> = {};
  for (const key of tool.inputSchema.required) {
    if (!Object.hasOwn(args, key) || typeof args[key] !== "string" || !(args[key] as string).length) {
      throw new ToolInputError(`${key} is required`);
    }
  }
  for (const [key, prop] of Object.entries(tool.inputSchema.properties)) {
    const value = Object.hasOwn(args, key) ? args[key] : undefined;
    if (value === undefined) continue;
    if (typeof value !== "string") throw new ToolInputError(`${key} must be a string`);
    if (prop.maxLength !== undefined && value.length > prop.maxLength) {
      throw new ToolInputError(`${key} is longer than ${prop.maxLength} characters`);
    }
    if (prop.pattern !== undefined && !new RegExp(prop.pattern).test(value)) {
      throw new ToolInputError(`${key} is malformed`);
    }
    out[key] = value;
  }
  return out;
}
