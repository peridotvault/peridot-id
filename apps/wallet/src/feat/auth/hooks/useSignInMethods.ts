import { useEffect, useState } from "react";
import type { PeridotClient, WalletConnector } from "@peridotvault/pid-sdk-js";
import { detectWallets } from "@peridotvault/pid-sdk-js";
import { APP_REFUSED_MESSAGE, deliverLoginCode, type LoginContext } from "../utils/popupLogin";
import { finishSso, type SsoRequest } from "../utils/sso";
import type { LoginFlowFlags } from "../types/login";
import { clearApiCache } from "../../../shared/data/apiCache";
import { play } from "../../../shared/sfx/player";
import {
  clearPhantomFlow,
  consumePhantomReturn,
  continuePhantomSign,
  hasPendingPhantom,
  startPhantomConnect,
  type PhantomReturn,
} from "../utils/phantomDeeplink";
import { metamaskMobileConnector, type MobileWalletKind } from "../../../shared/app/mobileWallets";

export function useSignInMethods(
  peridot: PeridotClient,
  opts: {
    sso: SsoRequest | null;
    ctx: LoginContext | null;
    flags: LoginFlowFlags;
    onLoggedIn: () => void;
    setBusy: (b: boolean) => void;
    setError: (e: string | null) => void;
    /** Auth-in-a-new-tab code delivered while this window stayed open. */
    onCtxDone?: (denied: boolean) => void;
    /** Re-read the pending claim after a wallet proves a brand-new address. */
    refreshClaim?: () => Promise<void>;
  },
) {
  const { sso, ctx, flags, onLoggedIn, setBusy, setError, onCtxDone, refreshClaim } = opts;

  const signInWithPasskey = async () => {
    setBusy(true);
    setError(null);
    // A different identity may come back from the ceremony — drop the wallet's
    // read cache (the SDK clears its own inside auth.login*).
    clearApiCache();
    try {
      const res = await peridot.auth.loginWithPasskey(
        ctx
          ? undefined
          : sso
            ? {
                returnTo: sso.redirectUri,
                clientId: sso.clientId,
                ...(sso.codeChallenge ? { codeChallenge: sso.codeChallenge } : {}),
              }
            : undefined,
      );
      if (!res.ok) {
        setError("Sign-in was cancelled — try again.");
        play("cancelled");
        return;
      }
      if (ctx) {
        flags.delivered = true;
        if (await deliverLoginCode(peridot, ctx)) {
          play("signed-in");
          onCtxDone?.(false);
          return;
        }
        // Signed in, but the app refused a code: leaving the popup silent is
        // what makes this look like a wallet crash.
        flags.delivered = false;
        setError(APP_REFUSED_MESSAGE);
        play("failed");
        return;
      }
      if (finishSso(sso, res.pidCode)) return;
      play("signed-in");
      onLoggedIn();
    } catch (e) {
      setError(String(e));
      play("failed");
    } finally {
      setBusy(false);
    }
  };

  const continueWithGoogle = async () => {
    setBusy(true);
    setError(null);
    try {
      // Google always leaves the page (OAuth redirect). Only cross-origin SSO requests
      // carry a returnTo (an allowlisted third-party origin). A first-party login omits
      // it: window.location.origin here (peridot.id) is NOT in the server's
      // returnTo allowlist, so sending it 400s (localhost only "worked" because loopback
      // URLs are exempt). Without returnTo the Google callback lands on CLIENT_SUCCESS_URL
      // (= this wallet's origin) with the session cookie — or, for a new credential,
      // on the PID claim screen (the only place handles are chosen).
      // Never navigate on success here: the browser leaves for Google, and the
      // return bootstrap lands back on this tab. On failure (null/throw) stay on
      // login. In auth-in-a-new-tab mode the round-trip returns here (no returnTo)
      // so we can mint the app's pid_code and post it to the opener.
      // Auth-in-a-new-tab: no returnTo — the Google callback returns to this
      // wallet (CLIENT_SUCCESS_URL) so the tab can mint the app's pid_code and
      // post it to the opener. Non-tab SSO keeps the cross-origin returnTo.
      clearApiCache();
      const url = await peridot.auth.login(
        ctx
          ? undefined
          : sso
            ? {
                ...(sso.redirectUri ? { returnTo: sso.redirectUri } : {}),
                ...(sso.clientId ? { clientId: sso.clientId } : {}),
                ...(sso.codeChallenge ? { codeChallenge: sso.codeChallenge } : {}),
              }
            : undefined,
      );
      if (!url) {
        // login() collapses network failure and API refusal into null; an
        // unregistered clientId/origin (the usual cause) used to read as a
        // Google outage, so name both here.
        setError("Couldn't start sign-in — retry, or check this app is registered for this origin.");
        play("failed");
        return;
      }
      if (typeof window !== "undefined") window.location.assign(url);
    } catch (e) {
      setError(String(e));
      play("failed");
    } finally {
      setBusy(false);
    }
  };

  const walletChallengeArgs = (
    providerCode: WalletConnector["kind"],
    namespace: WalletConnector["namespace"],
    reference: string,
    address: string,
    providerName?: string,
  ) => ({
    providerCode,
    ...(providerName ? { providerName } : {}),
    namespace,
    reference,
    address,
    ...(ctx ? {} : sso ? { returnTo: sso.redirectUri, clientId: sso.clientId } : {}),
    ...(sso?.codeChallenge ? { codeChallenge: sso.codeChallenge } : {}),
  });

  /** Post-verify delivery shared by injected and mobile wallets. */
  const finishWallet = async (res: Awaited<ReturnType<typeof peridot.auth.walletVerify>>) => {
    if (res.pendingClaim) {
      await refreshClaim?.();
      return;
    }
    if (ctx) {
      flags.delivered = true;
      if (await deliverLoginCode(peridot, ctx)) {
        play("signed-in");
        onCtxDone?.(false);
        return;
      }
      // Signed in, but the app refused a code: leaving the popup silent is
      // what makes this look like a wallet crash.
      flags.delivered = false;
      setError(APP_REFUSED_MESSAGE);
      play("failed");
      return;
    }
    if (finishSso(sso, res.pidCode)) return;
    play("signed-in");
    onLoggedIn();
  };

  /**
   * External wallet sign-in (Phantom/MetaMask). The signature proves control of
   * the address and is verified server-side; keys stay in the extension and no
   * PeridotID window opens. Same sso/ctx delivery as email and passkey.
   */
  const signInWithWallet = async (wallet: WalletConnector) => {
    setBusy(true);
    setError(null);
    clearApiCache();
    try {
      const address = await wallet.connect();
      const challenge = await peridot.auth.walletChallenge(
        walletChallengeArgs(wallet.kind, wallet.namespace, wallet.reference, address, wallet.label),
      );
      const signature = await wallet.signMessage(address, challenge.message);
      const res = await peridot.auth.walletVerify(challenge.challengeId, signature);
      await finishWallet(res);
    } catch (e) {
      // Never rewrite the wallet's own reason: the user needs it ("User rejected
      // the request", "already pending for origin", …). Masking it with a
      // friendly string is what hid this bug for three attempts.
      setError(e instanceof Error ? e.message : "Wallet sign-in failed");
      play("failed");
    } finally {
      void wallet.disconnect?.().catch(() => undefined);
      setBusy(false);
    }
  };

  const [phantomEpoch, setPhantomEpoch] = useState(0);

  /** Mobile Safari / PWA login: Phantom deep link or MetaMask Connect. */
  const signInWithMobileWallet = async (kind: MobileWalletKind) => {
    setBusy(true);
    setError(null);
    if (kind === "phantom") {
      try {
        await startPhantomConnect(peridot, "login");
        // If the universal link opened Phantom without unloading this page,
        // start the mailbox poll now (on reload the effect below handles it).
        setPhantomEpoch((n) => n + 1);
      } catch (e) {
        setBusy(false);
        setError(e instanceof Error ? e.message : "Wallet sign-in failed");
        play("failed");
      }
      return;
    }
    try {
      const wallet =
        kind === "walletconnect"
          ? await (await import("../../../shared/app/walletConnect")).walletConnectConnector()
          : await metamaskMobileConnector();
      await signInWithWallet(wallet);
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : "Wallet sign-in failed");
      play("failed");
    }
  };

  const handlePhantomReturn = async (ret: PhantomReturn) => {
    if (ret.kind === "error") {
      setError(ret.message);
      play("failed");
      return;
    }
    setBusy(true);
    setError(null);
    clearApiCache();
    try {
      if (ret.kind === "connect") {
        const challenge = await peridot.auth.walletChallenge(
          walletChallengeArgs("phantom", "solana", "mainnet-beta", ret.address, "Phantom"),
        );
        await continuePhantomSign(peridot, challenge.message, challenge.challengeId);
        return;
      }
      const res = await peridot.auth.walletVerify(ret.challengeId, ret.signature);
      await finishWallet(res);
    } catch (e) {
      clearPhantomFlow();
      setError(e instanceof Error ? e.message : "Wallet sign-in failed");
      play("failed");
    } finally {
      setBusy(false);
    }
  };

  // Phantom's response arrives in this tab OR in the browser Phantom opened
  // (relayed through the API mailbox). Poll while visible; iOS pauses timers
  // in the background, so returning to the app triggers an immediate check.
  useEffect(() => {
    if (!hasPendingPhantom("login")) return;
    let stopped = false;
    let running = false;
    let handled = false;
    const tick = async () => {
      if (stopped || running || handled || document.visibilityState !== "visible") return;
      running = true;
      try {
        const ret = await consumePhantomReturn(peridot, "login");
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

  return { signInWithPasskey, continueWithGoogle, signInWithWallet, signInWithMobileWallet };
}
