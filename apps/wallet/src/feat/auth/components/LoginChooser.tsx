import { Pressable } from "../../../shared/components/ui/Pressable";
import { Avatar } from "../../../shared/components/ui/Avatar";
import { BackButton } from "../../../shared/components/ui/BackButton";
import { BrandMark } from "../../../shared/components/ui/BrandMark";
import { BottomSheet } from "../../../shared/components/ui/BottomSheet";
import { TextField } from "../../../shared/components/ui/TextField";
import { UIButton } from "../../../shared/components/ui/UIButton";
import { ArrowRight, Mail, Wallet } from "../../../shared/components/icons";
import { loginMethodAllowed, type AccountView } from "@peridotvault/pid-types";
import { detectWallets, discoverWallets, type WalletConnector } from "@peridotvault/pid-sdk-js";
import { useEffect, useMemo, useState } from "react";
import type { CatalogProvider } from "../../../shared/hooks/useProviderCatalog";
import { hasWalletConnect, isMobileBrowser, type MobileWalletKind } from "../../../shared/app/mobileWallets";
import { pickQuickAccounts } from "../../../shared/data/quickAccounts";
import { lastAccount } from "../../../shared/data/lastAccount";

/** Catalogue or wallet-announced icon with fallback; never renders catalogue SVG/HTML. */
function CatalogIcon({ provider, src, fallback }: { provider?: CatalogProvider | null; src?: string; fallback: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  const image = provider?.imageUrl ?? src;
  if (!image || failed) return <>{fallback}</>;
  return (
    <img
      src={image}
      alt=""
      width={16}
      height={16}
      loading="lazy"
      crossOrigin="anonymous"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="object-contain"
    />
  );
}

// Brand glyphs (Google "G") — inline SVG, the only brand mark in the wallet.
// lucide ships no brand icons; one tiny path set beats a whole icon-font
// dependency.
function GoogleIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
    </svg>
  );
}

const EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[a-z]{2,}$/i;

/**
 * One sign-in surface, shared by the login page (variant "full") and the
 * "Use a different account" modal (variant "methods"). Full shows up to three
 * saved accounts and gates the methods behind that button; with no saved
 * accounts it skips straight to the methods.
 */
export function LoginChooser({
  variant = "full",
  accounts = null,
  accountsBusy = false,
  accountsError = null,
  onSelectAccount,
  busy,
  error,
  stepUp,
  allowedMethods,
  catalog = null,
  email,
  onGoogle,
  onEmailChange,
  onSubmitEmail,
  onPasskey,
  onWallet,
  onMobileWallet,
  walletStep,
  onWalletStepChange,
}: {
  /** "methods" = modal form only; no saved-account list or inner modal. */
  variant?: "full" | "methods";
  /** Saved identities in this browser; null/empty = straight to methods. */
  accounts?: readonly AccountView[] | null;
  accountsBusy?: boolean;
  accountsError?: string | null;
  onSelectAccount?: (pid: string) => void;
  busy: boolean;
  error: string | null;
  stepUp: boolean;
  /** App-enabled login methods; null/undefined = all on. */
  allowedMethods: string[] | null;
  /** Platform catalogue; null = not loaded (fall back to app switches). */
  catalog?: CatalogProvider[] | null;
  email: string;
  onGoogle: () => void;
  onEmailChange: (t: string) => void;
  onSubmitEmail: () => void;
  onPasskey: () => void;
  onWallet: (wallet: WalletConnector) => void;
  onMobileWallet: (kind: MobileWalletKind) => void;
  /** Controlled wallet step: a modal renders its header back button instead. */
  walletStep?: boolean;
  onWalletStepChange?: (open: boolean) => void;
}) {
  // Discovery runs once per mount and also over EIP-6963, so MetaMask is found
  // even when the browser's own wallet answers on `window.ethereum`.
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
  // Wallet list replaces the body in place (no second sheet/drawer).
  const walletControlled = walletStep !== undefined;
  const [walletViewOwn, setWalletViewOwn] = useState(false);
  const walletView = walletStep ?? walletViewOwn;
  const setWalletView = (open: boolean) => {
    if (onWalletStepChange) onWalletStepChange(open);
    else setWalletViewOwn(open);
  };
  const [methodsOpen, setMethodsOpen] = useState(false);
  const [modalWallet, setModalWallet] = useState(false);
  const byCode = useMemo(() => new Map((catalog ?? []).map((p) => [p.code, p])), [catalog]);
  // Catalogue known ⇒ only ready + globally enabled providers are offered; an
  // app switch never re-enables a disabled provider. Catalogue unknown ⇒ keep
  // the app's switches (the API still rejects unavailable providers).
  const allows = (m: string) => {
    if (allowedMethods && !allowedMethods.includes(m)) return false;
    if (!catalog) return true;
    const provider = byCode.get(m);
    return Boolean(provider?.isAvailable && provider?.isSupported);
  };
  const google = byCode.get("google");
  // One row per wallet kind: Phantom injects both a Solana and an EVM provider,
  // and both carry kind "phantom" (the catalogue name would print it twice).
  const visibleWallets = wallets
    .filter((w) => {
      if (allowedMethods && !allowedMethods.includes(w.kind)) return false;
      const provider = byCode.get(w.kind);
      if (provider) return Boolean(provider.isAvailable && provider.isSupported);
      // A wallet the catalogue does not know yet is offered on first-party
      // sign-in only (no app switches to enforce), labelled from its own
      // announced metadata.
      return !catalog || !allowedMethods;
    })
    .filter((w, i, all) => all.findIndex((x) => x.kind === w.kind) === i);
  // Mobile Safari and installed PWAs have no injected provider: a configured
  // WalletConnect project accepts every compatible wallet; without one the
  // two legacy universal links stay available.
  const walletConnectAllowed = !allowedMethods || allowedMethods.includes("walletconnect");
  const mobileWallets: MobileWalletKind[] =
    isMobileBrowser() && visibleWallets.length === 0
      ? hasWalletConnect() && walletConnectAllowed
        ? ["walletconnect"]
        : (["phantom", "metamask"] as const).filter((kind) => allows(kind))
      : [];
  const hasWalletOption = visibleWallets.length > 0 || mobileWallets.length > 0;
  // Shape check only (no API round-trip): the arrow stays disabled until the
  // address looks like `local@domain.tld`. The server stays the authority.
  const canSubmitEmail = !busy && EMAIL_RE.test(email.trim());
  const submitEmail = () => {
    if (canSubmitEmail) onSubmitEmail();
  };

  const quickAccounts =
    variant === "full" && !stepUp && accounts ? pickQuickAccounts(accounts, lastAccount()) : [];

  const picksView = (
    <div className="flex flex-col gap-2">
      {!walletControlled && (
        <div className="flex items-center gap-1">
          <BackButton onPress={() => setWalletView(false)} label="Back to sign in" size="sm" />
        </div>
      )}
      <div className="flex flex-col gap-2">
        {visibleWallets.map((wallet) => {
          const provider = byCode.get(wallet.kind);
          return (
            <UIButton
              key={`${wallet.kind}:${wallet.namespace}`}
              title={provider?.name ?? wallet.label}
              onPress={() => {
                setWalletView(false);
                onWallet(wallet);
              }}
              disabled={busy}
              align="left"
              icon={
                <CatalogIcon provider={provider} src={wallet.icon} fallback={<Wallet size={16} />} />
              }
              className="bg-elevated hover:bg-hover"
            />
          );
        })}
        {mobileWallets.map((kind) => {
          const provider = byCode.get(kind);
          const title =
            provider?.name ??
            (kind === "walletconnect"
              ? "Continue with any wallet"
              : kind === "phantom"
                ? "Phantom"
                : "MetaMask");
          return (
            <UIButton
              key={kind}
              title={title}
              onPress={() => {
                setWalletView(false);
                onMobileWallet(kind);
              }}
              disabled={busy}
              align="left"
              icon={provider ? <CatalogIcon provider={provider} fallback={<Wallet size={16} />} /> : <Wallet size={16} />}
              className="bg-elevated hover:bg-hover"
            />
          );
        })}
      </div>
    </div>
  );

  const methods = (
    <div key={walletView ? "wallet" : "methods"} className="step-in flex flex-col gap-3">
      {walletView ? (
        picksView
      ) : (
    <>
      {allows("email") && (
        // A <label>, not a div: the whole row is the click target natively,
        // so it is one control for focus and for UI sounds.
        <label
          htmlFor="login-email-inline"
          className="flex min-h-11 cursor-text items-center gap-2.5 rounded-md border border-border bg-elevated px-5 focus-within:border-foreground"
        >
          <Mail size={16} className="shrink-0 text-muted-foreground" />
          {/* outline-none! : base.css focus ring is unlayered, plain utilities lose to it */}
          <TextField
            id="login-email-inline"
            aria-label="Email address"
            className="h-auto min-w-0 flex-1 border-0 bg-transparent p-0 font-sans text-sm text-foreground [--placeholder:var(--color-muted-foreground)] outline-none!"
            value={email}
            onChangeText={onEmailChange}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            returnKeyType="go"
            placeholder="Continue with email"
            editable={!busy}
            onSubmitEditing={submitEmail}
          />
          <Pressable
            onPress={submitEmail}
            disabled={!canSubmitEmail}
            accessibilityRole="button"
            accessibilityLabel="Continue with email"
            style={{ opacity: canSubmitEmail ? 1 : 0.4 }}
            className="shrink-0 text-foreground disabled:cursor-default"
          >
            {/* Pressable resets padding inline, so the 44px target is a child. */}
            <span className="-mr-3 flex p-3">
              <ArrowRight size={18} />
            </span>
          </Pressable>
        </label>
      )}
      {allows("google") && (
        <UIButton
          title={google?.name ? `Continue with ${google.name}` : "Continue with Google"}
          onPress={onGoogle}
          disabled={busy}
          align="left"
          icon={google ? <CatalogIcon provider={google} fallback={<GoogleIcon size={16} />} /> : <GoogleIcon size={16} />}
        />
      )}
      {hasWalletOption && (
        <UIButton
          title="Continue with Wallet"
          onPress={() => setWalletView(true)}
          disabled={busy}
          align="left"
          icon={<Wallet size={16} />}
        />
      )}
      {allows("passkey") && (
        <>
          {stepUp && (
            <span className="text-center font-sans text-sm text-foreground">
              Session expired — please confirm it's you with your passkey.
            </span>
          )}
          <UIButton
            title={busy ? "Waiting for passkey…" : "Select a passkey"}
            onPress={onPasskey}
            disabled={busy}
            variant="primary"
          />
        </>
      )}
    </>
      )}
    </div>
  );

  if (quickAccounts.length === 0) {
    return (
      <div className="flex flex-col w-full gap-3">
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {methods}
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full gap-3">
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex flex-col gap-2">
        <span className="font-sans text-xs font-medium text-muted-foreground">Continue as</span>
        {quickAccounts.map((a) => {
          const eligible = !allowedMethods || loginMethodAllowed(a.method, allowedMethods);
          return (
            <Pressable
              key={a.pid}
              onPress={() => onSelectAccount?.(a.pid)}
              disabled={busy || accountsBusy || !eligible}
              accessibilityRole="button"
              accessibilityLabel={
                eligible ? `Continue as ${a.displayName ?? a.pid}` : `${a.pid} can't sign in to this app`
              }
              className="w-full text-left"
            >
              <div
                className={`flex w-full items-center gap-3 rounded-md border border-border bg-elevated px-4 py-2.5 hover:bg-hover ${
                  eligible ? "" : "opacity-50"
                }`}
              >
                <Avatar src={a.avatarUrl} seed={a.pid} size={28} className="size-7 shrink-0 rounded-md border border-line" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-sans text-sm font-medium text-foreground">
                    {a.displayName ?? a.pid}
                  </span>
                  <span className="truncate font-sans text-xs text-muted-foreground">{a.pid}</span>
                </div>
                {eligible ? (
                  <ArrowRight size={16} className="shrink-0 text-muted-foreground" aria-hidden />
                ) : (
                  <span className="shrink-0 font-sans text-xs text-warn">Not available</span>
                )}
              </div>
            </Pressable>
          );
        })}
        {accountsError && (
          <p role="alert" className="font-sans text-xs text-danger">
            {accountsError}
          </p>
        )}
        <UIButton
          title="Use a different account"
          variant="outline"
          onPress={() => {
            setModalWallet(false);
            setMethodsOpen(true);
          }}
          disabled={busy || accountsBusy}
        />
      </div>
      <BottomSheet
        visible={methodsOpen}
        title="Use a different account"
        center
        className="max-w-[380px]"
        onBack={modalWallet ? () => setModalWallet(false) : undefined}
        backLabel="Back to sign in"
        // Keep the wallet step mounted during the exit animation — resetting it
        // here would flash the account step while the sheet shrinks out.
        onClose={() => setMethodsOpen(false)}
        closeDisabled={busy}
      >
        <div className="flex flex-col gap-4 py-2">
          <LoginChooser
            variant="methods"
            walletStep={modalWallet}
            onWalletStepChange={setModalWallet}
            busy={busy}
            error={error}
            stepUp={stepUp}
            allowedMethods={allowedMethods}
            catalog={catalog}
            email={email}
            onGoogle={onGoogle}
            onEmailChange={onEmailChange}
            onSubmitEmail={onSubmitEmail}
            onPasskey={onPasskey}
            onWallet={onWallet}
            onMobileWallet={onMobileWallet}
          />
          <div className="flex items-end justify-center gap-1.5 pt-1">
            <span className="font-sans text-xs leading-none text-muted-foreground">Protected by</span>
            <BrandMark size="sm" />
          </div>
        </div>
      </BottomSheet>
    </div>
  );
}
