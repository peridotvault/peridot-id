// Narrow shared payment capability contract (PRD §3).
//
// The identity MCP module calls this seam; the money module implements it and
// the composition root wires the two together (app.module.ts). Neither module
// imports the other, and MCP never receives wallet execute/sign capability.
import type {
  AgentPaymentCaller,
  AgentPaymentErrorCode,
  AgentPaymentPage,
  AgentPaymentReceipt,
  AgentPaymentRequestInput,
  AgentPaymentRequestResult,
  AgentPaymentSummary,
} from "@peridotvault/pid-types";

/** DI token for the money-owned implementation of `AgentPaymentsPort`. */
export const AGENT_PAYMENTS_PORT = Symbol("AGENT_PAYMENTS_PORT");

/** Structured payment error; controllers/tools map `code` to status/JSON. */
export class AgentPaymentError extends Error {
  constructor(
    readonly code: AgentPaymentErrorCode,
    message: string,
    readonly reason?: string,
  ) {
    super(message);
    this.name = "AgentPaymentError";
  }
}

export interface AgentPaymentsPort {
  /** `peridot.request_payment` (scope payments:request). Returns a review link, never authority. */
  requestPayment(caller: AgentPaymentCaller, input: AgentPaymentRequestInput): Promise<AgentPaymentRequestResult>;
  /** `peridot.get_payment` (scope payments:read), bound to PID + client + grant. */
  getPayment(caller: AgentPaymentCaller, id: string): Promise<AgentPaymentSummary>;
  /** `peridot.list_payments` (scope payments:read), bounded cursor page. */
  listPayments(caller: AgentPaymentCaller, cursor?: string, limit?: number): Promise<AgentPaymentPage>;
  /** `peridot.get_payment_receipt` (scope payments:read); pending/unknown is not a receipt. */
  getPaymentReceipt(caller: AgentPaymentCaller, id: string): Promise<AgentPaymentReceipt>;
}
