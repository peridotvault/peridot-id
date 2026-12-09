"use client";

// Opener (parent) side of the embed bridge. Mounts the PeridotID wallet in an
// iframe and owns every trust-critical ceremony: sign-in opens the PeridotID
// popup, the exchanged read-only bearer is handed to the iframe over
// postMessage, and each write the iframe delegates runs through the same
// approval popup the dapp flow already uses. Nothing trust-critical runs in the
// host DOM. The hosted (iframe) side lives in @peridotvault/pid-sdk-js.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  EMBED_LOGIN,
  EMBED_READY,
  EMBED_TOKEN,
  Peridot,
  type ApiError,
  type ExchangeResult,
  type PeridotClient,
  type PeridotEnv,
  type RpRefreshResult,
} from "@peridotvault/pid-sdk-js";

/** The embed's read-only bearer lasts 24h; rotate at half-life. */
export const EMBED_BEARER_ROTATE_MS = 12 * 60 * 60 * 1000;

/**
 * Swap the stored RP refresh token for a fresh read-only bearer. Null means the
 * grant is gone (revoked/expired) and the user has to reconnect once.
 */
export async function rotateEmbedBearer(
  peridot: Pick<PeridotClient, "auth">,
  refreshToken: string,
): Promise<RpRefreshResult | null> {
  const next = await peridot.auth.refreshRp(refreshToken).catch(() => null);
  return next && !isApiError(next) ? next : null;
}

export interface PeridotWalletEmbedProps {
  /** Registered app id (`pidapp_…`) — binds the issued login code to your app. */
  clientId?: string;
  /** Force the target environment. Default: NODE_ENV-derived (see the SDK). */
  env?: PeridotEnv;
  /** Advanced: API origin override (self-host/localhost). */
  baseUrl?: string;
  /** Wallet/popup host override. Preset from `env` unless `baseUrl` is passed. */
  popupBaseUrl?: string;
  /** Advanced: embed host, when it differs from the popup host. */
  walletUrl?: string;
  className?: string;
  style?: CSSProperties;
  /** The iframe is mounted and listening (fires on every reload). */
  onReady?: () => void;
  /** The user signed in; carries the exchanged identity (bearer stays internal). */
  onIdentity?: (identity: ExchangeResult) => void;
  onError?: (error: Error) => void;
}

function isApiError(value: unknown): value is ApiError {
  return typeof value === "object" && value !== null && "statusCode" in value;
}

/**
 * Drop-in wallet: render it into any div and the wallet handles its own
 * connect/write ceremonies. Sizing comes from the host (`style`/`className`).
 */
export function PeridotWalletEmbed(props: PeridotWalletEmbedProps) {
  const { clientId, env, baseUrl, popupBaseUrl, walletUrl, className, style } = props;
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const peridot = useMemo(
    () => Peridot({ clientId, env, baseUrl, popupBaseUrl }),
    [clientId, env, baseUrl, popupBaseUrl],
  );
  const host = walletUrl ?? peridot.popupBaseUrl;
  const embedOrigin = useMemo(() => (host ? new URL(host).origin : null), [host]);

  // Latest props without re-subscribing the message listener.
  const propsRef = useRef(props);
  propsRef.current = props;
  const bearerRef = useRef<string | undefined>(undefined);
  // Read-only RP refresh token, held in memory only (never storage): rotated
  // every half bearer-lifetime so embeds outlive the 24h bearer.
  const refreshTokenRef = useRef<string | null>(null);
  const [src, setSrc] = useState<string | null>(null);

  const post = useCallback(
    (msg: unknown) => {
      if (!embedOrigin) return;
      iframeRef.current?.contentWindow?.postMessage(msg, embedOrigin);
    },
    [embedOrigin],
  );

  const rotate = useCallback(async () => {
    const current = refreshTokenRef.current;
    if (!current) return;
    const next = await rotateEmbedBearer(peridot, current);
    if (!next) {
      // Grant revoked/expired: stop rotating, the next embed login is one tap.
      refreshTokenRef.current = null;
      return;
    }
    refreshTokenRef.current = next.refreshToken;
    bearerRef.current = next.accessToken;
    post({ type: EMBED_TOKEN, token: next.accessToken });
  }, [peridot, post]);

  useEffect(() => {
    const id = setInterval(() => void rotate(), EMBED_BEARER_ROTATE_MS);
    return () => clearInterval(id);
  }, [rotate]);

  const connect = useCallback(async () => {
    try {
      const { pidCode } = await peridot.auth.loginTab({ clientId });
      if (!pidCode) throw new Error("Sign-in was cancelled.");
      // ANT-238: exchange binds redirectUri to the issued redirect target.
      // Popup login issues the code for this origin, so present it byte-exact.
      const result = await peridot.auth.exchange(pidCode, window.location.origin, clientId);
      if (isApiError(result)) throw new Error("Sign-in exchange failed.");
      bearerRef.current = result.accessToken;
      refreshTokenRef.current = result.refreshToken;
      post({ type: EMBED_TOKEN, token: result.accessToken });
      propsRef.current.onIdentity?.(result);
    } catch (e) {
      propsRef.current.onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  }, [peridot, clientId, post]);

  useEffect(() => {
    if (!embedOrigin || !host || typeof window === "undefined") return;
    const url = new URL(host);
    url.searchParams.set("embed", "1");
    url.searchParams.set("origin", window.location.origin);
    setSrc(url.toString());
  }, [embedOrigin, host]);

  useEffect(() => {
    if (!embedOrigin) return;
    const onMessage = async (e: MessageEvent): Promise<void> => {
      const frame = iframeRef.current;
      if (!frame || e.source !== frame.contentWindow || e.origin !== embedOrigin) return;
      const msg = e.data as { type?: unknown };
      if (msg?.type === EMBED_READY) {
        propsRef.current.onReady?.();
        if (bearerRef.current) post({ type: EMBED_TOKEN, token: bearerRef.current });
      } else if (msg?.type === EMBED_LOGIN) {
        await connect();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [embedOrigin, connect, post]);

  if (!embedOrigin) {
    throw new Error(
      "PeridotWalletEmbed: no wallet host. Pass popupBaseUrl or walletUrl, or omit baseUrl so the env preset applies.",
    );
  }

  return (
    <iframe
      ref={iframeRef}
      src={src ?? undefined}
      title="PeridotID wallet"
      className={className}
      style={style ?? { width: "100%", height: "100%", border: "0" }}
      allow="clipboard-write"
    />
  );
}

export { PeridotLevelBadge, PeridotLevelBadgeView, formatBadgeXp, isLevelApiError, levelErrorMessage } from "./level-badge.js";
export type { PeridotLevelBadgeProps, LevelBadgeClient, LevelBadgeState } from "./level-badge.js";
export { FeeQuoteSummary, formatFeeCountdown } from "./fee-summary.js";
export type { FeeQuoteSummaryProps } from "./fee-summary.js";
export { PeridotLoginModal } from "./login-modal.js";
export type { PeridotLoginModalProps } from "./login-modal.js";
export { detectWallets, discoverWallets, bytesToBase64, utf8ToHex } from "./wallet-connectors.js";
export type { WalletConnector, WalletKind, InjectedWallets } from "./wallet-connectors.js";
// Fee-transparency UI surface (ANT-557): hosts render the same quote shape,
// taxonomy copy, and formatting the wallet enforces.
export {
  classifyFeeFailure,
  coversBalance,
  formatFeeAmount,
  normalizeFeeQuote,
  shortfallBaseUnits,
  shortfallMessage,
  ttlRemainingMs,
} from "@peridotvault/pid-sdk-js";
export type { FeeFailure, FeeFailureAction, FeeQuoteV2, NormalizedFeeQuote } from "@peridotvault/pid-sdk-js";
