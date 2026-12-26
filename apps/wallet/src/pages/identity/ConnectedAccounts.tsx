import { confirm } from "@ui-sdk/react/alert-dialog";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable } from "../../shared/components/ui/Pressable";
import { ListRow, RowTile } from "../../shared/components/ui/ListRow";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { Card } from "../../shared/components/ui/Card";
import { ChevronRight, Link2, Wallet } from "../../shared/components/icons";
import type { IdentityCredential } from "@peridotvault/pid-types";
import { detectWallets, discoverWallets, type WalletConnector } from "@peridotvault/pid-sdk-js";
import { usePeridot } from "../../shared/app/AppContext";
import { cachedRead, invalidate, peekCached } from "../../shared/data/apiCache";
import { notifyWalletMutated } from "../../shared/data/walletRefresh";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { walletBrandIcon, walletBrandLabel } from "../../shared/data/walletBrand";
import { type CatalogProvider, useProviderCatalog } from "../../shared/hooks/useProviderCatalog";
import { hasWalletConnect, isMobileBrowser, metamaskMobileConnector, type MobileWalletKind } from "../../shared/app/mobileWallets";
import {
  clearPhantomFlow,
  consumePhantomReturn,
  continuePhantomSign,
  hasPendingPhantom,
  startPhantomConnect,
  type PhantomReturn,
} from "../../feat/auth/utils/phantomDeeplink";

// Brand mark: provider catalogue image first, then the wallet's own announced
// icon, then the bundled catalogue glyph; the generic Wallet icon is last.
function ProviderLogo({
  sources,
  size = 20,
  fallback,
}: {
  sources: Array<string | null | undefined>;
  size?: number;
  fallback: ReactNode;
}) {
  const urls = [...new Set(sources.filter((s): s is string => typeof s === "string" && s.length > 0))];
  const [failed, setFailed] = useState<string[]>([]);
  const src = urls.find((url) => !failed.includes(url));
  if (!src) return <>{fallback}</>;
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed((prev) => (prev.includes(src) ? prev : [...prev, src]))}
      className="shrink-0 object-contain"
      style={{ width: size, height: size }}
    />
  );
}

function CredentialTile({
  credential,
  provider,
  walletIcon,
}: {
  credential: IdentityCredential;
  provider?: CatalogProvider | null;
  walletIcon?: string;
}) {
  const isWallet = credential.provider === "solana" || credential.provider === "evm";
  return (
    <RowTile>
      <ProviderLogo
        sources={[provider?.imageUrl, walletIcon, walletBrandIcon(credential.providerCode)]}
        size={20}
        fallback={isWallet ? <Wallet size={16} className="text-foreground" /> : <Link2 size={16} className="text-foreground" />}
      />
    </RowTile>
  );
}

function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function ConnectedAccounts({ onDone }: { onDone: () => void }) {
  const { peridot } = usePeridot();
  const catalog = useProviderCatalog(peridot);
  const [credentials, setCredentials] = useState<IdentityCredential[]>(() => peekCached<IdentityCredential[]>("identity.credentials") ?? []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [justUnlinked, setJustUnlinked] = useState(false);
  const [phantomEpoch, setPhantomEpoch] = useState(0);
  // External wallets are ordinary credentials (provider solana/evm) — the same
  // list, so one unlink path covers Google, email and wallets.
  const [wallets, setWallets] = useState<WalletConnector[]>(() => detectWallets());
  useEffect(() => {
    let alive = true;
    discoverWallets().then((found) => {
      if (alive) setWallets(found);
    });
    return () => {
      alive = false;
    };
  }, []);

  const load = useCallback(async () => {
    const res = await cachedRead("identity.credentials", { ttlMs: 60_000, tier: "session" }, () => peridot.identity.credentials());
    setCredentials(Array.isArray(res) ? (res as IdentityCredential[]) : []);
  }, [peridot]);

  useEffect(() => {
    load();
  }, [load]);

  // Mobile Safari / PWA: no injected provider, so offer the wallet apps the
  // same way the login screen does.
  const allowsMobile = (kind: MobileWalletKind) => {
    if (!catalog) return true;
    const provider = catalog.find((p) => p.code === kind);
    return Boolean(provider?.isAvailable && provider.isSupported);
  };
  const mobileWallets: MobileWalletKind[] =
    isMobileBrowser() && wallets.length === 0
      ? hasWalletConnect()
        ? (["walletconnect"] as const)
        : (["phantom", "metamask"] as const).filter(allowsMobile)
      : [];
  const catalogByCode = useMemo(() => new Map((catalog ?? []).map((p) => [p.code, p])), [catalog]);
  const walletByKind = useMemo(() => new Map(wallets.map((w) => [w.kind, w])), [wallets]);
  // One row per wallet brand: Phantom injects both a Solana and an EVM
  // connector (same brand, same kind), and two entries read as two links.
  const walletOptions = useMemo(() => {
    const seenKind = new Set<string>();
    const seenBrand = new Set<string>();
    return wallets.filter((w) => {
      const kind = w.kind.toLowerCase();
      const brand = w.label.trim().toLowerCase().replace(/\s*\([^)]*\)\s*$/, "");
      if (seenKind.has(kind) || seenBrand.has(brand)) return false;
      seenKind.add(kind);
      seenBrand.add(brand);
      return true;
    });
  }, [wallets]);
  const mobileMeta = (kind: MobileWalletKind): { name: string; hint: string } => {
    if (kind === "walletconnect") return { name: "WalletConnect", hint: "Any compatible wallet" };
    if (kind === "phantom") return { name: "Phantom", hint: "Solana · mobile wallet" };
    return { name: "MetaMask", hint: "EVM · mobile wallet" };
  };

  const confirmMoveWallet = (label: string) =>
    confirm({
      title: `Move ${label} here?`,
      description:
        "This wallet is already linked to another PeridotID account. Moving it makes this account the one it signs in to. If it was that account's only login method, it will no longer be able to sign in.",
      confirmLabel: "Move wallet",
    });

  const isLinkedElsewhere = (e: unknown) =>
    /already linked to (?:a|another) PeridotID/i.test(e instanceof Error ? e.message : String(e));

  const handlePhantomReturn = async (ret: PhantomReturn) => {
    if (ret.kind === "error") {
      setError(ret.message);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (ret.kind === "connect") {
        const challenge = await peridot.auth.walletLinkChallenge({
          providerCode: "phantom",
          providerName: "Phantom",
          namespace: "solana",
          reference: "mainnet-beta",
          address: ret.address,
        });
        await continuePhantomSign(peridot, challenge.message, challenge.challengeId);
        return;
      }
      try {
        await peridot.auth.walletLink(ret.challengeId, ret.signature);
      } catch (e) {
        if (!isLinkedElsewhere(e)) throw e;
        if (!(await confirmMoveWallet("Phantom"))) {
          setError("This wallet is linked to another account — move it here to use both wallets together.");
          return;
        }
        // The challenge stays usable on a conflict; no second Phantom round-trip.
        await peridot.auth.walletLink(ret.challengeId, ret.signature, { move: true });
      }
      invalidate("identity.credentials");
      invalidate("auth.wallets");
      notifyWalletMutated();
      await load();
    } catch (e) {
      clearPhantomFlow();
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // Phantom's callback lands here or in the browser via the API mailbox.
  useEffect(() => {
    if (!hasPendingPhantom("link")) return;
    let stopped = false;
    let running = false;
    let handled = false;
    const tick = async () => {
      if (stopped || running || handled || document.visibilityState !== "visible") return;
      running = true;
      try {
        const ret = await consumePhantomReturn(peridot, "link");
        if (ret) {
          handled = true;
          stopped = true;
          void handlePhantomReturn(ret);
        }
      } finally {
        running = false;
      }
    };
    const interval = window.setInterval(() => void tick(), 750);
    const onVisible = () => void tick();
    document.addEventListener("visibilitychange", onVisible);
    void tick();
    return () => {
      stopped = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phantomEpoch]);

  const walletLabel = (c: Pick<IdentityCredential, "provider" | "providerCode" | "providerName">): string =>
    c.provider === "solana" || c.provider === "evm"
      ? walletBrandLabel(c.providerCode, c.provider, c.providerName)
      : c.provider === "google"
        ? "Google"
        : c.provider;

  // Same brand can hold several accounts (e.g. two Phantom addresses): append
  // the masked address so the rows stay distinguishable.
  const displayLabel = (c: Pick<IdentityCredential, "provider" | "providerCode" | "providerName" | "providerUserId">): string => {
    const key = c.providerCode ?? c.providerName ?? c.provider;
    const dup = credentials.filter((x) => (x.providerCode ?? x.provider) === key).length > 1;
    const addr = c.providerUserId;
    return dup && addr ? `${walletLabel(c)} (${addr.length > 12 ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : addr})` : walletLabel(c);
  };

  /** Link a discovered wallet to this PID. The signature proves control; keys never leave the extension. */
  const link = async (wallet: WalletConnector) => {
    setBusy(true);
    setError(null);
    try {
      const address = await wallet.connect();
      const challenge = await peridot.auth.walletLinkChallenge({
        providerCode: wallet.kind,
        providerName: wallet.label,
        namespace: wallet.namespace,
        reference: wallet.reference,
        address,
      });
      const signature = await wallet.signMessage(address, challenge.message);
      try {
        await peridot.auth.walletLink(challenge.challengeId, signature);
      } catch (e) {
        if (!isLinkedElsewhere(e) || !(await confirmMoveWallet(wallet.label))) throw e;
        // The challenge stays usable on a conflict; no second signature prompt.
        await peridot.auth.walletLink(challenge.challengeId, signature, { move: true });
      }
      invalidate("identity.credentials");
      invalidate("auth.wallets");
      notifyWalletMutated();
      await load();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(/reject|denied|cancel|closed/i.test(message) ? "Signature cancelled — try again." : message);
    } finally {
      void wallet.disconnect?.().catch(() => undefined);
      setBusy(false);
    }
  };

  const linkMobile = async (kind: MobileWalletKind) => {
    if (kind === "phantom") {
      try {
        await startPhantomConnect(peridot, "link");
        setPhantomEpoch((n) => n + 1);
      } catch (e) {
        setBusy(false);
        setError(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await link(
        kind === "walletconnect"
          ? await (await import("../../shared/app/walletConnect")).walletConnectConnector()
          : await metamaskMobileConnector(),
      );
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const unlink = async (id: string, credential: Pick<IdentityCredential, "provider" | "providerCode" | "providerName" | "providerUserId">) => {
    const isWallet = credential.provider === "solana" || credential.provider === "evm";
    if (
      !(await confirm({
        title: `Unlink ${displayLabel(credential)}?`,
        description: isWallet
          ? "This wallet stops signing in here. Your wallet itself is untouched — relink it any time."
          : credential.provider === "google"
            ? "Google works as a recovery login. Unlinking it means you rely on your passkeys to sign in."
            : "This sign-in method stops working here. You can add it again later.",
        confirmLabel: "Unlink",
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await peridot.identity.unlinkCredential(id);
      invalidate("identity.credentials");
      invalidate("auth.wallets");
      notifyWalletMutated();
      setJustUnlinked(true);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const mobileLabel = (kind: MobileWalletKind) => {
    const meta = mobileMeta(kind);
    const provider = catalogByCode.get(kind) ?? catalog?.find((p) => p.code === kind);
    return provider?.name ?? meta.name;
  };

  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <SectionHead className="pt-0 pb-0">
          <PushHeader
            onBack={onDone}
            title="Connected accounts"
          />
          <p className="mt-2 max-w-md font-sans text-sm leading-5 text-muted-foreground">
            Sign-in methods and wallets attached to your PeridotID. Everyone here can sign in to this identity.
          </p>
        </SectionHead>
      </Section>

      {error && (
        <Section className="border-t-danger/40 bg-danger/10">
          <SectionHead className="py-3">
            <p role="alert" className="font-sans text-sm text-foreground">{error}</p>
          </SectionHead>
        </Section>
      )}

      <Section>
        <SectionTitle>Your accounts</SectionTitle>
        <div className="px-6 pb-5">
          {justUnlinked && (
            <p role="status" className="mb-3 font-sans text-sm text-success">Account unlinked.</p>
          )}
          {credentials.length > 0 ? (
            <Card className="overflow-hidden">
              {credentials.map((c) => {
                const provider = c.providerCode ? catalogByCode.get(c.providerCode) : undefined;
                const walletIcon = c.providerCode ? walletByKind.get(c.providerCode)?.icon : undefined;
                const detail = c.email ??
                  (c.providerUserId && c.providerUserId.length > 20
                    ? `${c.providerUserId.slice(0, 6)}…${c.providerUserId.slice(-6)}`
                    : (c.providerUserId ?? "No email"));
                const isWallet = c.provider === "solana" || c.provider === "evm";
                return (
                  <ListRow key={c.id} className="px-4">
                    <CredentialTile credential={c} provider={provider} walletIcon={walletIcon} />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-sans text-base font-semibold text-foreground">{displayLabel(c)}</span>
                        {isWallet && (
                          <span className="shrink-0 rounded-md border border-border bg-elevated px-1.5 py-0.5 font-sans text-xs text-muted-foreground">
                            {c.provider === "solana" ? "Solana" : "EVM"}
                          </span>
                        )}
                      </div>
                      <span className="truncate font-sans text-xs text-muted-foreground">{detail}</span>
                      {c.lastLoginAt && (
                        <span className="truncate font-sans text-xs text-muted-foreground">
                          Last used {fmtWhen(c.lastLoginAt)}
                        </span>
                      )}
                    </div>
                    {credentials.length > 1 && (
                      <Pressable
                        onPress={() => unlink(c.id, c)}
                        disabled={busy}
                        accessibilityLabel={`Unlink ${displayLabel(c)}`}
                        className="shrink-0"
                      >
                        <span className="rounded-md px-2.5 py-1.5 font-sans text-sm font-medium text-danger transition-colors hover:bg-danger/10">
                          Unlink
                        </span>
                      </Pressable>
                    )}
                  </ListRow>
                );
              })}
            </Card>
          ) : (
            <p className="font-sans text-sm text-muted-foreground">No connected accounts loaded yet.</p>
          )}
          {credentials.length <= 1 && (
            <p className="mt-2 font-sans text-xs text-muted-foreground">
              Keep at least one sign-in method so you can always get back in.
            </p>
          )}
        </div>
      </Section>

      {(walletOptions.length > 0 || mobileWallets.length > 0) && (
        <Section>
          <SectionTitle>Link a wallet</SectionTitle>
          <div className="px-6 pb-5">
            <p className="font-sans text-xs leading-5 text-muted-foreground">
              Link a wallet as another way to sign in. The wallet keeps its keys — signing only proves you own the address.
            </p>
            <Card className="mt-3 overflow-hidden">
              {walletOptions.map((wallet) => {
                const provider = catalogByCode.get(wallet.kind);
                return (
                  <ListRow
                    key={`${wallet.kind}:${wallet.namespace}`}
                    onPress={() => link(wallet)}
                    disabled={busy}
                    accessibilityLabel={`Link ${provider?.name ?? wallet.label}`}
                    className={busy ? "px-4 opacity-50" : "px-4"}
                  >
                    <RowTile>
                      <ProviderLogo
                        sources={[provider?.imageUrl, wallet.icon, walletBrandIcon(wallet.kind)]}
                        size={22}
                        fallback={<Wallet size={18} className="text-muted-foreground" />}
                      />
                    </RowTile>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-sans text-sm font-semibold text-foreground">
                        {provider?.name ?? wallet.label}
                      </span>
                      <span className="font-sans text-xs text-muted-foreground">
                        {wallet.namespace === "solana" ? "Solana" : "EVM"}
                      </span>
                    </div>
                    <span className="flex shrink-0 items-center gap-0.5 font-sans text-sm font-medium text-muted-foreground">
                      Link
                      <ChevronRight size={16} className="text-muted-foreground" />
                    </span>
                  </ListRow>
                );
              })}
              {mobileWallets.map((kind) => (
                <ListRow
                  key={kind}
                  onPress={() => void linkMobile(kind)}
                  disabled={busy}
                  accessibilityLabel={`Link ${mobileLabel(kind)}`}
                  className={busy ? "px-4 opacity-50" : "px-4"}
                >
                  <RowTile>
                    <ProviderLogo
                      sources={[catalogByCode.get(kind)?.imageUrl, walletBrandIcon(kind)]}
                      size={22}
                      fallback={<Wallet size={18} className="text-muted-foreground" />}
                    />
                  </RowTile>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-sans text-sm font-semibold text-foreground">{mobileLabel(kind)}</span>
                    <span className="font-sans text-xs text-muted-foreground">{mobileMeta(kind).hint}</span>
                  </div>
                  <span className="flex shrink-0 items-center gap-0.5 font-sans text-sm font-medium text-muted-foreground">
                    Link
                    <ChevronRight size={16} className="text-muted-foreground" />
                  </span>
                </ListRow>
              ))}
            </Card>
          </div>
        </Section>
      )}
    </div>
  );
}
