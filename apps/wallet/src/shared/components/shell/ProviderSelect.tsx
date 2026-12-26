import { useEffect, useRef, useState } from "react";
import { Popover } from "@peridotvault/pid-ui";
import type { IdentityCredential } from "@peridotvault/pid-types";
import { Pressable } from "../ui/Pressable";
import { Check, ChevronDown, Globe, Plus, Wallet } from "../icons";
import { usePeridot } from "../../app/AppContext";
import { cachedRead } from "../../data/apiCache";
import { walletBrandLabel } from "../../data/walletBrand";
import { useProviderCatalog } from "../../hooks/useProviderCatalog";
import {
  getAssetSource,
  sameAssetSource,
  setAssetSource,
  subscribeAssetSource,
  type AssetSource,
} from "../../data/assetSource";

/** Login provider → the assets it reaches. Every identity has at least one
 *  provider (login requires one), so this list is never empty: web2 and
 *  passkey logins reach the smart account, a linked wallet reaches its own
 *  address (Solana tokens, EVM native coins). */
interface SourceRow {
  key: string;
  /** Fixed label (web2); wallet rows take the catalogue name instead. */
  label: string;
  /** Credential/provider code — looks the catalogue logo + name up. */
  provider: string;
  wallet: boolean;
  source: AssetSource;
}

function buildRows(credentials: IdentityCredential[]): SourceRow[] {
  const rows = credentials.flatMap<SourceRow>((c) => {
    const address = c.providerUserId ?? "";
    if (c.provider === "solana" && address) {
      return [
        {
          key: `solana:${address}`,
          label: walletBrandLabel(c.providerCode, "solana", c.providerName),
          provider: c.providerCode ?? c.provider,
          wallet: true,
          source: { kind: "wallet", namespace: "solana", address },
        },
      ];
    }
    if (c.provider === "evm" && address) {
      return [
        {
          key: `evm:${address}`,
          label: walletBrandLabel(c.providerCode, "evm", c.providerName),
          provider: c.providerCode ?? c.provider,
          wallet: true,
          source: { kind: "wallet", namespace: "evm", address },
        },
      ];
    }
    return [
      {
        key: `${c.provider}:${c.providerUserId ?? ""}`,
        label: c.provider === "google" ? "Google" : c.provider === "email" ? "Email" : c.provider,
        provider: c.provider,
        wallet: false,
        source: { kind: "account" },
      },
    ];
  });
  // Passkey-only identity: no credential rows, but the smart account is still
  // the one wallet it reaches.
  return rows.length
    ? rows
    : [{ key: "account", label: "PeridotID account", provider: "passkey", wallet: false, source: { kind: "account" } }];
}

/** Home asset source picker (top bar, left). */
export function ProviderSelect({ onAddProvider }: { onAddProvider: () => void }) {
  const { peridot } = usePeridot();
  const catalog = useProviderCatalog(peridot);
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<SourceRow[]>([]);
  const [source, setSource] = useState<AssetSource>(getAssetSource);

  useEffect(() => subscribeAssetSource(() => setSource(getAssetSource())), []);

  // Lazy: the credential list is only read when the menu opens.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    cachedRead("identity.credentials", { ttlMs: 60_000, tier: "session" }, () => peridot.identity.credentials())
      .then((res) => {
        if (!alive) return;
        setRows(buildRows(Array.isArray(res) ? (res as IdentityCredential[]) : []));
      })
      .catch(() => {
        if (alive) setRows(buildRows([]));
      });
    return () => {
      alive = false;
    };
  }, [open, peridot]);

  // Catalogue name is the label for wallet rows (Phantom, MetaMask); the
  // domain is only the fallback.
  const nameOf = (code: string) => catalog?.find((p) => p.code === code)?.name;
  const rowLabel = (r: SourceRow) => (r.wallet ? nameOf(r.provider) ?? r.label : r.label);

  const current = rows.find((r) => sameAssetSource(r.source, source));
  const label = source.kind === "all" ? "All providers" : current ? rowLabel(current) : "Provider";

  const pick = (next: AssetSource) => {
    setAssetSource(next);
    setOpen(false);
  };

  // One icon size for every row, catalogue logo or not: 16px, no tile.
  const icon = (provider: string, web2: boolean) => {
    const image = catalog?.find((p) => p.code === provider)?.imageUrl;
    if (image) {
      return <img src={image} alt="" width={16} height={16} loading="lazy" crossOrigin="anonymous" referrerPolicy="no-referrer" className="shrink-0 object-contain" />;
    }
    const Glyph = web2 ? Globe : Wallet;
    return <Glyph size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />;
  };

  return (
    <div ref={anchor} className="flex shrink-0">
      <Pressable onPress={() => setOpen((v) => !v)} accessibilityLabel={`Asset source: ${label}`}>
        <div className="flex items-center gap-1.5 rounded-md border border-border bg-elevated px-3 py-2 hover:bg-hover">
          <Wallet size={14} className="text-muted-foreground" aria-hidden="true" />
          <span className="font-sans text-sm font-medium text-foreground">{label}</span>
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={`text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
          />
        </div>
      </Pressable>

      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} label="Asset source" align="left">
        <Pressable className="w-full text-left" onPress={() => pick({ kind: "all" })} accessibilityRole="menuitem" accessibilityLabel="All providers">
          <div className="flex w-full items-center gap-3 rounded-md p-2 hover:bg-hover">
            <Wallet size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex-1 font-sans text-sm text-foreground">All providers</span>
            {source.kind === "all" && <Check size={16} className="shrink-0 text-foreground" aria-label="Selected" />}
          </div>
        </Pressable>

        {rows.map((r) => (
          <Pressable
            key={r.key}
            className="w-full text-left"
            onPress={() => pick(r.source)}
            accessibilityRole="menuitem"
            accessibilityLabel={rowLabel(r)}
          >
            <div className="flex w-full items-center gap-3 rounded-md p-2 hover:bg-hover">
              {icon(r.provider, !r.wallet)}
              <span className="flex-1 truncate font-sans text-sm text-foreground">{rowLabel(r)}</span>
              {sameAssetSource(r.source, source) && <Check size={16} className="shrink-0 text-foreground" aria-label="Selected" />}
            </div>
          </Pressable>
        ))}

        <Pressable className="w-full text-left" onPress={onAddProvider} accessibilityRole="menuitem" accessibilityLabel="Add provider">
          <div className="flex w-full items-center gap-3 rounded-md p-2 hover:bg-hover">
            <Plus size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="font-sans text-sm text-foreground">Add Provider</span>
          </div>
        </Pressable>
      </Popover>
    </div>
  );
}
