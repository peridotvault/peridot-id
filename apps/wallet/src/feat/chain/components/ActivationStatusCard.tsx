
import { Info } from "../../../shared/components/icons";
import { Label } from "../../../shared/components/ui/Label";
import { formatFixed } from "../../../shared/data/currency";

export function ActivationStatusCard({
  status,
  requiredSol,
  balanceSol,
}: {
  status: string | undefined;
  requiredSol: number;
  balanceSol: number;
}) {
  return (
    <div className="flex flex-col gap-1.5 py-3">
      <Label className="mb-1.5">Status</Label>
      <div className="flex flex-row items-start gap-2">
        <Info size={16} className="text-muted-foreground" />
        <span className="font-sans text-sm leading-[19px] text-muted-foreground">
          {status === "ready"
            ? `Ready — your first send sets up the account.`
            : status === "inactivated"
              ? "Deposit SOL to your address above first."
              : status === "insufficient"
                ? `Need at least ${formatFixed(requiredSol, 4)} SOL to cover the first-send setup (you have ${formatFixed(balanceSol, 4)}).`
                : status === "activating"
                  ? "Setting up on-chain…"
                  : "Funds received — setup runs with your first send."}
        </span>
      </div>
    </div>
  );
}
