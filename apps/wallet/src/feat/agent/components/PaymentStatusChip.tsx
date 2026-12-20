import type { AgentPaymentStatus } from "@peridotvault/pid-types";
import { statusLabel, statusTone, type StatusTone } from "../utils/agentPaymentsModel";

const TONE_CLASS: Record<StatusTone, string> = {
  pending: "border-primary/40 bg-primary/10 text-primary",
  active: "border-border bg-elevated text-foreground",
  done: "border-success/40 bg-success/10 text-success",
  danger: "border-danger/40 bg-danger/10 text-danger",
  muted: "border-line bg-elevated text-muted-foreground",
};

export function PaymentStatusChip({ status }: { status: AgentPaymentStatus }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 font-sans text-xs font-medium ${TONE_CLASS[statusTone(status)]}`}
    >
      {statusLabel(status)}
    </span>
  );
}
