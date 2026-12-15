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
import { cachedRead, invalidate } from "../../shared/data/apiCache";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { walletBrandIcon, walletBrandLabel } from "../../shared/data/walletBrand";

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
      className="shrink-0 rounded-full object-contain"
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
  const [credentials, setCredentials] = useState<IdentityCredential[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [justUnlinked, setJustUnlinked] = useState(false);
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

  const walletLabel = (c: Pick<IdentityCredential, "provider" | "providerCode">): string =>
    c.provider === "solana" || c.provider === "evm"
      ? walletBrandLabel(c.providerCode, c.provider)
      : c.provider === "google"
        ? "Google"
        : c.provider;

  /** Link a discovered wallet to this PID. The signature proves control; keys never leave the extension. */
  const link = async (wallet: WalletConnector) => {
    setBusy(true);
    setError(null);
    try {
      const address = await wallet.connect();
      const challenge = await peridot.auth.walletLinkChallenge({
        providerCode: wallet.kind,
        namespace: wallet.namespace,
        reference: wallet.reference,
        address,
      });
      const signature = await wallet.signMessage(address, challenge.message);
      await peridot.auth.walletLink(challenge.challengeId, signature);
      invalidate("identity.credentials");
      await load();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(/reject|denied|cancel|closed/i.test(message) ? "Signature cancelled — try again." : message);
    } finally {
      setBusy(false);
    }
  };

  const unlink = async (id: string, credential: Pick<IdentityCredential, "provider" | "providerCode">) => {
    if (
      !(await confirm({
        title: `Unlink ${walletLabel(credential)}?`,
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

      {wallets.length > 0 && (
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
                  <span className="font-sans text-base font-semibold text-foreground">{walletLabel(c)}</span>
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
