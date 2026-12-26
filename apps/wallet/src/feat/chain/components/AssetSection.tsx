import { useState, type ReactNode } from "react";
import { ListRow } from "../../../shared/components/ui/ListRow";
import { Pressable } from "../../../shared/components/ui/Pressable";
import { Section, SectionTitle } from "../../../shared/components/ui/Section";
import { SkeletonBlock, SkeletonRow } from "../../../shared/components/ui/Skeleton";
import { Card } from "../../../shared/components/ui/Card";
import { UIButton } from "../../../shared/components/ui/UIButton";
import { ArrowUpRight, ChevronRight } from "../../../shared/components/icons";
import { openExternalUrl } from "../../../shared/app/openExternal";
import { cn } from "../../../shared/styles/cn";
import type { NftItem } from "@peridotvault/pid-solana";
import type { Coin } from "../utils/coins";
import { formatAmount, type Currency, type Rates } from "../../../shared/data/currency";
import { priceInCurrency } from "../../../shared/data/market";
import { CoinIcon } from "./CoinHoldings";
import { CHAIN_NAMES } from "../utils/evmAssets";

// Home assets: Tokens and NFTs are two Sections, so the one rail that
// separates them is the Section top border — rows inside a Section carry no
// lines of their own. A token row links to its coin detail (wallets,
// allocations, balances), every row, so the list reads the same whatever the
// user holds.
/** Coin rows shared by Home's Tokens section and the all-tokens screen. */
export function CoinRows({
  coins,
  busy,
  currency,
  rates,
  onOpenCoin,
}: {
  coins: Coin[];
  busy?: boolean;
  currency: Currency;
  rates: Rates | null;
  onOpenCoin: (coin: Coin) => void;
}) {
  return (
    <div className="flex flex-col">
      {busy && coins.length === 0 && (
        <>
          <span role="status" className="sr-only">Loading your tokens</span>
          {[0, 1, 2].map((i) => <SkeletonRow key={i} logo />)}
        </>
      )}
      {coins.length === 0 && !busy && (
        <p className="px-6 py-3 text-xs text-muted-foreground">No assets yet — receive SOL to your address to get started.</p>
      )}
      {coins.map((coin) => {
        const price = coin.priceUsd === undefined ? null : priceInCurrency(coin.priceUsd, currency, rates);
        const value = price === null ? null : price * (Number(coin.raw) / 10 ** coin.decimals);
        return (
          <ListRow
            key={coin.key}
            onPress={() => onOpenCoin(coin)}
            accessibilityLabel={`${coin.name}: wallets, allocations and balances`}
          >
            <CoinIcon symbol={coin.symbol} image={coin.image} />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-sans text-base font-semibold text-foreground">{coin.name}</span>
              <span className="truncate font-sans text-xs text-muted-foreground">
                {price === null ? "—" : formatAmount(price, currency)}
              </span>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-0.5">
              <span className="font-sans text-base font-medium text-foreground">
                {value === null ? "—" : formatAmount(value, currency)}
              </span>
              <span className="font-sans text-xs text-muted-foreground">{coin.amount}</span>
            </div>
          </ListRow>
        );
      })}
    </div>
  );
}

function nftSubtitle(nft: NftItem): string {
  if (nft.mint.startsWith("eip155:")) {
    const [, reference, contract, tokenId] = nft.mint.split(":");
    const chain = CHAIN_NAMES[reference ?? ""] ?? reference ?? "EVM";
    const short = contract ? `${contract.slice(0, 6)}…${contract.slice(-4)}` : "";
    return `${chain}${short ? ` · ${short}` : ""} #${tokenId ?? ""}`;
  }
  return `${nft.mint.slice(0, 4)}…${nft.mint.slice(-4)}`;
}

function NftThumb({ name, image, className }: { name?: string; image?: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const base = cn("bg-elevated", className);
  if (image && !failed) {
    return (
      <img
        src={image}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className={cn("object-cover", base)}
      />
    );
  }
  return (
    <div aria-hidden className={cn("flex items-center justify-center", base)}>
      <span className="font-sans text-base font-semibold text-muted-foreground">
        {(name ?? "?").slice(0, 1).toUpperCase()}
      </span>
    </div>
  );
}

function NftCard({ nft }: { nft: NftItem }) {
  return (
    <Card className="flex w-40 shrink-0 snap-start flex-col overflow-hidden">
      <NftThumb name={nft.name} image={nft.image} className="aspect-square w-full shrink-0" />
      <div className="flex min-w-0 flex-col gap-0.5 p-3">
        <span className="truncate font-sans text-sm font-semibold text-foreground">{nft.name ?? "Unnamed item"}</span>
        <span className="truncate font-sans text-xs text-muted-foreground">{nftSubtitle(nft)}</span>
      </div>
    </Card>
  );
}

function NftsEmpty() {
  return (
    <div className="px-6 pb-2">
      <Card className="flex flex-col items-start gap-3 p-4">
        <div className="flex flex-col gap-1">
          <span className="font-sans text-base font-semibold text-foreground">No NFTs yet</span>
          <span className="font-sans text-sm leading-5 text-muted-foreground">
            Collectibles in your selected wallets appear here. Looking for one? Browse NFTs on OpenSea.
          </span>
        </div>
        <UIButton
          title="Browse NFTs on OpenSea"
          variant="outline"
          icon={<ArrowUpRight size={16} />}
          onPress={() => { void openExternalUrl("https://opensea.io/").catch(() => undefined); }}
        />
      </Card>
    </div>
  );
}

export function AssetSection({
  coins,
  nfts,
  busy,
  notice,
  currency,
  rates,
  onOpenCoin,
  onShowAll,
}: {
  coins: Coin[];
  nfts: NftItem[];
  busy: boolean;
  /** Replaces the token list body; the section heading stays. */
  notice?: ReactNode;
  currency: Currency;
  rates: Rates | null;
  onOpenCoin: (coin: Coin) => void;
  /** Opens the all-tokens screen; the heading becomes a chevron link. */
  onShowAll?: () => void;
}) {
  return (
    <>
      <Section>
        <SectionTitle>
          {onShowAll ? (
            <Pressable onPress={onShowAll} accessibilityLabel="Show all tokens">
              <span className="flex items-center gap-1">
                Tokens
                <ChevronRight size={18} className="text-muted-foreground" />
              </span>
            </Pressable>
          ) : (
            "Tokens"
          )}
        </SectionTitle>
        {notice ? (
          <div className="px-6 py-4">{notice}</div>
        ) : (
          <CoinRows coins={coins} busy={busy} currency={currency} rates={rates} onOpenCoin={onOpenCoin} />
        )}
      </Section>

      {/* A notice means the selection has no account at all — there is nothing
          to list under it either. */}
      {!notice && (
        <Section>
          <SectionTitle>NFTs</SectionTitle>
          <div className="flex flex-col">
            {busy && nfts.length === 0 && (
              <>
                <span role="status" className="sr-only">Loading your NFTs</span>
                <div className="flex gap-3 px-6 pb-1">
                  {[0, 1, 2].map((i) => (
                    <Card key={i} className="flex w-40 shrink-0 flex-col overflow-hidden">
                      <SkeletonBlock className="aspect-square w-full" />
                      <div className="flex flex-col gap-2 p-3">
                        <SkeletonBlock className="h-4 w-4/5" />
                        <SkeletonBlock className="h-3 w-1/2" />
                      </div>
                    </Card>
                  ))}
                </div>
              </>
            )}
            {nfts.length === 0 && !busy && <NftsEmpty />}
            {nfts.length > 0 && (
              <div
                aria-label="NFTs"
                className="-mx-6 flex snap-x gap-3 overflow-x-auto overflow-y-hidden px-6 pb-2"
              >
                {nfts.map((nft) => <NftCard key={nft.mint} nft={nft} />)}
              </div>
            )}
            {nfts.length > 0 && (
              <p className="px-6 py-3 text-xs text-muted-foreground">EVM collectibles list ERC-721 and ERC-1155; compressed Solana NFTs need a DAS RPC.</p>
            )}
          </div>
        </Section>
      )}
    </>
  );
}
