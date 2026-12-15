import React from "react";
import { Audio, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { C } from "./theme";
import { manrope } from "./fonts";

export const clamp = { extrapolateLeft: "clamp" as const, extrapolateRight: "clamp" as const };

export function useEnter(delay = 0, distance = 34) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = spring({
    frame: Math.max(0, frame - delay),
    fps,
    config: { damping: 200, stiffness: 120, mass: 0.8 },
    durationInFrames: 26,
  });
  const out = interpolate(frame, [delay + 180, delay + 205], [1, 1], clamp);
  return {
    opacity: interpolate(p, [0, 1], [0, 1]) * out,
    transform: `translateY(${interpolate(p, [0, 1], [distance, 0])}px)`,
  };
}

export function Reveal({
  delay = 0,
  distance = 34,
  children,
  style,
}: {
  delay?: number;
  distance?: number;
  children: React.ReactNode;
  style?: React.CSSProperties;
}) {
  const enter = useEnter(delay, distance);
  return <div style={{ ...enter, ...style }}>{children}</div>;
}

export function FadeIn({ delay = 0, children, style }: { delay?: number; children: React.ReactNode; style?: React.CSSProperties }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: Math.max(0, frame - delay), fps, config: { damping: 200 }, durationInFrames: 22 });
  return <div style={{ opacity: p, ...style }}>{children}</div>;
}

export function Kick({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ fontFamily: manrope, fontSize: 28, fontWeight: 600, color: C.muted, letterSpacing: "0.01em", marginBottom: 18 }}>
      {children}
    </div>
  );
}

export function BrandHeader() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
      <Img src={staticFile("logo.png")} style={{ width: 46, height: 46, borderRadius: 12 }} />
      <span style={{ fontFamily: manrope, fontSize: 28, fontWeight: 700, color: C.fg }}>PeridotID</span>
    </div>
  );
}

export function Noise() {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='120' height='120'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/></filter><rect width='100%' height='100%' filter='url(%23n)' opacity='.55'/></svg>`;
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        backgroundImage: `url("data:image/svg+xml,${svg.replace(/#/g, "%23")}")`,
        backgroundSize: "180px 180px",
        opacity: 0.035,
        mixBlendMode: "screen",
        pointerEvents: "none",
      }}
    />
  );
}

export function Bg() {
  const frame = useCurrentFrame();
  const x = 52 + Math.sin(frame / 140) * 5;
  const y = 26 + Math.cos(frame / 170) * 4;
  return (
    <div style={{ position: "absolute", inset: 0, backgroundColor: C.bg, overflow: "hidden" }}>
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: `radial-gradient(900px 760px at ${x}% ${y}%, rgba(52,155,101,0.20), transparent 62%), radial-gradient(700px 620px at 85% 78%, rgba(135,238,131,0.075), transparent 60%), linear-gradient(180deg, #0e100f 0%, ${C.bg} 45%, #0b0d0c 100%)`,
        }}
      />
      <div style={{ position: "absolute", inset: 0, background: "radial-gradient(ellipse at center, transparent 45%, rgba(0,0,0,0.34) 100%)" }} />
      <Noise />
    </div>
  );
}

export function Sfx({ name, volume = 0.16, at = 0 }: { name: "whoosh" | "uiSwitch" | "ding" | "mouseClick"; volume?: number; at?: number }) {
  const frame = useCurrentFrame();
  if (frame < at) return null;
  return <Audio src={staticFile(`${name}.wav`)} volume={volume} />;
}

export function Panel({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div
      style={{
        backgroundColor: "rgba(22,26,24,0.92)",
        border: `1px solid ${C.border}`,
        borderRadius: 38,
        padding: 34,
        boxShadow: "0 30px 80px rgba(0,0,0,0.42), inset 0 1px 0 rgba(255,255,255,0.04)",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function TokenIcon({ src, symbol, size = 54, bg = "#000" }: { src?: string; symbol?: string; size?: number; bg?: string }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        backgroundColor: bg,
        border: "1px solid rgba(255,255,255,0.10)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        flexShrink: 0,
      }}
    >
      {src ? (
        <Img src={staticFile(src)} style={{ width: size, height: size, objectFit: "cover" }} />
      ) : (
        <span style={{ fontFamily: manrope, fontSize: size * 0.34, fontWeight: 700, color: C.fg }}>{symbol ?? "?"}</span>
      )}
    </div>
  );
}

export function Check({ size = 28, color = C.accent }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <path d="M5 12.5l4.4 4.4L19 7.3" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
