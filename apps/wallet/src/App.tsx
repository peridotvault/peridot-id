import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, flatten } from "./shared/styles/stylesheet";
import { Peridot, BrowserPasskeySigner } from "@peridotvault/pid-sdk-js";
import { readPopupParams } from "@peridotvault/pid-sdk-js";
import { API_BASE_URL, BOOT_NETWORK_MODE } from "./shared/app/config";
import { clearAgentPaymentLink, resolveAgentPaymentLink } from "./shared/app/agentPaymentResume";
import { consentOwnsAddressBar, consentResumeStep, resolveConsentLink } from "./shared/app/consentResume";
import { historyStore } from "./shared/data/historyStore";
import { forgetApiCache } from "./shared/data/apiCache";
import { AppContext } from "./shared/app/AppContext";
import { refreshSession } from "./shared/app/sessionRefresh";
import { readEmbedParams, createEmbedClient } from "./feat/embed/utils/embedClient";
import { useEmbedBridge } from "./feat/embed/hooks/useEmbedBridge";
import { readLoginContext } from "./feat/auth/utils/popupLogin";
import { theme } from "./shared/styles/theme";
import { AppColumn } from "./shared/components/shell/AppColumn";
import { InfoRail } from "./shared/components/shell/InfoRail";
import { useStartupGate } from "./shared/hooks/useStartupGate";
import { useOffline } from "./shared/hooks/useOffline";
import { OverlayHost } from "@ui-sdk/react/overlays";
import { ToastBody } from "./shared/components/ui/Toast";
import { useSessionBootstrap, type Screen } from "./shared/hooks/useSessionBootstrap";
import { Consent } from "./pages/auth/Consent";
import { useSessionSync } from "./shared/hooks/useSessionSync";
import { LoadingScreen } from "./shared/components/shell/LoadingScreen";
import { readSsoParams } from "./feat/auth/utils/sso";
import { UIButton } from "./shared/components/ui/UIButton";
import { TabBar, type TabKey } from "./shared/components/shell/TabBar";
import { useThreeColumn } from "./shared/hooks/useThreeColumn";
import { useWideLayout } from "./shared/hooks/useWideLayout";
import type { FiatItem, FiatLedgerItem } from "./shared/data/fiat";
import { coinSlug, type Coin, type InsightSnapshot } from "./feat/chain/utils/coins";
import { usePortfolioData } from "./feat/chain/hooks/usePortfolioData";
import { exploreDetail } from "./shared/data/explore";
import { exploreCoinFromDetail } from "./feat/explore/utils/coin";
import { pages } from "./pages/route";
import {
  agentPaymentPath,
  agentPaymentRouteOf,
  coinHistoryPath,
  coinPath,
  coinRouteOf,
  isTopLevelScreen,
  isTabRootScreen,
  pathOf,
  screenOf,
} from "./shared/app/routes";
import { installInteractionSounds, installSoundUnlock, play, stopAllSounds } from "./shared/sfx/player";
import { dispatchRevalidate } from "./shared/hooks/useRevalidate";

// The shell renders pages; the registry owns which page is which screen.
const {
  login: Login,
  approve: Approve,
  provisioning: Provisioning,
  home: Home,
  "coin-detail": CoinDetail,
  "coin-history": CoinHistory,
  insight: Insight,
  "asset-classification": AssetClassification,
  tokens: AllTokens,
  money: Money,
  explore: Explore,
  stocks: Stocks,
  etfs: Etfs,
  send: Send,
  receive: Receive,
  swap: Swap,
  topup: Topup,
  "fiat-detail": FiatDetail,
  "fiat-ledger-detail": FiatLedgerDetail,
  "fiat-transfer": FiatTransfer,
  passkey: Passkey,
  chains: Chains,
  settings: Settings,
  profile: Profile,
  "edit-profile": EditProfile,
  sessions: Sessions,
  connected: ConnectedAccounts,
  "app-connections": AppConnections,
  "ai-assistants": AiAssistants,
  "agent-payments": AgentPayments,
  "agent-payment": AgentPaymentReview,
  embed: EmbedConnect,
} = pages;

/** A snapshot is ready only after the shell's portfolio load has settled.
 *  Deep links to snapshot-fed screens wait for it instead of opening empty. */
function snapshotReady(s: InsightSnapshot | null): boolean {
  return s !== null && (s.complete || s.settled === true);
}

/** Push-flows that need a loaded portfolio before they render (send/swap
 *  pick tokens from it). Insight and classification open immediately and show
 *  their own loading skeleton while the background portfolio read settles. */
const SNAPSHOT_SCREENS: ReadonlySet<Screen> = new Set(["tokens", "send", "swap"]);

/** Tab root a pushed screen belongs to on a cold load or refresh. */
function baseTabOf(screen: Screen): Screen {
  if (screen === "asset-classification") return "insight";
  if (screen === "fiat-transfer" || screen === "topup") return "money";
  return "home";
}

const TAB_ROOT_LIST: readonly TabKey[] = ["home", "money", "explore", "insight", "profile"];

export default function App() {
  const [screen, setScreen] = useState<Screen>("login");
  // False until the first post-auth route is applied from the URL: the shell
  // stays on the loader so a reload on /money, /insight or an overlay never
  // paints Home first and opens the real page directly.
  const [routeSettled, setRouteSettled] = useState(false);
  // Tab roots mount once on first visit and then stay mounted (hidden when
  // inactive), so switching tabs back never replays their loading screens.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<Screen>>(() => new Set());
  // Third-party SSO request (?redirect_uri=…): Login handles it even when logged
  // in (consent flow) — otherwise a logged-in user landing here would sit on Home
  // with the request silently ignored.
  const [ssoRequest] = useState(readSsoParams);
  // Auth-in-a-new-tab (`?popup=login&origin=…&client_id=…`): the tab stays on
  // the login screen to authenticate (and create a PID if missing), then mints a
  // pid_code for the opener. Survives the OAuth round-trip via sessionStorage.
  const [loginContext] = useState(readLoginContext);
  // Popup sign request (`?popup=<action>&origin=…` opened by a dapp): the
  // approval screen takes over the whole app — never the normal wallet flow.
  // (`?popup=login` stays on the normal flow; Login delivers via popup.)
  const [popupRequest] = useState(() => {
    const p = readPopupParams();
    return p && p.action !== "login" ? p : null;
  });
  // Third-party embed (`?embed=1&origin=…`): the wallet renders inside a dapp's
  // iframe. No inline signer — writes open the PeridotID popup; reads use the
  // read-only bearer the parent hands over.
  const [embedParams] = useState(readEmbedParams);
  const embed = useEmbedBridge(embedParams);

  // Built in-state (not module scope): any 401 outside /v1/auth/* kicks back
  // to login instead of stranding the app on a dead session. Idempotent —
  // the login screen makes no auto-auth calls outside SSO, so no loops.
  const [peridot] = useState(() => {
    if (embedParams) return createEmbedClient(API_BASE_URL);
    // A 401 usually only means the 15m access token aged out while the refresh
    // cookie is still good — refreshing keeps the user on the screen they were
    // on. refreshSession() keeps it to one rotation per browser.
    return Peridot({
      baseUrl: API_BASE_URL,
      historyStore,
      cache: { tier: "memory" },
      // Same network as the API origin, so the SDK resolves the matching
      // Solana registry row (mainnet rows on mainnet, test rows on testnet).
      env: BOOT_NETWORK_MODE === "testnet" ? "sandbox" : "production",
      // Chains/RPC resolved from the API registry.
      // First-party origin: inline ceremonies are legitimate here (this IS the
      // trusted DOM). Third-party dapps omit the signer and use the popup.
      passkeySigner: new BrowserPasskeySigner(),
      onUnauthorized: (): Promise<boolean> => {
        // Return true only when the cookie was actually rotated: the SDK then
        // replays the failed read once, so the screen recovers in place.
        return refreshSession(() => peridot.auth.refresh()).then((res) => {
          if (res === true) return true;
          session.setStepUp(res === "step-up");
          setScreen("login");
          return false;
        });
      },
    });
  });
  // Feed the delegated bearer into the client once the parent sends it.
  useEffect(() => {
    if (embed.bearer) peridot.setBearer(embed.bearer);
  }, [embed.bearer, peridot]);
  const session = useSessionBootstrap(peridot, {
    loginContext,
    setScreen,
    paused: !!embedParams && !embed.bearer,
    expectedPid: popupRequest?.expectedPid ?? null,
  });
  // Portfolio lives above the tabs so every snapshot-fed screen (/insight,
  // /send, /swap, /tokens, classification) loads on its own — opening a deep
  // link never depends on Home having been visited first.
  const portfolio = usePortfolioData(peridot, screen === "home", session.authed);
  const gate = useStartupGate();
  const offline = useOffline();
  useEffect(() => {
    if (!routeSettled || !isTabRootScreen(screen)) return;
    setVisitedTabs((prev) => (prev.has(screen) ? prev : new Set(prev).add(screen)));
  }, [routeSettled, screen]);
  useEffect(() => {
    if (!session.authed) setVisitedTabs(new Set());
  }, [session.authed]);
  // Web Audio starts on the first real gesture; StrictMode remounts re-attach
  // the listeners without ever creating a second player.
  useEffect(() => {
    const offUnlock = installSoundUnlock();
    const offInputs = installInteractionSounds();
    return () => {
      offUnlock();
      offInputs();
    };
  }, []);
  useSessionSync({
    bootstrap: session.bootstrap,
    disabled: !!popupRequest || !!loginContext || !!embedParams,
    isAuthed: session.authed,
  });

  // Address bar mirrors the screen (no router library): a page is linkable and
  // Back works. Auth screens are skipped — their URL carries query params
  // (?popup=, ?redirect_uri=, ?pid_code=) that must survive untouched.
  const urlOwned = !popupRequest && !embedParams && !loginContext;
  const [deepLink] = useState(() => (urlOwned ? screenOf(window.location.pathname) : null));
  // Agent payment review links survive login across every method: the live
  // pathname for same-page methods, the same-tab pending link after a full
  // OAuth redirect (validated path, same network mode).
  const [agentRoute] = useState(() =>
    urlOwned ? resolveAgentPaymentLink(window.location.pathname, BOOT_NETWORK_MODE) : null,
  );
  const [agentPaymentId, setAgentPaymentId] = useState<string | null>(() => agentRoute?.id ?? null);
  // MCP consent links survive login the same way (L3): live query for same-page
  // methods, same-tab pending UUID + network mode after Google returns to `/`.
  const [consentRequestId] = useState(() =>
    urlOwned ? resolveConsentLink(window.location.pathname, window.location.search, BOOT_NETWORK_MODE) : null,
  );
  // A shared /token/<slug> or /token/<slug>/history link: the coin needs Home's
  // loaded balances, so the slug waits here until Home reports that coin exists.
  const initialCoinRoute = useRef(urlOwned ? coinRouteOf(window.location.pathname) : null).current;
  const [pendingCoinSlug, setPendingCoinSlug] = useState<string | null>(initialCoinRoute?.slug ?? null);
  const [pendingCoinScreen, setPendingCoinScreen] = useState<"coin-detail" | "coin-history">(
    initialCoinRoute?.screen ?? "coin-detail",
  );
  const deepApplied = useRef(false);
  useEffect(() => {
    if (!session.authed) return;
    // Auth screens own the URL (popup login/SSO/embed): there is no route to
    // resolve, and Login stays on screen — settle immediately or the shell
    // loader (`authed && !routeSettled`) would cover it forever.
    if (!urlOwned) { setRouteSettled(true); return; }
    if (deepApplied.current) { setRouteSettled(true); return; }
    // Post-auth routing (bootstrap/routeAfterAuth) sets the landing screen
    // asynchronously; stay on the loader instead of flashing Home.
    if (screen === "login") return;
    if (consentRequestId) {
      const step = consentResumeStep({
        consentRequestId,
        screen,
        authed: session.authed,
        applied: deepApplied.current,
        mode: BOOT_NETWORK_MODE,
      });
      if (step.action === "mark") {
        deepApplied.current = true;
      } else if (step.action === "apply") {
        if (window.location.pathname + window.location.search !== step.target) {
          window.history.replaceState({}, "", step.target);
        }
        setStack([]);
        setScreen("consent");
      }
      setRouteSettled(true);
      return;
    }
    if (agentRoute) {
      if (screen !== "home") {
        if (screen === agentRoute.screen) deepApplied.current = true;
        setRouteSettled(true);
        return;
      }
      deepApplied.current = true;
      setAgentPaymentId(agentRoute.id);
      setScreen("home");
      setStack([agentRoute.screen]);
      clearAgentPaymentLink();
      setRouteSettled(true);
      return;
    }
    if (!deepLink) {
      // A shared /token/<slug> link resolves from the shell portfolio below;
      // keep the loader until that coin opens instead of falling through Home.
      if (pendingCoinSlug && !deepApplied.current) return;
      setRouteSettled(true);
      return;
    }
    if (screen !== "home") {
      // Already on the landing screen the link asks for (e.g. /setup): done.
      if (deepLink === screen) deepApplied.current = true;
      setRouteSettled(true);
      return;
    }
    // Screens fed by the portfolio snapshot wait for its first settled read
    // on the loader (never on Home).
    if (SNAPSHOT_SCREENS.has(deepLink) && !snapshotReady(portfolio.snapshot)) return;
    deepApplied.current = true;
    if (isTopLevelScreen(deepLink)) {
      setScreen(deepLink);
      setRouteSettled(true);
      return;
    }
    // Pushed screens live in the overlay stack over their tab root: a cold load
    // or refresh opens that overlay on the tab it belongs to.
    setScreen(baseTabOf(deepLink));
    setStack([deepLink]);
    setRouteSettled(true);
  }, [agentRoute, consentRequestId, deepLink, pendingCoinSlug, portfolio.snapshot, session.authed, screen, urlOwned]);
  useEffect(() => {
    if (!urlOwned || session.bootstrapping) return;
    if (!session.authed) {
      // Signed out: a deep link has nothing to show — except a consent link,
      // whose `?request=` is the pending authorization, and an agent payment
      // link, whose path resumes after login under the same tab.
      if (
        window.location.pathname !== "/" &&
        window.location.pathname !== "/consent" &&
        agentPaymentRouteOf(window.location.pathname) === null
      ) {
        window.history.replaceState({}, "", "/");
      }
      return;
    }
    if (!routeSettled) return;
  }, [routeSettled, session.authed, session.bootstrapping, urlOwned]);
  useEffect(() => {
    if (!urlOwned) return;
    const onPop = () => {
      const agentRoute = agentPaymentRouteOf(window.location.pathname);
      if (agentRoute) {
        deepApplied.current = true;
        setPendingCoinSlug(null);
        setAgentPaymentId(agentRoute.id);
        setScreen("home");
        setStack([agentRoute.screen]);
        return;
      }
      const coinRoute = coinRouteOf(window.location.pathname);
      if (coinRoute) {
        setPendingCoinSlug(coinRoute.slug);
        setPendingCoinScreen(coinRoute.screen);
        setStack([]);
        const stored = window.history.state?.screen;
        setScreen(isTabRootScreen(stored as Screen) ? (stored as Screen) : "explore");
        return;
      }
      const next = screenOf(window.location.pathname);
      if (!next) return;
      setPendingCoinSlug(null);
      if (!isTopLevelScreen(next)) {
        // Back onto a pushed path: re-open it as an overlay, same as a cold load.
        deepApplied.current = true;
        const stored = window.history.state?.screen;
        const base = isTabRootScreen(stored as Screen) ? (stored as Screen) : "home";
        setScreen((current) => next === "asset-classification" && current === "insight" ? "insight" : base);
        setStack([next]);
        return;
      }
      setStack([]);
      setScreen(next);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [urlOwned]);

  const [fiatItem, setFiatItem] = useState<FiatItem | null>(null);
  const [ledgerItem, setLedgerItem] = useState<FiatLedgerItem | null>(null);
  const [coin, setCoin] = useState<Coin | null>(null);
  // Coin detail keeps the latest portfolio row for this coin: a cold reload
  // opens it from cached/partial Home data, then Home finishes loading and
  // replaces the coin with its image, market and price (same for History).
  useEffect(() => {
    if (!coin || !portfolio.snapshot) return;
    const slug = coinSlug(coin.key);
    const fresh = portfolio.snapshot.coins.find((c) => coinSlug(c.key) === slug);
    if (fresh && fresh !== coin) setCoin(fresh);
  }, [coin, portfolio.snapshot]);

  // Overlay stack: pushes render as opaque overlays over the sm content box
  // instead of replacing the tab root beneath (chrome stays visible). pop()
  // doubles as overlay dismiss for every screen's onDone — and remounts the
  // base (epoch) so data is exactly as fresh as the old replace-navigation.
  const [stack, setStack] = useState<Screen[]>([]);
  const [epoch, setEpoch] = useState(0);
  const [chromeEpoch, setChromeEpoch] = useState(0);
  const [swapIntent, setSwapIntent] = useState<{ sellMint?: string; buyMint?: string; amount?: string } | null>(null);
  const push = useCallback((s: Screen) => setStack((prev) => [...prev, s]), []);
  // Closing an overlay no longer remounts the base screen (that replayed every
  // loader); it refreshes chrome and lets retained screens revalidate in place.
  const pop = useCallback(() => {
    setStack((prev) => prev.slice(0, -1));
    setChromeEpoch((n) => n + 1);
    dispatchRevalidate();
  }, []);
  // Swap can receive a pair from Insight's rebalance rows; Home/header opens
  // the plain flow and clears any stale intent.
  const openSwap = useCallback((intent?: { sellMint?: string; buyMint?: string; amount?: string }) => {
    setSwapIntent(intent ?? null);
    push("swap");
  }, [push]);
  const goTab = useCallback((t: TabKey) => {
    setStack([]);
    setScreen(t);
    // A tab is a real destination: push its path so Back returns to the
    // previous tab instead of leaving the app.
    if (urlOwned && window.location.pathname !== pathOf(t)) {
      window.history.pushState({ screen: t }, "", pathOf(t));
    }
  }, [urlOwned]);
  // Address bar: the tab root owns the path, but a pushed screen with an
  // address of its own writes it instead (receive → /receive, coin detail →
  // /token/<key>, /insight), so the page is linkable and Back closes it.
  // Pushed overlays that share the root's path (settings, detail sheets) are
  // rewritten in place, so Back never returns to a screen with no payload.
  useEffect(() => {
    if (!urlOwned || session.bootstrapping || !session.authed) return;
    if (consentOwnsAddressBar({ consentRequestId, consentApplied: deepApplied.current, screen })) return;
    const top = stack[stack.length - 1];
    const isCoin = top === "coin-detail" && coin !== null;
    const isCoinHistory = top === "coin-history" && coin !== null;
    const isAgentReview = top === "agent-payment" && agentPaymentId !== null;
    const path = isCoin
      ? coinPath(coinSlug(coin.key))
      : isCoinHistory
        ? coinHistoryPath(coinSlug(coin.key))
        : isAgentReview
          ? agentPaymentPath(agentPaymentId)
          : top
            ? pathOf(top)
            : pathOf(screen);
    const ownEntry = path !== pathOf(screen);
    // A shared /token/<slug> link is still loading its balances: keep the
    // address until Home opens the coin (or the user leaves the tab).
    const pendingCoinPath =
      pendingCoinSlug === null
        ? null
        : pendingCoinScreen === "coin-history"
          ? coinHistoryPath(pendingCoinSlug)
          : coinPath(pendingCoinSlug);
    const stillLoadingLink =
      !isCoin && !isCoinHistory && top === undefined && screen === "home" && pendingCoinSlug !== null;
    if (stillLoadingLink && pendingCoinPath !== null && window.location.pathname === pendingCoinPath) return;
    // A cold link to any other screen (top-level tab, pushed overlay, /insight
    // while Home loads the first snapshot): keep the address until the
    // deep-link effect lands on it or mounts the overlay.
    const pendingDeepLink =
      deepLink !== null &&
      deepLink !== "home" &&
      top === undefined &&
      screen === "home" &&
      window.location.pathname === pathOf(deepLink);
    if (pendingDeepLink) return;
    // A cold or resumed agent payment link keeps its exact address until the
    // overlay opens with its request id.
    const pendingAgentLink =
      agentRoute !== null &&
      !deepApplied.current &&
      window.location.pathname === (agentRoute.id ? agentPaymentPath(agentRoute.id) : pathOf("agent-payments"));
    if (pendingAgentLink) return;
    if (window.location.pathname === path) return;
    if (ownEntry) window.history.pushState({ screen }, "", path);
    else window.history.replaceState({ screen }, "", path);
  }, [agentPaymentId, agentRoute, coin, consentRequestId, pendingCoinScreen, pendingCoinSlug, routeSettled, screen, session.authed, session.bootstrapping, stack, urlOwned]);

  // Persistent shell chrome (top bar + tab bar/sidebar) mounts on tab roots
  // only — pushes render chromeless, as before.
  const isTabRoot = screen === "home" || screen === "money" || screen === "explore" || screen === "insight" || screen === "profile";
  const three = useThreeColumn();
  // Same breakpoint as the tab bar: past it the sidebar carries the brand and
  // the profile, so the phone header is gone rather than stacked on top.
  const wide = useWideLayout();

  // The stack only lives under tab roots: leaving them (login, provisioning)
  // drops any stale overlay so it can never resurface on the next identity.
  useEffect(() => {
    if (!isTabRoot) setStack([]);
  }, [isTabRoot]);

  // Push overlays are fixed over the page: freeze the document behind them so
  // the content under the overlay cannot scroll away.
  useEffect(() => {
    document.body.style.overflow = stack.length > 0 ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [stack.length]);

  const openPasskey = useCallback(() => {
    push("passkey");
  }, [push]);

  const openFiatDetail = useCallback(
    (item: FiatItem) => {
      setFiatItem(item);
      push("fiat-detail");
    },
    [push],
  );

  const openCoin = useCallback(
    (item: Coin, target: "coin-detail" | "coin-history" = "coin-detail") => {
      setCoin(item);
      setStack((prev) =>
        target === "coin-history" ? [...prev, "coin-detail", "coin-history"] : [...prev, "coin-detail"],
      );
    },
    [],
  );

  // Shared /token/<slug> (or /history) links resolve right here from the
  // shell-owned portfolio — they never depend on Home being mounted first.
  const attemptedCoinSlug = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingCoinSlug) { attemptedCoinSlug.current = null; return; }
    if (!session.authed) return;
    const openResolved = (item: Coin) => {
      const base = routeSettled && isTabRootScreen(screen) ? screen : "explore";
      deepApplied.current = true;
      setCoin(item);
      setPendingCoinSlug(null);
      setScreen(base);
      setStack(pendingCoinScreen === "coin-history" ? ["coin-detail", "coin-history"] : ["coin-detail"]);
      setRouteSettled(true);
    };
    const hit = portfolio.coins.find((c) => coinSlug(c.key) === pendingCoinSlug);
    if (hit) { openResolved(hit); return; }
    // A held coin must resolve from the wallet's own balances, so wait for the
    // portfolio read to settle before falling back to explore metadata.
    if (!portfolio.snapshot.complete && !portfolio.snapshot.settled) return;
    const slug = pendingCoinSlug;
    if (attemptedCoinSlug.current === slug) return;
    attemptedCoinSlug.current = slug;
    let alive = true;
    exploreDetail(slug)
      .then((detail) => { if (alive) openResolved(exploreCoinFromDetail(detail)); })
      .catch(() => {
        if (!alive) return;
        deepApplied.current = true;
        setPendingCoinSlug(null);
        setScreen("explore");
        setRouteSettled(true);
      });
    return () => { alive = false; };
  }, [pendingCoinSlug, pendingCoinScreen, portfolio.coins, portfolio.snapshot.complete, portfolio.snapshot.settled, routeSettled, screen, session.authed]);

  const openLedgerDetail = useCallback(
    (item: FiatLedgerItem) => {
      setLedgerItem(item);
      push("fiat-ledger-detail");
    },
    [push],
  );

  // Top-of-stack overlay screen. Every push keeps its existing onDone
  // contract — Back buttons dismiss the overlay with zero screen changes.
  const renderOverlay = () => {
    const top = stack[stack.length - 1];
    switch (top) {
      case "send":
        return <Send onDone={pop} snapshot={portfolio.snapshot} />;
      case "stocks":
        return <Stocks onDone={pop} onOpenCoin={openCoin} />;
      case "etfs":
        return <Etfs onDone={pop} onOpenCoin={openCoin} />;
      case "fiat-transfer":
        return <FiatTransfer onDone={pop} />;
      case "receive":
        return <Receive onDone={pop} />;
      case "swap":
        return (
          <Swap
            onDone={() => { setSwapIntent(null); pop(); }}
            snapshot={portfolio.snapshot}
            initialSellMint={swapIntent?.sellMint}
            initialBuyMint={swapIntent?.buyMint}
            initialAmount={swapIntent?.amount}
          />
        );
      case "asset-classification":
        return <AssetClassification onDone={pop} snapshot={portfolio.snapshot} />;
      case "tokens":
        return <AllTokens onDone={pop} snapshot={portfolio.snapshot} onOpenCoin={openCoin} />;
      case "topup":
        return <Topup onDone={pop} />;
      case "passkey":
        return <Passkey onDone={pop} />;
      case "settings":
        return (
          <Settings
            goChains={() => push("chains")}
            goPasskeys={openPasskey}
            goSessions={() => push("sessions")}
            goConnected={() => push("connected")}
            goAppConnections={() => push("app-connections")}
            goAiAssistants={() => push("ai-assistants")}
            goAgentPayments={() => push("agent-payments")}
            onDone={pop}
            onLogout={logout}
          />
        );
      case "edit-profile":
        return <EditProfile onDone={pop} />;
      case "chains":
        return <Chains onDone={pop} />;
      case "sessions":
        return <Sessions onDone={pop} />;
      case "connected":
        return <ConnectedAccounts onDone={pop} />;
      case "app-connections":
        return <AppConnections onDone={pop} />;
      case "ai-assistants":
        return <AiAssistants onDone={pop} />;
      case "agent-payments":
        return (
          <AgentPayments
            onDone={pop}
            onOpenReview={(id) => {
              setAgentPaymentId(id);
              push("agent-payment");
            }}
          />
        );
      case "agent-payment":
        return (
          <AgentPaymentReview
            key={agentPaymentId ?? "none"}
            id={agentPaymentId}
            onDone={pop}
            onOpenInbox={() => push("agent-payments")}
          />
        );
      case "coin-detail":
        // Same rule as every detail push: a missing payload never strands a
        // bare overlay — fallback with a working Close that pops the stack.
        return coin ? (
          <CoinDetail
            coin={coin}
            onDone={pop}
            goSend={() => push("send")}
            goReceive={() => push("receive")}
            goHistory={() => push("coin-history")}
            heldCoins={portfolio.snapshot?.coins ?? []}
          />
        ) : (
          <NullOverlayFallback label="Coin detail" onClose={pop} />
        );
      case "coin-history":
        return coin ? (
          <CoinHistory coin={coin} onDone={pop} />
        ) : (
          <NullOverlayFallback label="History" onClose={pop} />
        );
      case "fiat-detail":
        return fiatItem ? (
          <FiatDetail item={fiatItem} onDone={pop} />
        ) : (
          <NullOverlayFallback label="Fiat detail" onClose={pop} />
        );
      case "fiat-ledger-detail":
        return ledgerItem ? (
          <FiatLedgerDetail item={ledgerItem} onDone={pop} />
        ) : (
          <NullOverlayFallback label="Ledger detail" onClose={pop} />
        );
      default:
        return undefined;
    }
  };

  const logout = useCallback(async () => {
    try {
      await peridot.auth.logout();
    } catch {
      // best-effort: still clear the UI session even if the server call fails
    } finally {
      forgetApiCache();
      stopAllSounds();
      play("signed-out");
      session.setAuthed(false);
      setAgentPaymentId(null);
      setScreen("login");
    }
  }, [peridot, session]);

  // Profile popover switched identity: drop the overlay stack, drop cached
  // display reads, and re-bootstrap onto the new account. Bumping epoch is what
  // makes it visible: it remounts the base (fresh data) and changes the header's
  // refreshKey, so the avatar/name are re-read instead of keeping the previous
  // identity's cached profile.
  const switchDone = useCallback(() => {
    setStack([]);
    setAgentPaymentId(null);
    setVisitedTabs(new Set());
    setEpoch((n) => n + 1);
    forgetApiCache();
    session.reloadSession();
    // The portfolio now lives above the tabs; remounting Home no longer
    // re-reads it, so force a fresh read for the new identity.
    void portfolio.load();
  }, [portfolio.load, session]);

  // Embedded and not yet authenticated: ask the parent to run the login popup.
  if (embedParams && !embed.bearer) {
    return <EmbedConnect onConnect={embed.requestLogin} />;
  }

  // Paint first, complete later: the branded loader shows instantly (system
  // fallbacks) while fonts download and the session check runs in parallel.
  // fontError skips the font wait; gateForced opens after 8s no matter what.
  if ((session.bootstrapping || (!gate.fontsLoaded && !gate.fontError)) && !gate.gateForced) {
    return <LoadingScreen />;
  }
  // Logged in but the URL route is still resolving: keep the loader, never
  // mount Home as a placeholder before the requested screen/overlay appears.
  if (session.authed && !routeSettled) {
    return <LoadingScreen />;
  }

  return (
    <AppContext.Provider value={{ peridot }}>
      <a
        href="#wallet-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-foreground focus:px-3 focus:py-2 focus:text-sm focus:text-background"
      >
        Skip to content
      </a>
      <div style={flatten([styles.safe, { backgroundColor: theme.colors.background }])} className="flex flex-col">
          {offline && session.authed && (
            // Offline boot reads the last saved copy (device-tier cache); the
            // banner is the honest label on those numbers, not a blocker.
            <div
              role="status"
              className="border-b border-border bg-card px-4 py-2 text-center font-sans text-xs text-muted-foreground"
            >
              Offline — showing the data saved on this device. Balances, prices and history may be out of date.
            </div>
          )}
          {popupRequest ? (
            session.authed ? (
              <Approve
                popup={popupRequest}
                onNeedAuth={(reason) => {
                  session.setStepUp(reason === "step-up");
                  session.setAuthed(false);
                }}
              />
            ) : (
              // No session in this popup window: sign in here first, then the
              // approval resumes (popup params are persisted across the OAuth
              // round-trip by readPopupParams).
              <Login
                onLoggedIn={() => {
                  // The login card reads/caches accounts() while signed out; a
                  // stale empty list makes the approval see no approver and
                  // bounce straight back here. Drop cached reads first.
                  peridot.cache.clear();
                  session.setStepUp(false);
                  session.setAuthed(true);
                }}
                stepUp={session.stepUp}
              />
            )
        ) : screen === "login" ? (
          // Standalone login (plain, SSO entry, auth-in-a-new-tab): full-bleed
          // public page. The in-column Login below then only serves the
          // authed SSO consent overlay over the app.
          <Login
            onLoggedIn={loginContext ? () => {} : session.handleLoggedIn}
            loginContext={loginContext}
            stepUp={session.stepUp}
          />
        ) : screen === "consent" ? (
          // MCP client consent: full-bleed like login, because the visitor may
          // have arrived with no session and must authenticate first.
          <Consent />
        ) : (
          <AppColumn
            side={
              isTabRoot ? (
                <TabBar
                  current={screen}
                  go={goTab}
                  variant={three ? "rail" : "auto"}
                  refreshKey={`${screen}-${epoch}-${chromeEpoch}`}
                  onSwitched={switchDone}
                />
              ) : undefined
            }
            info={
              isTabRoot && three ? (
                <InfoRail onProfile={() => goTab("profile")} onSwitched={switchDone} refreshKey={`${screen}-${epoch}-${chromeEpoch}`} />
              ) : undefined
            }
            overlay={isTabRoot ? renderOverlay() : undefined}
          >
            <div key={epoch} style={styles.base} id="wallet-main" className="flex flex-col">
              {ssoRequest && (
                <Login
                  onLoggedIn={loginContext ? () => {} : session.handleLoggedIn}
                  loginContext={loginContext}
                  stepUp={session.stepUp}
                />
              )}
              {TAB_ROOT_LIST.map((tab) =>
                visitedTabs.has(tab) || screen === tab ? (
                  <div key={tab} style={{ display: screen === tab ? undefined : "none" }} className="flex flex-col">
                    {tab === "home" && (
                      <Home
                        data={portfolio}
                        goSend={() => push("send")}
                        goReceive={() => push("receive")}
                        goSwap={() => openSwap()}
                        goInsight={() => goTab("insight")}
                        goTokens={() => push("tokens")}
                        goPasskeys={openPasskey}
                        goAddProvider={() => push("connected")}
                        goAiAssistants={() => push("ai-assistants")}
                        onOpenCoin={openCoin}
                      />
                    )}
                    {tab === "money" && (
                      <Money
                        active={screen === "money"}
                        goSend={() => push("fiat-transfer")}
                        goTopup={() => push("topup")}
                        onSelectFiat={openFiatDetail}
                        onSelectLedger={openLedgerDetail}
                      />
                    )}
                    {tab === "explore" && <Explore onOpenCoin={openCoin} onOpenStocks={() => push("stocks")} onOpenEtfs={() => push("etfs")} />}
                    {tab === "insight" && (
                      <Insight
                        snapshot={portfolio.snapshot}
                        onRetry={() => void portfolio.load()}
                        onGoHome={() => goTab("home")}
                        onOpenClassification={() => push("asset-classification")}
                        onSwap={openSwap}
                        onOpenAiAssistants={() => push("ai-assistants")}
                      />
                    )}
                    {tab === "profile" && (
                      <Profile
                        onLogout={logout}
                        goEditProfile={() => push("edit-profile")}
                        goSettings={() => push("settings")}
                        goInsight={() => goTab("insight")}
                        onSwitched={switchDone}
                        onAddAccount={() => setScreen("login")}
                      />
                    )}
                  </div>
                ) : null,
              )}
              {screen === "provisioning" && <Provisioning onContinue={() => goTab("home")} />}
            </div>
          </AppColumn>
        )}
        <OverlayHost
          toast={{
            side: "top",
            align: "end",
            "aria-label": "Notifications",
            children: (t) => <ToastBody type={t.type} />,
          }}
        />
      </div>
    </AppContext.Provider>
  );
}

const styles = StyleSheet.create({
  // The document scrolls: the shell fills #root's viewport minimum (base.css)
  // and never caps it.
  safe: { flex: 1 },
  base: { minHeight: 0 },
});

/** ANT-341 FR4: stranded-screen guard — a detail overlay pushed with a null
 * payload renders an explicit fallback with a working Close (pops the stack)
 * instead of a bare undefined overlay. */
function NullOverlayFallback({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <div style={styles.base} className="flex flex-col">
      <span style={{ fontSize: 18, fontWeight: "700" }}>{label} unavailable</span>
      <span style={{ fontSize: 14, opacity: 0.7 }}>This item is no longer available.</span>
      <UIButton title="Close" onPress={onClose} variant="primary" sfx="close" />
    </div>
  );
}
