import { useState } from "react";
import QRCode from "react-qr-code";
import { Pressable } from "../../../shared/components/ui/Pressable";
import { IconButton } from "../../../shared/components/ui/IconButton";
import { Copy, QrCode } from "../../../shared/components/icons";
import type { DepositTarget } from "../utils/depositTargets";
import { RowTile } from "../../../shared/components/ui/ListRow";
import { BottomSheet } from "../../../shared/components/ui/BottomSheet";
import { theme } from "../../../shared/styles/theme";

// Address QR for a plain (non-Solana) deposit target, in the same drawer the
// rest of the wallet opens. The Solana smart-account row routes its QR to
// SolActivationModal instead — that one shows the QR plus the funding state.
function DepositQrModal({ target, onClose }: { target: DepositTarget | null; onClose: () => void }) {
  return (
    <BottomSheet visible={target !== null} title={target?.label ?? "Address"} onClose={onClose}>
      {target && (
        <div className="flex flex-col self-center bg-foreground p-3">
          <QRCode value={target.qrValue} size={220} bgColor={theme.colors.foreground} fgColor={theme.colors.background} />
        </div>
      )}
      <span className="w-full break-all text-center select-text font-sans text-xs text-muted-foreground">{target?.address}</span>
    </BottomSheet>
  );
}

// Addresses are long enough to push the row: show the ends only, the tap still
// copies the full string.
function shortAddress(address: string): string {
  return address.length > 13 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

// One deposit row (no card box — the page owns the section): the tile carries
// the chain logo only (the provider is the tab above), then the chain name and
// the address; copy and QR sit on the right.
export function DepositCardList({
  targets,
  solAlert,
  onOpen,
  onCopy,
}: {
  targets: DepositTarget[];
  /** True while the SOL account is not yet active (red alert styling). */
  solAlert: boolean;
  onOpen: (t: DepositTarget) => void;
  onCopy: (key: string, address: string) => void;
}) {
  const [qrTarget, setQrTarget] = useState<DepositTarget | null>(null);
  return (
    <>
      {targets.map((t) => {
        const isSol = t.key.startsWith("solana-");
        const alert = isSol && solAlert;
        // Chain logo, provider mark only when the registry has no chain icon.
        const icon = t.chainIcon ?? t.provider.image;
        return (
          // Spacing comes from the page's flex gap (SectionHead gap-4): no
          // margin here, or rows double-space.
          <div key={t.key} className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <RowTile className={alert ? "border-danger" : undefined}>
                {icon && (
                  <img
                    src={icon}
                    alt={t.label}
                    loading="lazy"
                    onError={(e) => {
                      e.currentTarget.hidden = true;
                    }}
                    className="h-full w-full rounded-md object-cover"
                  />
                )}
              </RowTile>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="block truncate font-sans text-base font-semibold text-foreground">{t.label}</span>
                <Pressable
                  className="w-full text-left"
                  accessibilityLabel={`Copy ${t.label} address`}
                  onPress={() => (isSol ? onOpen(t) : onCopy(t.key, t.address))}
                >
                  <span title={t.address} className="block truncate font-sans text-sm text-muted-foreground">
                    {shortAddress(t.address)}
                  </span>
                </Pressable>
                {alert && <span className="font-sans text-xs font-medium text-danger">Top up here for your first send</span>}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <IconButton
                size="sm"
                label={`Copy ${t.label} address`}
                icon={<Copy size={16} className="text-foreground" />}
                onPress={() => onCopy(t.key, t.address)}
              />
              <IconButton
                size="sm"
                label={`Show ${t.label} QR code`}
                icon={<QrCode size={16} className="text-foreground" />}
                onPress={() => (isSol ? onOpen(t) : setQrTarget(t))}
              />
            </div>
          </div>
        );
      })}
      <DepositQrModal target={qrTarget} onClose={() => setQrTarget(null)} />
    </>
  );
}
