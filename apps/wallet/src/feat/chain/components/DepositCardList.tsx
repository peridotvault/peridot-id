import { useState } from "react";
import QRCode from "react-qr-code";
import { Pressable } from "../../../shared/components/ui/Pressable";
import { IconButton } from "../../../shared/components/ui/IconButton";
import { Check, Copy, QrCode } from "../../../shared/components/icons";
import type { DepositTarget } from "../utils/depositTargets";
import { RowTile } from "../../../shared/components/ui/ListRow";
import { BottomSheet } from "../../../shared/components/ui/BottomSheet";
import { theme } from "../../../shared/styles/theme";

// Address QR for a plain (non-Solana) deposit target, in the same drawer the
// rest of the wallet opens. The Solana row routes its QR to
// SolActivationModal instead — that one shows the QR plus the funding state.
function DepositQrModal({ target, onClose }: { target: DepositTarget | null; onClose: () => void }) {
  return (
    <BottomSheet visible={target !== null} title={target?.label ?? "Address"} onClose={onClose}>
      {target && (
        <div className="flex flex-col self-center bg-foreground p-3">
          <QRCode value={target.qrValue} size={220} bgColor={theme.colors.foreground} fgColor={theme.colors.background} />
        </div>
      )}
      <span className="w-full break-all text-center select-text font-mono text-xs text-muted-foreground">{target?.address}</span>
    </BottomSheet>
  );
}

// Addresses are long enough to push the row: show the ends only, the tap still
// copies the full string.
function shortAddress(address: string): string {
  return address.length > 13 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

// One deposit row (no card box — the page owns the section): the tile carries
// the chain logo (a 2x2 of them when one address answers on several chains),
// then the chain name and the address; copy and QR sit on the right.
export function DepositCardList({
  targets,
  solAlert,
  copiedKey,
  onOpen,
  onCopy,
}: {
  targets: DepositTarget[];
  /** True while the SOL account is not yet active (red alert styling). */
  solAlert: boolean;
  copiedKey: string | null;
  onOpen: (t: DepositTarget) => void;
  onCopy: (key: string, address: string) => void;
}) {
  const [qrTarget, setQrTarget] = useState<DepositTarget | null>(null);
  return (
    <>
      {targets.map((t) => {
        const isSol = t.key.startsWith("solana-");
        const alert = isSol && solAlert;
        const copied = copiedKey === t.key;
        // One address on several chains: the tile becomes a 2x2 of their logos
        // and the row reads EVM Chain, so no chain strip is needed beside it.
        const icons = t.chainIcons?.length ? t.chainIcons : t.iconUrl ? [t.iconUrl] : [];
        const multi = icons.length > 1;
        const name = multi ? "EVM Chain" : t.label;
        return (
          // Spacing comes from the page's flex gap (SectionHead gap-4): no
          // margin here, or rows double-space.
          <div key={t.key} className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <RowTile className={`relative ${multi ? "p-1" : ""}${alert ? " border-danger" : ""}`}>
                {multi ? (
                  <div className="grid h-5 w-5 grid-cols-2 grid-rows-2 place-items-center gap-0.5">
                    {icons.slice(0, 4).map((src) => (
                      <img
                        key={src}
                        src={src}
                        alt=""
                        loading="lazy"
                        onError={(e) => {
                          e.currentTarget.hidden = true;
                        }}
                        className="h-full w-full object-contain"
                      />
                    ))}
                  </div>
                ) : (
                  icons[0] && (
                    <img
                      src={icons[0]}
                      alt={name}
                      loading="lazy"
                      onError={(e) => {
                        e.currentTarget.hidden = true;
                      }}
                      className="h-full w-full rounded-md object-cover"
                    />
                  )
                )}
                {/* Who holds the address: brand mark stacked under the chains. */}
                {t.iconUrl && icons[0] !== t.iconUrl && (
                  <img
                    src={t.iconUrl}
                    alt=""
                    loading="lazy"
                    onError={(e) => {
                      e.currentTarget.hidden = true;
                    }}
                    className="absolute -right-1 -bottom-1 h-4 w-4 rounded-sm border border-line bg-card object-contain p-px"
                  />
                )}
              </RowTile>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="block truncate font-sans text-sm font-medium text-foreground">{name}</span>
                <Pressable
                  className="w-full text-left"
                  accessibilityLabel={`Copy ${t.label} address`}
                  onPress={() => (isSol ? onOpen(t) : onCopy(t.key, t.address))}
                >
                  <span title={t.address} className="block truncate font-mono text-sm text-muted-foreground">
                    {shortAddress(t.address)}
                  </span>
                </Pressable>
                {alert && <span className="font-sans text-xs font-medium text-danger">Top up here for your first send</span>}
                {copied && (
                  <span className="flex items-center gap-1 font-sans text-xs text-success">
                    <Check size={12} /> Copied to clipboard
                  </span>
                )}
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
