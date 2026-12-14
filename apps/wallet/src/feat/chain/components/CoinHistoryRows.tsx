// A coin's History rows and the drawer they open. Both screens that list them
// (the coin's own "History" block and the full History screen) paint this — a
// second copy of the row or the drawer would drift from this one.
import { CoinIcon } from "./CoinHoldings";
import type { Coin } from "../utils/coins";
import type { HistoryLine } from "../utils/coinHistory";
import { ListRow, RowTile } from "../../../shared/components/ui/ListRow";
import { BottomSheet, SheetSection } from "../../../shared/components/ui/BottomSheet";
import { UIButton } from "../../../shared/components/ui/UIButton";
import { ArrowDownLeft, ArrowDownUp, ArrowUpRight } from "../../../shared/components/icons";
import { fmtDay, fmtDayTime } from "../../../shared/data/format";
import { openExternalUrl } from "../../../shared/app/openExternal";

/**
 * One History row, on the wallet's one list row (same shape as Activity):
 * direction tile + the drawer's own headline + day, signed amount on the right.
 * The row and the drawer say the same thing ("BNB → 0x55d3…7955", "To 0x5bab…").
 */
export function HistoryRow({ line, onOpen }: { line: HistoryLine; onOpen: (line: HistoryLine) => void }) {
  // Trade reads as the Swap action's own mark (the wallet has no trade entry of
  // its own); a transfer keeps the in/out arrow. Only the amount is coloured.
  const Icon = line.kind === "Trade" ? ArrowDownUp : line.incoming ? ArrowDownLeft : ArrowUpRight;
  return (
    <ListRow onPress={() => onOpen(line)}>
      <RowTile>
        <Icon size={16} className="text-muted-foreground" />
      </RowTile>
      <div className="flex flex-1 flex-col gap-0.5">
        <span className="truncate font-sans text-base font-semibold text-foreground">{line.title}</span>
        <span className="font-sans text-xs text-muted-foreground">{fmtDay(line.at)}</span>
      </div>
      <span className={`font-sans text-sm font-medium ${line.incoming ? "text-success" : "text-danger"}`}>
        {line.incoming ? "+" : "-"}{line.amount}
      </span>
    </ListRow>
  );
}

/**
 * The movement's drawer: the token's mark, a one-line headline (who it went to,
 * or the pair), the facts, then the amount block and the chain's explorer link.
 */
export function HistoryDetail({ line, coin, onClose }: { line: HistoryLine | null; coin: Coin; onClose: () => void }) {
  return (
    <BottomSheet visible={line !== null} title="Transaction" onClose={onClose}>
      {line === null ? null : (
        <>
          {/* Two blocks, not three: the token mark stands alone, then the
              headline and the facts read as one group (title 16px from its
              rows, 24px from the mark above). */}
          <div className="flex flex-col gap-6">
            <CoinIcon symbol={coin.symbol} image={coin.image} className="h-14 w-14 text-lg" />
            <div className="flex flex-col gap-4">
              <span className="font-sans text-lg font-semibold text-foreground">{line.title}</span>
              <div className="flex flex-col gap-3">
                <SheetField label="Date" value={fmtDayTime(line.at)} />
                {/* Every row here is settled: Solana history keeps confirmed rows
                    only, and the EVM feeds are read from the chain index. */}
                <SheetField label="Status" value="Success" />
                <SheetField label="Network" value={line.network} />
                <SheetField label="Type" value={line.kind} />
              </div>
            </div>
          </div>
          <SheetSection>
            <span className="font-sans text-lg font-semibold text-foreground">
              {line.kind === "Trade" ? "Trade Details" : "Transfer Details"}
            </span>
            {line.details.map((detail) => (
              <SheetAmountRow key={detail.label} {...detail} />
            ))}
          </SheetSection>
          {line.explorer === null ? null : <ExplorerButton explorer={line.explorer} />}
        </>
      )}
    </BottomSheet>
  );
}

/**
 * Drawer key/value line. Larger than `DetailRow` on purpose: a sheet is read
 * one row at a time, so label/value sit at 14/16 instead of 12/14, and the
 * padding comes from the sheet (DetailRow's `px-6 py-3` would double it).
 */
function SheetField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="font-sans text-sm text-muted-foreground">{label}</span>
      <span className="select-text text-right font-sans text-base text-foreground">{value}</span>
    </div>
  );
}

/** Amount line of the details block: label, amount, then the token's mark. */
function SheetAmountRow({ label, value, symbol, image }: HistoryLine["details"][number]) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="font-sans text-sm text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center gap-2">
        <span className="select-text truncate font-sans text-base text-foreground">{value}</span>
        {symbol === undefined ? null : <CoinIcon symbol={symbol} image={image} className="h-7 w-7 text-xs" />}
      </span>
    </div>
  );
}

function ExplorerButton({ explorer }: { explorer: NonNullable<HistoryLine["explorer"]> }) {
  return (
    <UIButton
      title={explorer.label}
      variant="primary"
      onPress={() => {
        openExternalUrl(explorer.url).catch(() => undefined);
      }}
    />
  );
}
