import { confirm } from "@ui-sdk/react/alert-dialog";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Pressable } from "../../shared/components/ui/Pressable";
import { ListRow, RowTile } from "../../shared/components/ui/ListRow";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { Link2, Wallet } from "../../shared/components/icons";
import type { IdentityCredential } from "@peridotvault/pid-types";
import { detectWallets, discoverWallets, type WalletConnector } from "@peridotvault/pid-sdk-js";
import { UIButton } from "../../shared/components/ui/UIButton";
import { usePeridot } from "../../shared/app/AppContext";
import { cachedRead, invalidate, peekCached } from "../../shared/data/apiCache";
import { notifyWalletMutated } from "../../shared/data/walletRefresh";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { walletBrandIcon, walletBrandLabel } from "../../shared/data/walletBrand";
import { useProviderCatalog } from "../../shared/hooks/useProviderCatalog";
import { hasWalletConnect, isMobileBrowser, metamaskMobileConnector, type MobileWalletKind } from "../../shared/app/mobileWallets";
import {
  clearPhantomFlow,
  consumePhantomReturn,
  continuePhantomSign,
  hasPendingPhantom,
  startPhantomConnect,
  type PhantomReturn,
} from "../../feat/auth/utils/phantomDeeplink";

// Brand mark: Google/MetaMask/Phantom ship in the API icon catalogue. Unknown
// or failed icons fall back to the caller's glyph.
function BrandIcon({
  providerCode,
  size = 20,
  fallback,
}: {
  providerCode: string | null | undefined;
  size?: number;
  fallback: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const icon = walletBrandIcon(providerCode);
  if (!icon || failed) return <>{fallback}</>;
  return (
    <img
      src={icon}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      onError={() => setFailed(true)}
      className="shrink-0 rounded-md object-contain"
      style={{ width: size, height: size }}
    />
  );
}

function CredentialTile({ providerCode }: { providerCode: string | null | undefined }) {
  return (
    <RowTile>
      <BrandIcon providerCode={providerCode} fallback={<Link2 size={16} className="text-foreground" />} />
    </RowTile>
  );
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
    if (
      !(await confirm({
        title: `Unlink ${displayLabel(credential)}?`,
        description: "Google works as a recovery login. Unlinking it means you rely on your passkeys to sign in.",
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

  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <SectionHead className="pt-0 pb-0">
          <PushHeader
            onBack={onDone}
            title="Connected Accounts"
          />
        </SectionHead>
      </Section>

      {error && (
        <Section className="border-t-danger/40 bg-danger/10">
          <SectionHead className="py-3">
            <p role="alert" className="font-sans text-sm text-foreground">{error}</p>
          </SectionHead>
        </Section>
      )}

      {(wallets.length > 0 || mobileWallets.length > 0) && (
        <Section>
          <SectionHead className="flex flex-col gap-2 py-3">
            <span className="font-sans text-xs text-muted-foreground">
              Link a wallet as another way to sign in. The wallet keeps its keys — signing only proves you own the address.
            </span>
            {wallets.map((wallet) => (
              <UIButton
                key={`${wallet.kind}:${wallet.namespace}`}
                title={`Link ${wallet.label}`}
                icon={
                  <BrandIcon
                    providerCode={wallet.kind}
                    size={18}
                    fallback={<Wallet size={16} className="text-muted-foreground" aria-hidden="true" />}
                  />
                }
                onPress={() => link(wallet)}
                disabled={busy}
                align="left"
              />
            ))}
            {mobileWallets.map((kind) => (
              <UIButton
                key={kind}
                title={`Link ${catalog?.find((p) => p.code === kind)?.name ?? (kind === "walletconnect" ? "a wallet" : kind === "phantom" ? "Phantom" : "MetaMask")}`}
                icon={
                  <BrandIcon
                    providerCode={kind}
                    size={18}
                    fallback={<Wallet size={16} className="text-muted-foreground" aria-hidden="true" />}
                  />
                }
                onPress={() => void linkMobile(kind)}
                disabled={busy}
                align="left"
              />
            ))}
          </SectionHead>
        </Section>
      )}

      <Section>
        {justUnlinked && <span className="block px-6 py-3 font-sans text-sm text-success">Account unlinked.</span>}

        <div className="flex flex-col">
          {credentials.map((c) => (
            <div key={c.id} className="flex flex-col">
              <ListRow>
                <CredentialTile providerCode={c.providerCode} />
                <div className="flex flex-1 flex-col gap-0.5">
                  <span className="font-sans text-base font-semibold text-foreground">{displayLabel(c)}</span>
                  <span className="font-sans text-xs text-muted-foreground">
                    {c.email ??
                      (c.providerUserId && c.providerUserId.length > 20
                        ? `${c.providerUserId.slice(0, 6)}…${c.providerUserId.slice(-6)}`
                        : (c.providerUserId ?? "No email"))}
                  </span>
                  {c.lastLoginAt && <span className="font-sans text-xs text-muted-foreground">Last login {new Date(c.lastLoginAt).toLocaleString()}</span>}
                </div>
                {credentials.length > 1 && (
                  <Pressable onPress={() => unlink(c.id, c)} disabled={busy} accessibilityLabel={`Unlink ${c.provider}`}>
                    <span className="p-2 font-sans text-sm text-danger">Unlink</span>
                  </Pressable>
                )}
              </ListRow>
              {credentials.length <= 1 && <span className="px-6 pb-3 font-sans text-xs text-muted-foreground">Keep at least one login method.</span>}
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
