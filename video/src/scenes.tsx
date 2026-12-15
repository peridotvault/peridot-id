import React from "react";
import { AbsoluteFill, Easing, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { C } from "./theme";
import { manrope, host } from "./fonts";
import { BrandHeader, Check, clamp, FadeIn, Kick, Panel, Reveal, Sfx, TokenIcon, useEnter } from "./anim";

const PAD: React.CSSProperties = { padding: "150px 72px 170px" };

function Shell({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <AbsoluteFill style={{ ...PAD, display: "flex", flexDirection: "column", ...style }}>
      {children}
    </AbsoluteFill>
  );
}

function Headline({ children, size = 94, delay = 10 }: { children: React.ReactNode; size?: number; delay?: number }) {
  return (
    <Reveal delay={delay} distance={28}>
      <h1
        style={{
          margin: 0,
          fontFamily: host,
          fontSize: size,
          lineHeight: 1.04,
          letterSpacing: "-0.035em",
          fontWeight: 600,
          color: C.fg,
          textWrap: "balance",
        }}
      >
        {children}
      </h1>
    </Reveal>
  );
}

function Body({ children, delay = 24, style }: { children: React.ReactNode; delay?: number; style?: React.CSSProperties }) {
  return (
    <Reveal delay={delay} distance={22}>
      <p
        style={{
          margin: 0,
          fontFamily: manrope,
          fontSize: 36,
          lineHeight: 1.35,
          color: C.body,
          textWrap: "balance",
          ...style,
        }}
      >
        {children}
      </p>
    </Reveal>
  );
}

/* ---------------------------------- scene 1 --------------------------------- */

function KeyGlyph({ size = 46 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <circle cx="8.2" cy="12" r="3.6" stroke={C.fg} strokeWidth="1.8" />
      <path d="M11.6 12h9.2M17.6 12v3.2M20.4 12v2.4" stroke={C.fg} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function HookScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const orbit = spring({ frame: Math.max(0, frame - 95), fps, config: { damping: 200 }, durationInFrames: 36 });
  const iconData = [
    { name: "Phantom", src: "phantom.svg", x: 150 },
    { name: "MetaMask", src: "metamask.svg", x: 540 },
    { name: "Passkey", src: "", x: 930 },
  ];
  return (
    <Shell>
      <Sfx name="whoosh" volume={0.1} />
      <Reveal delay={0} distance={20}>
        <BrandHeader />
      </Reveal>
      <div style={{ marginTop: 190 }}>
        <Reveal delay={10} distance={20}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 12, borderRadius: 999, border: `1px solid ${C.border}`, background: "rgba(255,255,255,0.035)", padding: "12px 22px", marginBottom: 36 }}>
            <span style={{ width: 10, height: 10, borderRadius: 99, background: C.accent, boxShadow: `0 0 18px ${C.accent}` }} />
            <span style={{ fontFamily: manrope, fontSize: 28, fontWeight: 600, color: C.body }}>PeridotID × CoinGecko</span>
          </div>
        </Reveal>
        <Headline size={116} delay={18}>
          One identity.
          <br />
          <span style={{ color: C.accent }}>Every wallet.</span>
        </Headline>
        <div style={{ marginTop: 38 }}>
          <Body delay={34} style={{ fontSize: 38, maxWidth: 840 }}>
            A passkey wallet with multiwallet, Insight, forecast and rebalance — all on Solana.
          </Body>
        </div>
      </div>

      <div style={{ marginTop: "auto", position: "relative", height: 500 }}>
        <svg width="936" height="260" viewBox="0 0 936 260" style={{ position: "absolute", left: 0, top: 80, overflow: "visible" }}>
          {iconData.map((it, i) => {
            const p = spring({ frame: Math.max(0, frame - 120 - i * 12), fps, config: { damping: 200 }, durationInFrames: 34 });
            return (
              <path
                key={it.name}
                d={`M ${it.x} 22 C ${it.x} 120, 468 120, 468 230`}
                fill="none"
                stroke="rgba(135,238,131,0.36)"
                strokeWidth="2"
                pathLength={1}
                strokeDasharray={1}
                strokeDashoffset={1 - p}
              />
            );
          })}
        </svg>
        {iconData.map((it, i) => {
          const p = spring({ frame: Math.max(0, frame - 70 - i * 10), fps, config: { damping: 200, stiffness: 130 }, durationInFrames: 28 });
          return (
            <div
              key={it.name}
              style={{
                position: "absolute",
                left: it.x - 50,
                top: 20,
                width: 100,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 14,
                opacity: p,
                transform: `translateY(${interpolate(p, [0, 1], [24, 0])}px) scale(${interpolate(p, [0, 1], [0.9, 1])})`,
              }}
            >
              <div style={{ width: 92, height: 92, borderRadius: 28, border: `1px solid ${C.border}`, background: C.panel2, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 20px 50px rgba(0,0,0,0.35)" }}>
                {it.src ? <Img src={staticFile(it.src)} style={{ width: 54, height: 54, objectFit: "contain" }} /> : <KeyGlyph size={46} />}
              </div>
              <span style={{ fontFamily: manrope, fontSize: 26, fontWeight: 500, color: C.muted }}>{it.name}</span>
            </div>
          );
        })}
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: 320,
            transform: `translateX(-50%) translateY(${interpolate(orbit, [0, 1], [34, 0])}px) scale(${interpolate(orbit, [0, 1], [0.94, 1])})`,
            opacity: orbit,
            display: "flex",
            alignItems: "center",
            gap: 16,
            padding: "22px 34px",
            borderRadius: 26,
            border: `1px solid rgba(135,238,131,0.32)`,
            background: "rgba(52,155,101,0.13)",
            boxShadow: "0 24px 70px rgba(0,0,0,0.35)",
          }}
        >
          <span style={{ width: 12, height: 12, borderRadius: 99, background: C.accent, boxShadow: `0 0 18px ${C.accent}` }} />
          <span style={{ fontFamily: manrope, fontSize: 42, fontWeight: 700, color: C.fg, letterSpacing: "-0.02em" }}>ifal@pid</span>
        </div>
      </div>
    </Shell>
  );
}

/* ---------------------------------- scene 2 --------------------------------- */

function WalletRow({
  icon,
  label,
  sub,
  linked,
  delay,
  highlight,
}: {
  icon: React.ReactNode;
  label: string;
  sub: string;
  linked: boolean;
  delay: number;
  highlight?: number;
}) {
  const frame = useCurrentFrame();
  const glow = highlight !== undefined ? interpolate(frame, [highlight - 20, highlight, highlight + 45], [0, 1, 0], clamp) : 0;
  return (
    <Reveal delay={delay} distance={22}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 22,
          padding: "24px 8px",
          borderTop: `1px solid ${C.line}`,
          background: `rgba(135,238,131,${glow * 0.05})`,
          borderRadius: 20,
        }}
      >
        <div style={{ width: 74, height: 74, borderRadius: 22, border: `1px solid ${C.border}`, background: C.elevated, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          {icon}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1 }}>
          <span style={{ fontFamily: manrope, fontSize: 34, fontWeight: 700, color: C.fg }}>{label}</span>
          <span style={{ fontFamily: manrope, fontSize: 26, color: linked ? C.muted : C.yellow }}>{sub}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {linked ? (
            <>
              <Check size={26} />
              <span style={{ fontFamily: manrope, fontSize: 25, fontWeight: 600, color: C.accent }}>Linked</span>
            </>
          ) : (
            <>
              <span style={{ width: 10, height: 10, borderRadius: 99, background: C.yellow }} />
              <span style={{ fontFamily: manrope, fontSize: 25, fontWeight: 600, color: C.yellow }}>Other account</span>
            </>
          )}
        </div>
      </div>
    </Reveal>
  );
}

export function MultiwalletScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const sheetIn = spring({ frame: Math.max(0, frame - 175), fps, config: { damping: 200 }, durationInFrames: 30 });
  const sheetOut = interpolate(frame, [310, 338], [1, 0], clamp);
  const sheetOpacity = sheetIn * sheetOut;
  const press = interpolate(frame, [268, 282, 300], [1, 0.965, 1], clamp);
  const success = frame >= 320;
  const successP = spring({ frame: Math.max(0, frame - 320), fps, config: { damping: 200 }, durationInFrames: 30 });
  return (
    <Shell>
      <Sfx name="uiSwitch" volume={0.16} at={178} />
      <Sfx name="ding" volume={0.13} at={334} />
      <Reveal delay={0} distance={20}>
        <BrandHeader />
      </Reveal>
      <div style={{ marginTop: 150 }}>
        <Kick>01 — Multiwallet</Kick>
        <Headline size={96} delay={10}>
          Use the wallets
          <br />
          you already own.
        </Headline>
        <div style={{ marginTop: 26 }}>
          <Body delay={24} style={{ fontSize: 34, maxWidth: 860 }}>
            Phantom and MetaMask, linked to the same PID.
          </Body>
        </div>
      </div>

      <Panel style={{ marginTop: 54, padding: 30, position: "relative", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <span style={{ fontFamily: manrope, fontSize: 28, fontWeight: 600, color: C.muted }}>Connected accounts</span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 10, padding: "10px 18px", borderRadius: 999, border: `1px solid ${C.border}`, background: "rgba(255,255,255,0.03)" }}>
            <span style={{ width: 8, height: 8, borderRadius: 99, background: C.accent }} />
            <span style={{ fontFamily: manrope, fontSize: 25, fontWeight: 600, color: C.fg }}>ifal@pid</span>
          </span>
        </div>
        <WalletRow icon={<Img src={staticFile("phantom.svg")} style={{ width: 44, height: 44 }} />} label="Phantom" sub="Solana · signs in to this PID" linked delay={30} />
        <WalletRow
          icon={<Img src={staticFile("metamask.svg")} style={{ width: 44, height: 44 }} />}
          label="MetaMask"
          sub={success ? "EVM · moved to this PID" : "EVM · linked to another PID"}
          linked={success}
          delay={44}
          highlight={320}
        />
        <WalletRow icon={<KeyGlyph size={38} />} label="Passkey" sub="Recovery login · device bound" linked delay={58} />
        {success && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: 38,
              pointerEvents: "none",
              boxShadow: `inset 0 0 0 ${2 * successP}px rgba(135,238,131,0.28)`,
            }}
          />
        )}
      </Panel>

      <div style={{ height: 228, marginTop: 16, position: "relative" }}>
        {sheetOpacity > 0.001 && (
          <div
            style={{
              opacity: sheetOpacity,
              transform: `translateY(${interpolate(sheetIn, [0, 1], [26, 0])}px) scale(${0.97 + sheetIn * 0.03})`,
              borderRadius: 28,
              border: `1px solid rgba(135,238,131,0.26)`,
              background: "#1e2421",
              padding: "24px 28px",
              boxShadow: "0 24px 70px rgba(0,0,0,0.55)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 10 }}>
              <Check size={28} color={C.accent} />
              <span style={{ fontFamily: manrope, fontSize: 30, fontWeight: 700, color: C.fg }}>Move MetaMask here?</span>
            </div>
            <p style={{ margin: "0 0 18px", fontFamily: manrope, fontSize: 25, lineHeight: 1.4, color: C.body }}>
              This wallet is linked to another account. Move it to use both wallets with this PID.
            </p>
            <div style={{ display: "flex", gap: 14 }}>
              <div style={{ flex: 1, textAlign: "center", padding: "14px 0", borderRadius: 16, border: `1px solid ${C.border}`, fontFamily: manrope, fontSize: 26, fontWeight: 600, color: C.muted }}>
                Cancel
              </div>
              <div
                style={{
                  flex: 1,
                  textAlign: "center",
                  padding: "14px 0",
                  borderRadius: 16,
                  background: C.primary,
                  fontFamily: manrope,
                  fontSize: 26,
                  fontWeight: 700,
                  color: "#06110b",
                  transform: `scale(${press})`,
                  boxShadow: "0 12px 36px rgba(52,155,101,0.34)",
                }}
              >
                Move wallet
              </div>
            </div>
          </div>
        )}
        {success && (
          <FadeIn delay={0} style={{ height: "100%", display: "flex", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
              <div style={{ width: 10, height: 10, borderRadius: 99, background: C.accent }} />
              <span style={{ fontFamily: manrope, fontSize: 31, fontWeight: 600, color: C.fg }}>Sign in with either wallet. Same identity.</span>
            </div>
          </FadeIn>
        )}
      </div>
    </Shell>
  );
}

/* ---------------------------------- scene 3 --------------------------------- */

function BalanceRow({
  icon,
  symbol,
  name,
  chain,
  amount,
  value,
  delay,
  bar,
}: {
  icon?: string;
  symbol: string;
  name: string;
  chain: string;
  amount: string;
  value: string;
  delay: number;
  bar: number;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: Math.max(0, frame - delay - 12), fps, config: { damping: 200 }, durationInFrames: 30 });
  return (
    <Reveal delay={delay} distance={20}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, padding: "15px 2px", borderTop: `1px solid ${C.line}` }}>
        <TokenIcon src={icon} symbol={symbol} size={52} />
        <div style={{ display: "flex", flexDirection: "column", gap: 3, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
            <span style={{ fontFamily: manrope, fontSize: 31, fontWeight: 700, color: C.fg }}>{symbol}</span>
            <span style={{ fontFamily: manrope, fontSize: 24, color: C.muted }}>{name}</span>
          </div>
          <div style={{ width: "100%", height: 6, borderRadius: 99, background: "rgba(255,255,255,0.07)", overflow: "hidden", marginTop: 6 }}>
            <div style={{ width: `${bar * p}%`, height: "100%", borderRadius: 99, background: `linear-gradient(90deg, ${C.primary}, ${C.accent})`, opacity: 0.85 }} />
          </div>
          <span style={{ fontFamily: manrope, fontSize: 23, color: C.dim, marginTop: 3 }}>{chain}</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
          <span style={{ fontFamily: manrope, fontSize: 29, fontWeight: 700, color: C.fg, fontVariantNumeric: "tabular-nums" }}>{amount}</span>
          <span style={{ fontFamily: manrope, fontSize: 24, color: C.muted, fontVariantNumeric: "tabular-nums" }}>{value}</span>
        </div>
      </div>
    </Reveal>
  );
}

export function BalancesScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const totalP = spring({ frame: Math.max(0, frame - 22), fps, config: { damping: 200 }, durationInFrames: 34 });
  const total = interpolate(totalP, [0, 1], [0, 4280.16], clamp);
  const chains = [
    { src: "chain-sol.png", label: "Solana" },
    { src: "chain-eth.png", label: "Ethereum" },
    { src: "chain-base.png", label: "Base" },
    { src: "chain-arb.png", label: "Arbitrum" },
    { src: "chain-bnb.png", label: "BNB" },
  ];
  return (
    <Shell>
      <Reveal delay={0} distance={20}>
        <BrandHeader />
      </Reveal>
      <div style={{ marginTop: 72 }}>
        <Kick>02 — Portfolio</Kick>
        <Headline size={92} delay={10}>
          Every balance.
          <br />
          One view.
        </Headline>
        <div style={{ marginTop: 26 }}>
          <Body delay={24} style={{ fontSize: 34 }}>
            Your smart account and linked wallets, side by side.
          </Body>
        </div>
      </div>

      <Panel style={{ marginTop: 34, padding: 28 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 10, padding: "12px 20px", borderRadius: 999, border: `1px solid ${C.border}`, background: C.elevated }}>
            <Img src={staticFile("phantom.svg")} style={{ width: 24, height: 24 }} />
            <Img src={staticFile("metamask.svg")} style={{ width: 24, height: 24 }} />
            <span style={{ fontFamily: manrope, fontSize: 25, fontWeight: 600, color: C.fg }}>All providers</span>
          </div>
          <span style={{ fontFamily: manrope, fontSize: 25, color: C.muted }}>Example portfolio</span>
        </div>
        <span style={{ fontFamily: manrope, fontSize: 27, color: C.muted }}>Total balance</span>
        <div style={{ fontFamily: manrope, fontSize: 68, fontWeight: 700, color: C.fg, letterSpacing: "-0.035em", marginTop: 2, fontVariantNumeric: "tabular-nums" }}>
          ${total.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14, marginBottom: 4 }}>
          {chains.map((c, i) => (
            <Reveal key={c.label} delay={40 + i * 6} distance={14}>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "8px 14px", borderRadius: 999, border: `1px solid ${C.border}`, background: "rgba(255,255,255,0.025)" }}>
                <Img src={staticFile(c.src)} style={{ width: 22, height: 22, borderRadius: 99, objectFit: "cover" }} />
                <span style={{ fontFamily: manrope, fontSize: 22, color: C.body }}>{c.label}</span>
              </div>
            </Reveal>
          ))}
        </div>
        <BalanceRow icon="sol.png" symbol="SOL" name="Solana" chain="Solana" amount="14.2 SOL" value="$782.40" delay={58} bar={72} />
        <BalanceRow icon="usdc.png" symbol="USDC" name="USD Coin" chain="Solana" amount="1,250.00" value="$1,250.00" delay={72} bar={90} />
        <BalanceRow icon="usdt.png" symbol="USDT" name="Tether" chain="Solana" amount="480.00" value="$480.00" delay={86} bar={55} />
        <BalanceRow icon="eth.png" symbol="ETH" name="Ethereum" chain="Ethereum · Base · Arbitrum" amount="0.84 ETH" value="$1,165.62" delay={100} bar={68} />
        <BalanceRow icon="bnb.png" symbol="BNB" name="BNB" chain="BNB Chain" amount="3.2 BNB" value="$602.14" delay={114} bar={44} />
      </Panel>
      <div style={{ marginTop: 26 }}>
        <Reveal delay={130} distance={20}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <span style={{ width: 10, height: 10, borderRadius: 99, background: C.accent }} />
            <span style={{ fontFamily: manrope, fontSize: 29, fontWeight: 600, color: C.fg }}>No switching tabs. No copy-pasting addresses.</span>
          </div>
        </Reveal>
      </div>
    </Shell>
  );
}

/* ---------------------------------- scene 4 --------------------------------- */

function MetricCard({ value, label, delay }: { value: string; label: string; delay: number }) {
  return (
    <Reveal delay={delay} distance={22}>
      <div style={{ border: `1px solid ${C.border}`, borderRadius: 24, background: "rgba(22,26,24,0.82)", padding: "16px 20px", flex: 1 }}>
        <div style={{ fontFamily: manrope, fontSize: 44, fontWeight: 800, color: C.fg, letterSpacing: "-0.03em", fontVariantNumeric: "tabular-nums" }}>{value}</div>
        <div style={{ fontFamily: manrope, fontSize: 21, color: C.muted, marginTop: 2, lineHeight: 1.25 }}>{label}</div>
      </div>
    </Reveal>
  );
}

function ExploreRow({ symbol, name, tag, color, delay, selected }: { symbol: string; name: string; tag: string; color: string; delay: number; selected?: boolean }) {
  return (
    <Reveal delay={delay} distance={18}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, padding: "13px 2px", borderTop: `1px solid ${C.line}` }}>
        <div style={{ width: 46, height: 46, borderRadius: 99, background: color, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: manrope, fontSize: 22, fontWeight: 800, color: "#0d0f0e", flexShrink: 0 }}>
          {symbol[0]}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 3, flex: 1 }}>
          <span style={{ fontFamily: manrope, fontSize: 28, fontWeight: 700, color: C.fg }}>{name}</span>
          <span style={{ fontFamily: manrope, fontSize: 21, color: C.muted }}>{symbol} · {tag}</span>
        </div>
        <div style={{ width: 84, height: 28, borderRadius: 99, background: selected ? "rgba(135,238,131,0.15)" : "rgba(255,255,255,0.05)", border: `1px solid ${selected ? "rgba(135,238,131,0.25)" : C.border}`, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <span style={{ fontFamily: manrope, fontSize: 20, fontWeight: 600, color: selected ? C.accent : C.muted }}>{tag}</span>
        </div>
      </div>
    </Reveal>
  );
}

export function ExploreScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const chipP = spring({ frame: Math.max(0, frame - 210), fps, config: { damping: 200 }, durationInFrames: 26 });
  const chips = ["All", "Crypto", "Stocks", "ETFs", "Gold"];
  return (
    <Shell>
      <Reveal delay={0} distance={20}>
        <BrandHeader />
      </Reveal>
      <div style={{ marginTop: 62 }}>
        <Kick>03 — Explore</Kick>
        <Headline size={84} delay={10}>
          The long tail,
          <br />
          in one place.
        </Headline>
        <div style={{ marginTop: 16 }}>
          <Body delay={22} style={{ fontSize: 30 }}>
            Coins, stocks, ETFs and commodities — powered by CoinGecko data.
          </Body>
        </div>
      </div>

      <div style={{ display: "flex", gap: 14, marginTop: 24 }}>
        <MetricCard value="21,000+" label="coins · 1,500+ exchanges" delay={34} />
        <MetricCard value="51M+" label="onchain tokens · 360+ networks" delay={42} />
      </div>
      <div style={{ display: "flex", gap: 14, marginTop: 12 }}>
        <MetricCard value="13" label="asset classes classified" delay={50} />
        <MetricCard value="1,001" label="assets mapped in PeridotID" delay={58} />
      </div>

      <Panel style={{ marginTop: 24, padding: "22px 24px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "12px 18px", borderRadius: 18, border: `1px solid ${C.border}`, background: C.elevated, marginBottom: 14 }}>
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none">
            <circle cx="11" cy="11" r="6.5" stroke={C.muted} strokeWidth="2" />
            <path d="M16 16l4.5 4.5" stroke={C.muted} strokeWidth="2" strokeLinecap="round" />
          </svg>
          <span style={{ fontFamily: manrope, fontSize: 26, color: C.muted }}>Search coins, stocks, ETFs</span>
        </div>
        <div style={{ display: "flex", gap: 8, marginBottom: 4 }}>
          {chips.map((chip, i) => {
            const active = i === 0 || (chip === "Stocks" && frame > 260);
            return (
              <div key={chip} style={{ padding: "7px 14px", borderRadius: 999, border: `1px solid ${active ? "rgba(135,238,131,0.3)" : C.border}`, background: active ? "rgba(52,155,101,0.18)" : "transparent", fontFamily: manrope, fontSize: 21, fontWeight: 600, color: active ? C.accent : C.muted }}>
                {chip}
              </div>
            );
          })}
        </div>
        <ExploreRow symbol="Bitcoin" name="Bitcoin" tag="Crypto" color="#f7931a" delay={76} selected />
        <ExploreRow symbol="Ethereum" name="Ethereum" tag="Crypto" color="#8c8cff" delay={88} selected />
        <ExploreRow symbol="Solana" name="Solana" tag="Crypto" color="#87ee83" delay={100} selected />
        <ExploreRow symbol="NVIDIA" name="NVIDIA xStock" tag="Stocks" color="#a8ffce" delay={112} selected={frame > 260} />
        <ExploreRow symbol="Gold" name="PAX Gold" tag="Gold" color="#e5b84b" delay={124} selected />
      </Panel>
      <div style={{ marginTop: 18, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Reveal delay={142} distance={16}>
          <span style={{ fontFamily: manrope, fontSize: 23, color: C.muted }}>Data by CoinGecko API</span>
        </Reveal>
        <Reveal delay={150} distance={16}>
          <span style={{ fontFamily: manrope, fontSize: 23, fontWeight: 600, color: C.accent, opacity: chipP }}>One search. Every market.</span>
        </Reveal>
      </div>
    </Shell>
  );
}

/* ---------------------------------- scene 5 --------------------------------- */

const ALLOC = [
  { label: "Crypto", cur: 38, target: 25, status: "over" },
  { label: "Crypto ETFs", cur: 8, target: 10, status: "ok" },
  { label: "Stablecoins", cur: 20, target: 35, status: "under" },
  { label: "Gold", cur: 10, target: 10, status: "ok" },
  { label: "Stocks", cur: 14, target: 10, status: "over" },
  { label: "Equity ETFs", cur: 10, target: 10, status: "ok" },
] as const;

function AllocationRow({ item, delay }: { item: (typeof ALLOC)[number]; delay: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: Math.max(0, frame - delay), fps, config: { damping: 200 }, durationInFrames: 30 });
  const color = item.status === "ok" ? C.accent : item.status === "over" ? C.red : C.yellow;
  const width = Math.max(item.cur, item.target) * 2.1;
  return (
    <div style={{ padding: "12px 0", borderTop: `1px solid ${C.line}` }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ width: 9, height: 9, borderRadius: 99, background: color }} />
          <span style={{ fontFamily: manrope, fontSize: 27, fontWeight: 600, color: C.fg }}>{item.label}</span>
        </div>
        <span style={{ fontFamily: manrope, fontSize: 23, color: C.muted, fontVariantNumeric: "tabular-nums" }}>
          {item.cur}% → {item.target}%
        </span>
      </div>
      <div style={{ position: "relative", height: 14, borderRadius: 99, background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
        {/* target hatch */}
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            height: "100%",
            width: `${item.target * 2.1 * p}%`,
            backgroundImage: "repeating-linear-gradient(135deg, rgba(224,228,228,0.34) 0 3px, transparent 3px 7px)",
            borderRadius: 99,
          }}
        />
        {/* current solid */}
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            height: "100%",
            width: `${Math.min(width, item.cur * 2.1 * p)}%`,
            background: color,
            opacity: 0.88,
            borderRadius: 99,
            maxWidth: `${item.cur * 2.1}%`,
          }}
        />
      </div>
    </div>
  );
}

export function InsightScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const riskP = spring({ frame: Math.max(0, frame - 40), fps, config: { damping: 200 }, durationInFrames: 32 });
  const marker = interpolate(riskP, [0, 1], [42, 58], clamp);
  const profileP = interpolate(frame, [40, 60, 160, 180], [0, 1, 1, 0], clamp);
  return (
    <Shell>
      <Reveal delay={0} distance={20}>
        <BrandHeader />
      </Reveal>
      <div style={{ marginTop: 78 }}>
        <Kick>04 — Insight</Kick>
        <Headline size={96} delay={10}>
          Know what
          <br />
          you own.
        </Headline>
        <div style={{ marginTop: 22 }}>
          <Body delay={22} style={{ fontSize: 33 }}>
            Risk profile, allocation and drift in one clear view.
          </Body>
        </div>
      </div>

      <Panel style={{ marginTop: 34, padding: "26px 30px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <span style={{ fontFamily: manrope, fontSize: 25, color: C.muted }}>Risk profile</span>
            <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginTop: 2 }}>
              <span style={{ fontFamily: host, fontSize: 44, fontWeight: 600, color: C.fg }}>Moderate</span>
              <span style={{ fontFamily: manrope, fontSize: 30, fontWeight: 600, color: C.accent }}>6.0</span>
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {["Conservative", "Balanced", "Aggressive"].map((name, i) => {
              const active = i === 1;
              return (
                <span key={name} style={{ padding: "10px 14px", borderRadius: 999, border: `1px solid ${active ? "rgba(135,238,131,0.34)" : C.border}`, background: active ? "rgba(52,155,101,0.2)" : "transparent", fontFamily: manrope, fontSize: 20, fontWeight: 600, color: active ? C.accent : C.muted }}>
                  {name}
                </span>
              );
            })}
          </div>
        </div>
        <div style={{ position: "relative", height: 44, marginTop: 12 }}>
          <div style={{ position: "absolute", left: 0, right: 0, top: 20, height: 2, background: "rgba(255,255,255,0.12)" }} />
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} style={{ position: "absolute", left: `${(i / 9) * 100}%`, top: 16, width: 10, height: 10, borderRadius: 99, background: i < 6 ? "rgba(135,238,131,0.7)" : "rgba(255,255,255,0.14)", transform: "translateX(-50%)" }} />
          ))}
          <div style={{ position: "absolute", left: `${marker}%`, top: 7, width: 30, height: 30, borderRadius: 99, background: C.accent, border: `5px solid ${C.bg}`, boxShadow: `0 0 26px rgba(135,238,131,0.6)`, transform: "translateX(-50%)", opacity: profileP }} />
        </div>
      </Panel>

      <Panel style={{ marginTop: 22, padding: "26px 30px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18 }}>
          <span style={{ fontFamily: manrope, fontSize: 29, fontWeight: 700, color: C.fg }}>Allocation</span>
          <span style={{ fontFamily: manrope, fontSize: 23, color: C.muted }}>Current vs target</span>
        </div>
        {ALLOC.map((item, i) => (
          <Reveal key={item.label} delay={42 + i * 7} distance={14}>
            <AllocationRow item={item} delay={48 + i * 7} />
          </Reveal>
        ))}
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 16 }}>
          <span style={{ fontFamily: manrope, fontSize: 22, color: C.muted }}>13 asset classes</span>
          <span style={{ width: 4, height: 4, borderRadius: 99, background: C.dim }} />
          <span style={{ fontFamily: manrope, fontSize: 22, color: C.muted }}>44 horizon windows</span>
          <span style={{ width: 4, height: 4, borderRadius: 99, background: C.dim }} />
          <span style={{ fontFamily: manrope, fontSize: 22, color: C.muted }}>Adaptive drift</span>
        </div>
      </Panel>
      <div style={{ marginTop: 26 }}>
        <Reveal delay={100} distance={18}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <span style={{ width: 10, height: 10, borderRadius: 99, background: C.accent }} />
            <span style={{ fontFamily: manrope, fontSize: 30, fontWeight: 600, color: C.fg }}>Targets follow your profile. Not a static pie chart.</span>
          </div>
        </Reveal>
      </div>
    </Shell>
  );
}

/* ---------------------------------- scene 6 --------------------------------- */

function smoothPath(points: Array<[number, number]>): string {
  if (points.length < 2) return "";
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
    const cp1y = p1[1] + (p2[1] - p0[1]) / 6;
    const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
    const cp2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2[0]} ${p2[1]}`;
  }
  return d;
}

function Chart({ forecast, delay }: { forecast: boolean; delay: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const history: Array<[number, number]> = forecast
    ? [[40, 360], [150, 322], [250, 338], [360, 268], [470, 280], [560, 222], [640, 238]]
    : [[40, 360], [150, 330], [250, 342], [360, 290], [470, 300], [560, 252], [640, 260]];
  const future: Array<[number, number]> = forecast
    ? [[640, 238], [720, 190], [790, 210], [850, 142], [910, 118], [960, 90]]
    : [[640, 260], [720, 232], [790, 246], [850, 202], [910, 192], [960, 174]];
  const bandTop: Array<[number, number]> = forecast
    ? [[640, 238], [720, 138], [800, 120], [880, 52], [960, -12]]
    : [[640, 260], [720, 192], [800, 190], [880, 142], [960, 100]];
  const bandBottom: Array<[number, number]> = forecast
    ? [[640, 238], [720, 246], [800, 300], [880, 270], [960, 268]]
    : [[640, 260], [720, 270], [800, 306], [880, 292], [960, 288]];
  const histP = spring({ frame: Math.max(0, frame - delay), fps, config: { damping: 200 }, durationInFrames: 42 });
  const futP = spring({ frame: Math.max(0, frame - delay - 28), fps, config: { damping: 200 }, durationInFrames: 38 });
  const histD = smoothPath(history);
  const futD = smoothPath(future);
  const bandD = `${smoothPath(bandTop)} L ${smoothPath(bandBottom).replace(/^M/, "L").replace(/^L/, "")} Z`;
  // band polygon path simpler: construct top forward then bottom reversed
  const topPts = bandTop;
  const botRev = [...bandBottom].reverse();
  const bandPath = `${smoothPath(topPts)} L ${botRev[0][0]} ${botRev[0][1]} ${botRev.slice(1).map(([x, y]) => `L ${x} ${y}`).join(" ")} Z`;
  return (
    <svg width="100%" height="500" viewBox="0 0 1000 500" style={{ overflow: "visible" }}>
      {[100, 180, 260, 340, 420].map((y) => (
        <line key={y} x1="40" x2="960" y1={y} y2={y} stroke="rgba(255,255,255,0.055)" strokeWidth="1" />
      ))}
      <path d={bandPath} fill="rgba(135,238,131,0.10)" opacity={futP} />
      <line x1="640" x2="640" y1="30" y2="456" stroke="rgba(255,255,255,0.14)" strokeDasharray="5 8" />
      <path d={histD} fill="none" stroke={C.fg} strokeWidth="4.5" strokeLinecap="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - histP} />
      <path d={futD} fill="none" stroke={C.accent} strokeWidth="4.5" strokeLinecap="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - futP} />
      <circle cx="640" cy={history[history.length - 1][1]} r="9" fill={C.accent} opacity={futP} />
      <text x="48" y="485" fill={C.muted} style={{ fontFamily: manrope, fontSize: 23 }}>Today</text>
      <text x="640" y="485" fill={C.muted} textAnchor="middle" style={{ fontFamily: manrope, fontSize: 23 }}>1Y</text>
      <text x="942" y="485" fill={C.muted} textAnchor="end" style={{ fontFamily: manrope, fontSize: 23 }}>5Y</text>
    </svg>
  );
}

export function ForecastScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const switchP = spring({ frame: Math.max(0, frame - 250), fps, config: { damping: 200 }, durationInFrames: 28 });
  const showForecast = frame > 250;
  const tabX = interpolate(switchP, [0, 1], [0, 1], clamp);
  return (
    <Shell>
      <Sfx name="uiSwitch" volume={0.12} at={252} />
      <Reveal delay={0} distance={20}>
        <BrandHeader />
      </Reveal>
      <div style={{ marginTop: 78 }}>
        <Kick>05 — Forecast</Kick>
        <Headline size={96} delay={10}>
          A range,
          <br />
          not a guess.
        </Headline>
        <div style={{ marginTop: 22 }}>
          <Body delay={22} style={{ fontSize: 33 }}>
            See history and a simulated range, side by side.
          </Body>
        </div>
      </div>

      <Panel style={{ marginTop: 32, padding: "26px 28px 24px" }}>
        <div style={{ position: "relative", display: "flex", padding: 6, borderRadius: 18, border: `1px solid ${C.border}`, background: "rgba(255,255,255,0.025)", marginBottom: 10 }}>
          <div style={{ position: "absolute", top: 6, bottom: 6, left: 6, width: "calc(33.333% - 4px)", borderRadius: 13, background: C.elevated, transform: `translateX(${tabX * 100}%)` }} />
          {["1Y", "5Y", "10Y"].map((tab, i) => (
            <div key={tab} style={{ flex: 1, position: "relative", textAlign: "center", padding: "10px 0", fontFamily: manrope, fontSize: 25, fontWeight: 600, color: i === 1 && showForecast ? C.fg : i === 0 && !showForecast ? C.fg : C.muted }}>
              {tab}
            </div>
          ))}
        </div>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", margin: "6px 4px 0" }}>
          <div>
            <span style={{ fontFamily: manrope, fontSize: 25, color: C.muted }}>Model range · 5 years</span>
            <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
              <span style={{ fontFamily: manrope, fontSize: 66, fontWeight: 800, color: C.fg, letterSpacing: "-0.035em", fontVariantNumeric: "tabular-nums" }}>
                {showForecast ? "+34%" : "+18%"}
              </span>
              <span style={{ fontFamily: manrope, fontSize: 25, color: C.accent }}>median path</span>
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-end" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}><span style={{ width: 34, height: 4, borderRadius: 9, background: C.fg }} /><span style={{ fontFamily: manrope, fontSize: 23, color: C.muted }}>History</span></div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}><span style={{ width: 34, height: 4, borderRadius: 9, background: C.accent }} /><span style={{ fontFamily: manrope, fontSize: 23, color: C.muted }}>Forecast · range</span></div>
          </div>
        </div>
        <div style={{ marginTop: 6, opacity: showForecast ? switchP : 1 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr", position: "relative" }}>
            <div style={{ opacity: showForecast ? 1 : 0, position: showForecast ? "relative" : "absolute", inset: 0 }}>
              <Chart forecast delay={52} />
            </div>
            {!showForecast && (
              <div style={{ position: "absolute", inset: 0 }}>
                <Chart forecast={false} delay={52} />
              </div>
            )}
          </div>
        </div>
        <div style={{ marginTop: 8, display: "flex", justifyContent: "space-between" }}>
          <span style={{ fontFamily: manrope, fontSize: 22, color: C.dim }}>Simulated from historical class benchmarks</span>
          <span style={{ fontFamily: manrope, fontSize: 22, color: C.dim }}>Not financial advice</span>
        </div>
      </Panel>
      <div style={{ marginTop: 28 }}>
        <Reveal delay={90} distance={18}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <span style={{ width: 10, height: 10, borderRadius: 99, background: C.accent }} />
            <span style={{ fontFamily: manrope, fontSize: 30, fontWeight: 600, color: C.fg }}>Grounded in real asset-class history.</span>
          </div>
        </Reveal>
      </div>
    </Shell>
  );
}

/* ---------------------------------- scene 7 --------------------------------- */

function MoveRow({ sell, sellIcon, sellAmount, buy, buyIcon, buyAmount, delay, tag }: { sell: string; sellIcon: string; sellAmount: string; buy: string; buyIcon?: string; buyAmount: string; delay: number; tag: string }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: Math.max(0, frame - delay), fps, config: { damping: 200 }, durationInFrames: 30 });
  return (
    <Reveal delay={delay} distance={20}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, padding: "19px 0", borderTop: `1px solid ${C.line}` }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          <TokenIcon src={sellIcon} symbol={sell} size={50} />
          <div style={{ marginLeft: -10, borderRadius: 99 }}>
            <TokenIcon src={buyIcon} symbol={buy} size={50} bg={buyIcon ? "#000" : C.elevated} />
          </div>
        </div>
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ fontFamily: manrope, fontSize: 28, fontWeight: 700, color: C.fg }}>
            Sell {sell} <span style={{ color: C.dim, fontWeight: 500 }}>→</span> Buy {buy}
          </span>
          <span style={{ fontFamily: manrope, fontSize: 23, color: C.muted }}>{sellAmount} → {buyAmount}</span>
        </div>
        <span style={{ padding: "8px 13px", borderRadius: 999, border: `1px solid rgba(229,184,75,0.28)`, background: "rgba(229,184,75,0.10)", fontFamily: manrope, fontSize: 20, fontWeight: 600, color: C.yellow, opacity: p }}>
          {tag}
        </span>
      </div>
    </Reveal>
  );
}

export function RebalanceScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const stepPulse = interpolate(frame, [420, 450, 480], [0, 1, 0.5], clamp);
  return (
    <Shell>
      <Sfx name="ding" volume={0.12} at={460} />
      <Reveal delay={0} distance={20}>
        <BrandHeader />
      </Reveal>
      <div style={{ marginTop: 78 }}>
        <Kick>06 — Rebalance</Kick>
        <Headline size={96} delay={10}>
          From drift
          <br />
          to a plan.
        </Headline>
        <div style={{ marginTop: 22 }}>
          <Body delay={22} style={{ fontSize: 33 }}>
            Clear moves, grouped by target asset class.
          </Body>
        </div>
      </div>

      <Panel style={{ marginTop: 32, padding: "26px 30px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
          <span style={{ fontFamily: manrope, fontSize: 29, fontWeight: 700, color: C.fg }}>Rebalance plan</span>
          <span style={{ padding: "9px 15px", borderRadius: 999, border: `1px solid rgba(229,184,75,0.28)`, background: "rgba(229,184,75,0.10)", fontFamily: manrope, fontSize: 21, fontWeight: 600, color: C.yellow }}>3 moves</span>
        </div>

        <div style={{ padding: "16px 0", borderTop: `1px solid ${C.line}` }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
            <span style={{ fontFamily: manrope, fontSize: 23, color: C.muted }}>Target tokens</span>
            <span style={{ fontFamily: manrope, fontSize: 22, color: C.accent }}>Edit per class</span>
          </div>
          <div style={{ display: "flex", gap: 9, flexWrap: "wrap" }}>
            {[
              { cls: "Stablecoins", tokens: ["USDC", "USDT"], active: true },
              { cls: "Stocks", tokens: ["NVDAX"], active: false },
              { cls: "Gold", tokens: ["PAXG"], active: false },
            ].map((g, i) => (
              <Reveal key={g.cls} delay={38 + i * 8} distance={14}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "9px 14px", borderRadius: 999, border: `1px solid ${g.active ? "rgba(135,238,131,0.28)" : C.border}`, background: g.active ? "rgba(52,155,101,0.16)" : "rgba(255,255,255,0.025)" }}>
                  <span style={{ fontFamily: manrope, fontSize: 21, fontWeight: 600, color: g.active ? C.accent : C.muted }}>{g.cls}</span>
                  <span style={{ fontFamily: manrope, fontSize: 21, color: C.body }}>{g.tokens.join(" · ")}</span>
                </div>
              </Reveal>
            ))}
          </div>
        </div>

        <Reveal delay={64} distance={14}>
          <div style={{ paddingTop: 16, borderTop: `1px solid ${C.line}` }}>
            <span style={{ fontFamily: manrope, fontSize: 22, fontWeight: 600, color: C.muted }}>Stablecoins</span>
          </div>
        </Reveal>
        <MoveRow sell="SOL" sellIcon="sol.png" sellAmount="2.4 SOL" buy="USDC" buyIcon="usdc.png" buyAmount="$350.00" delay={76} tag="Over target" />
        <MoveRow sell="SOL" sellIcon="sol.png" sellAmount="1.1 SOL" buy="USDT" buyIcon="usdt.png" buyAmount="$160.00" delay={90} tag="Over target" />

        <Reveal delay={108} distance={14}>
          <div style={{ paddingTop: 16, borderTop: `1px solid ${C.line}` }}>
            <span style={{ fontFamily: manrope, fontSize: 22, fontWeight: 600, color: C.muted }}>Stocks</span>
          </div>
        </Reveal>
        <MoveRow sell="USDT" sellIcon="usdt.png" sellAmount="$120.00" buy="NVDAX" buyAmount="0.42 NVDAX" delay={120} tag="Under target" />

        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 20 }}>
          {[
            { label: "Plan", state: "done" },
            { label: "Review", state: "done" },
            { label: "Swap", state: "next" },
          ].map((s, i) => (
            <React.Fragment key={s.label}>
              {i > 0 && <div style={{ flex: 1, height: 2, background: s.state === "next" ? "rgba(255,255,255,0.10)" : "rgba(135,238,131,0.36)" }} />}
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ width: 24, height: 24, borderRadius: 99, border: `1px solid ${s.state === "next" ? "rgba(255,255,255,0.18)" : "rgba(135,238,131,0.4)"}`, display: "flex", alignItems: "center", justifyContent: "center", background: s.state === "next" ? "transparent" : "rgba(135,238,131,0.12)", opacity: s.state === "next" ? 0.72 + stepPulse * 0.28 : 1 }}>
                  {s.state === "done" ? <Check size={15} /> : <span style={{ width: 7, height: 7, borderRadius: 99, background: C.muted }} />}
                </div>
                <span style={{ fontFamily: manrope, fontSize: 22, fontWeight: 600, color: s.state === "next" ? C.muted : C.fg }}>{s.label}</span>
              </div>
            </React.Fragment>
          ))}
        </div>
      </Panel>

      <div style={{ marginTop: 26 }}>
        <Reveal delay={170} distance={20}>
          <div style={{ borderRadius: 24, border: `1px solid rgba(135,238,131,0.24)`, background: "rgba(52,155,101,0.10)", padding: "22px 26px", display: "flex", alignItems: "center", gap: 18 }}>
            <div style={{ width: 44, height: 44, borderRadius: 99, border: `1px solid rgba(135,238,131,0.34)`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <span style={{ width: 12, height: 12, borderRadius: 99, background: C.accent, boxShadow: `0 0 18px ${C.accent}` }} />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span style={{ fontFamily: manrope, fontSize: 30, fontWeight: 700, color: C.fg }}>Plan ready. Swap execution is next.</span>
              <span style={{ fontFamily: manrope, fontSize: 25, color: C.body }}>Insight and rebalance work end to end today.</span>
            </div>
          </div>
        </Reveal>
      </div>
    </Shell>
  );
}

/* ---------------------------------- scene 8 --------------------------------- */

export function CloseScene() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const ring = spring({ frame, fps, config: { damping: 200 }, durationInFrames: 50 });
  const breathe = 1 + Math.sin(frame / 38) * 0.025;
  return (
    <Shell style={{ justifyContent: "center", alignItems: "center", textAlign: "center" }}>
      <Sfx name="ding" volume={0.12} at={18} />
      <div style={{ position: "absolute", width: 560, height: 560, borderRadius: "50%", border: "1px solid rgba(135,238,131,0.16)", transform: `scale(${0.86 + ring * 0.14})`, opacity: ring }} />
      <div style={{ position: "absolute", width: 780, height: 780, borderRadius: "50%", background: "radial-gradient(circle, rgba(52,155,101,0.18), transparent 68%)", transform: `scale(${breathe})` }} />
      <div style={{ position: "relative", display: "flex", flexDirection: "column", alignItems: "center", gap: 28 }}>
        <Reveal delay={4} distance={22}>
          <div style={{ display: "flex", alignItems: "center", gap: 24 }}>
            <Img src={staticFile("logo.png")} style={{ width: 112, height: 112, borderRadius: 28 }} />
            <span style={{ fontFamily: host, fontSize: 64, fontWeight: 600, letterSpacing: "-0.035em", color: C.fg }}>PeridotID</span>
          </div>
        </Reveal>
        <Reveal delay={20} distance={24}>
          <h1 style={{ margin: 0, fontFamily: host, fontSize: 86, lineHeight: 1.04, letterSpacing: "-0.035em", fontWeight: 600, color: C.fg }}>
            One identity.
            <br />
            <span style={{ color: C.accent }}>Every wallet.</span>
          </h1>
        </Reveal>
        <Reveal delay={38} distance={20}>
          <p style={{ margin: 0, fontFamily: manrope, fontSize: 32, color: C.body }}>Multiwallet · Insight · Rebalance</p>
        </Reveal>
        <Reveal delay={54} distance={18}>
          <div style={{ padding: "16px 28px", borderRadius: 999, border: `1px solid rgba(135,238,131,0.3)`, background: "rgba(52,155,101,0.10)", fontFamily: manrope, fontSize: 40, fontWeight: 700, color: C.fg }}>
            peridot.id
          </div>
        </Reveal>
        <Reveal delay={72} distance={16}>
          <p style={{ margin: 0, fontFamily: manrope, fontSize: 25, color: C.muted }}>Data by CoinGecko · Built on Solana</p>
        </Reveal>
      </div>
    </Shell>
  );
}
