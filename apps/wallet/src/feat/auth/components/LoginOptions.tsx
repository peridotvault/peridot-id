import { AsciiRidges } from "../../../shared/components/ui/AsciiRidges";
import { LoginChooser } from "../../../shared/components/ui/LoginChooser";
import type { CatalogProvider } from "../../../shared/hooks/useProviderCatalog";
import type { WalletConnector } from "@peridotvault/pid-sdk-js";
import type { AccountMenuModel } from "../../../shared/components/shell/AccountMenu";
import { AuthHeading } from "./AuthHeading";
import { ConsentShell } from "./ConsentShell";
import { PageFooter } from "../../../shared/components/shell/PageFooter";
import type { MobileWalletKind } from "../../../shared/app/mobileWallets";

// Login page card: brand/consent chrome + heading; the accounts/methods UI
// itself is the shared `LoginChooser` (same component the modal renders).
export function LoginOptions({
  busy,
  error,
  accounts = null,
  stepUp,
  ssoOrigin,
  ctxOrigin,
  verified,
  allowedMethods,
  catalog = null,
  email,
  onGoogle,
  onEmailChange,
  onSubmitEmail,
  onPasskey,
  onWallet,
  onMobileWallet,
}: {
  busy: boolean;
  error: string | null;
  /** Identities still signed in (signed-out login page); null = hide. */
  accounts?: AccountMenuModel | null;
  stepUp: boolean;
  ssoOrigin: string | null;
  ctxOrigin: string | null;
  /** Verified partner: PeridotID fee waived (trust signal on the card). */
  verified?: boolean;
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
}) {
  const origin = ssoOrigin ?? ctxOrigin;
  return (
    <div className="isolate flex flex-col flex-1 relative">
      <AsciiRidges exposure={0.6} gain={3} elementSize={14} opacity={1} layers={8} detail={3} />
      {/* No logo and no tagline here: the brand is the topbar, and the card is
          borderless so this page reads as one surface, not a box in a box. */}
      <ConsentShell
        seamless
        footer={<PageFooter />}
        accountMenu={accounts ?? undefined}
      >
        <AuthHeading
          origin={origin}
          title={
            <>
              <span className="font-normal">Yoo!</span>
              <span className="font-bold"> Welcome</span>
            </>
          }
          align="center"
          verified={verified}
        />
        {/* Extra top margin: the methods need air under the welcome heading. */}
        <div className="flex flex-col w-full mt-4">
          <LoginChooser
            accounts={accounts?.accounts ?? null}
            accountsBusy={accounts?.busy ?? false}
            accountsError={accounts?.error ?? null}
            onSelectAccount={accounts?.select}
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
        </div>
        <span className="text-center font-sans text-xs text-muted-foreground">
          By continuing, I agree to PeridotID Terms of Use and Privacy notice
        </span>
      </ConsentShell>
    </div>
  );
}
