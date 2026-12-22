// Read-only preflight checks (PRD §5.6). Plain status text + rows in the
// existing Card pattern — the response is sanitized by preflightView first.
import { Card } from "../../../shared/components/ui/Card";
import type { PreflightView, StatusTone } from "../utils/agentPaymentsModel";

const TONE_TEXT: Record<StatusTone, string> = {
  pending: "text-primary",
  active: "text-foreground",
  done: "text-success",
  danger: "text-danger",
  muted: "text-muted-foreground",
};

export function PreflightChecks({ view }: { view: PreflightView }) {
  if (view.checks.length === 0) {
    return (
      <p role="status" className="font-sans text-xs text-muted-foreground">
        {view.ok
          ? "Preflight finished with no checks to show."
          : "Preflight couldn't return any checks — nothing was signed or sent."}
      </p>
    );
  }
  return (
    <Card className="flex flex-col gap-3 px-4 py-3">
      {view.checks.map((check) => (
        <div key={check.id} className="flex flex-col gap-1">
          <div className="flex items-start justify-between gap-3">
            <span className="break-words font-sans text-sm text-foreground">{check.label}</span>
            <span className={`shrink-0 font-sans text-xs font-medium ${TONE_TEXT[check.tone]}`}>
              {check.statusLabel}
            </span>
          </div>
          {check.detail && (
            <span className="break-words font-sans text-xs text-muted-foreground">{check.detail}</span>
          )}
        </div>
      ))}
    </Card>
  );
}
