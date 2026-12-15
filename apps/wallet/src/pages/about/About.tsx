import { useEffect, useState, type ReactNode } from "react";
import { BrandTop } from "../../shared/components/shell/BrandTop";
import { PageFooter, SOURCE_CODE_URL } from "../../shared/components/shell/PageFooter";
import { AsciiRidges } from "../../shared/components/ui/AsciiRidges";
import { buttonVariants } from "../../shared/components/ui/Button";
import { cn } from "../../shared/styles/cn";
import {
  ArrowDownUp,
  ArrowRight,
  Bot,
  ChartLine,
  Coins,
  Download,
  Globe,
  KeyRound,
  Link2,
  Mail,
  Plus,
  ReceiptText,
  Wallet,
} from "../../shared/components/icons";
import { Card } from "../../shared/components/ui/Card";
import { useInstallState } from "../../shared/hooks/useInstallState";
import { installApp } from "../../shared/app/pwa";

// Public page (`/about`): no session, no wallet shell, no API calls — the same
// bundle serves a signed-in user and a stranger who followed the footer link.
// Layout mirrors the peridotbase landing: hero, product bento (copy on top,
// CSS mock underneath), FAQ. Every mock is decorative.

const HERO_WORDS = ["Real ownership", "No seed phrase", "One identity", "PeridotID"];

function MockShell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex w-full flex-col bg-background">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <span className="size-2 rounded-sm bg-muted-foreground" aria-hidden />
        <span className="ml-auto text-xs text-label">{label}</span>
      </div>
      {children}
    </div>
  );
}

const SIGN_IN_METHODS = [
  { icon: Globe, label: "Google" },
  { icon: Mail, label: "Email code" },
  { icon: KeyRound, label: "Passkey" },
  { icon: Wallet, label: "Existing wallet" },
];

function LoginPreview() {
  return (
    <MockShell label="sign in">
      <ul className="flex flex-col">
        {SIGN_IN_METHODS.map(({ icon: Icon, label }) => (
          <li
            key={label}
            className="flex items-center gap-3 border-b border-line px-4 py-2.5 text-xs text-foreground last:border-b-0"
          >
            <Icon className="size-3.5 flex-none text-primary" aria-hidden />
            {label}
            <span className="ml-auto text-label">ready</span>
          </li>
        ))}
      </ul>
    </MockShell>
  );
}

function PasskeyPreview() {
  return (
    <MockShell label="passkey">
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-3 rounded-md border border-border bg-card p-3">
          <span className="flex size-8 flex-none items-center justify-center rounded-md bg-elevated text-primary">
            <KeyRound className="size-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-foreground">ifal@pid</p>
            <p className="text-xs text-label">Face ID · on device</p>
          </div>
          <span className="rounded-sm border border-border px-2 py-0.5 text-xs text-label">synced</span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs text-label">
          {["no password", "no seed phrase"].map((item) => (
            <span key={item} className="rounded-sm border border-dashed border-border px-2 py-1.5 text-center">
              {item}
            </span>
          ))}
        </div>
      </div>
    </MockShell>
  );
}

const SESSION_APPS = [
  ["Game studio", "profile"],
  ["Marketplace", "pay"],
];

function ControlPreview() {
  return (
    <MockShell label="sessions · 2">
      <ul className="flex flex-col">
        {SESSION_APPS.map(([name, scope]) => (
          <li
            key={name}
            className="flex items-center gap-3 border-b border-line px-4 py-2.5 text-xs last:border-b-0"
          >
            <span className="truncate text-foreground">{name}</span>
            <span className="ml-auto rounded-sm border border-border px-1.5 py-0.5 text-label">{scope}</span>
          </li>
        ))}
      </ul>
      <div className="border-t border-line px-4 py-2.5 text-xs text-label">
        ledger · Rp 1.250.000 · revocable
      </div>
    </MockShell>
  );
}

const CHAINS = [
  ["Solana", "8sK2…Qf9m"],
  ["Ethereum", "0x4f2a…9d1c"],
  ["BNB Chain", "0x8c17…3e5b"],
  ["Base", "0xb93d…7a02"],
  ["Arbitrum", "0x2tLp…7bVa"],
];

function ChainsPreview() {
  return (
    <MockShell label="networks · 5">
      <ul className="flex flex-col">
        {CHAINS.map(([chain, addr]) => (
          <li
            key={chain}
            className="flex items-center gap-3 border-b border-line px-4 py-2.5 text-xs last:border-b-0"
          >
            <span className="size-2 flex-none rounded-sm bg-primary" aria-hidden />
            <span className="text-foreground">{chain}</span>
            <span className="ml-auto truncate text-label">{addr}</span>
          </li>
        ))}
      </ul>
    </MockShell>
  );
}

function SwapPreview() {
  return (
    <MockShell label="swap">
      <div className="flex flex-col gap-2 p-4">
        <div className="rounded-md border border-border bg-card p-3 text-xs">
          <div className="flex items-center justify-between gap-3 text-foreground">
            <span>1.20 SOL</span>
            <ArrowRight className="size-3.5 flex-none text-label" aria-hidden />
            <span>214.50 USDC</span>
          </div>
          <p className="mt-2 text-label">Jupiter · 1 route · slippage 0.5%</p>
        </div>
        <p className="flex items-center gap-2 text-xs text-label">
          <span className="size-1.5 flex-none rounded-sm bg-primary" aria-hidden />
          rebalance · 3 moves planned
        </p>
      </div>
    </MockShell>
  );
}

const ALLOCATION: [string, number][] = [
  ["SOL", 45],
  ["USDC", 35],
  ["ETH", 20],
];

function InsightPreview() {
  return (
    <MockShell label="insight · allocation">
      <div className="flex flex-col gap-2.5 p-4">
        {ALLOCATION.map(([symbol, pct]) => (
          <div key={symbol} className="flex items-center gap-3 text-xs">
            <span className="w-10 text-foreground">{symbol}</span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-sm bg-elevated">
              <span className="block h-full rounded-sm bg-primary" style={{ width: `${pct}%` }} />
            </span>
            <span className="w-8 text-right tabular-nums text-label">{pct}%</span>
          </div>
        ))}
        <p className="text-xs text-label">risk · moderate · 5y horizon</p>
      </div>
    </MockShell>
  );
}

function AiPreview() {
  return (
    <MockShell label="mcp · connection">
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-3 rounded-md border border-border bg-card p-3">
          <span className="flex size-8 flex-none items-center justify-center rounded-md bg-elevated text-primary">
            <Bot className="size-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-foreground">Research assistant</p>
            <p className="text-xs text-label">scope: read portfolio · expires 24h</p>
          </div>
          <span className="rounded-sm border border-border px-2 py-0.5 text-xs text-label">revocable</span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs text-label">
          {["no key export", "per-app session"].map((item) => (
            <span key={item} className="rounded-sm border border-dashed border-border px-2 py-1.5 text-center">
              {item}
            </span>
          ))}
        </div>
      </div>
    </MockShell>
  );
}

function EmbedPreview() {
  return (
    <MockShell label="sdk · embed">
      <div className="flex flex-col gap-2 p-4">
        <div className="rounded-md border border-border bg-card p-3 text-xs text-foreground">
          <span className="text-primary">Peridot</span>({"{ clientId }"})
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-label">
          <span className="rounded-sm border border-border px-2 py-0.5">SDK</span>
          <span className="rounded-sm border border-border px-2 py-0.5">iframe</span>
          <span>passkey login in your app</span>
        </div>
      </div>
    </MockShell>
  );
}

const PRODUCTS = [
  {
    title: "Easy access",
    description:
      "Google, an email code, a passkey, or a wallet you already have. One PID, and every app that asks for it gets an answer you approved.",
    icon: Globe,
    media: <LoginPreview />,
    span: "md:col-span-6 lg:col-span-5",
  },
  {
    title: "Password-free",
    description:
      "Your signing key is created and unlocked by your own device — Face ID, fingerprint, or device PIN. Nothing to write down, nothing to leak.",
    icon: KeyRound,
    media: <PasskeyPreview />,
    span: "md:col-span-6 lg:col-span-4",
  },
  {
    title: "Full control",
    description:
      "Approve an app once and choose what it may do. Sessions, permissions and every Rupiah ledger entry stay visible — and revocable — in the wallet.",
    icon: ReceiptText,
    media: <ControlPreview />,
    span: "md:col-span-6 lg:col-span-3",
  },
  {
    title: "Multi-chain wallet",
    description:
      "One smart account on Solana plus EVM chains — Ethereum, BNB Chain, Base and Arbitrum — from a single PID.",
    icon: Coins,
    media: <ChainsPreview />,
    span: "md:col-span-6 lg:col-span-3",
  },
  {
    title: "Swap and rebalance",
    description:
      "Swap through Jupiter, follow a target allocation with a rebalance plan, and see every amount in Rupiah at the live rate.",
    icon: ArrowDownUp,
    media: <SwapPreview />,
    span: "md:col-span-6 lg:col-span-4",
  },
  {
    title: "Market and insight",
    description:
      "Explore trending tokens, tokenized stocks and ETFs, read risk classification, and project your portfolio against a risk profile and horizon.",
    icon: ChartLine,
    media: <InsightPreview />,
    span: "md:col-span-6 lg:col-span-5",
  },
  {
    title: "AI-ready",
    description:
      "Connect AI assistants through MCP with their own session, scoped permissions and expiry. Review or revoke any connection from the wallet.",
    icon: Bot,
    media: <AiPreview />,
    span: "md:col-span-6 lg:col-span-6",
  },
  {
    title: "Built to embed",
    description:
      "Drop PeridotID into any app with the SDK or a style-free iframe embed — passkey login with no host or environment config.",
    icon: Link2,
    media: <EmbedPreview />,
    span: "md:col-span-6 lg:col-span-6",
  },
];

const FAQ: { q: string; a: ReactNode }[] = [
  {
    q: "What is PeridotID?",
    a: (
      <p>
        An identity wallet for gaming. You choose one permanent PID — something like{" "}
        <span className="font-sans">you@pid</span> — and it comes with one personal wallet on Solana. Signing is
        done by a passkey instead of a password or a seed phrase.
      </p>
    ),
  },
  {
    q: "Is my Face ID or fingerprint stored by PeridotID?",
    a: (
      <p>
        No. Your face or fingerprint only unlocks the passkey on your device. Biometric data never leaves the
        device, and is never shared with PeridotID, or with the apps you use.
      </p>
    ),
  },
  {
    q: "Who holds my keys and my money?",
    a: (
      <p>
        You do. PeridotID is non-custodial: the key that signs for your wallet lives inside a passkey on your
        device, and the service never holds it. Rupiah balances are ledger entries the API issues — each one
        visible, and every movement auditable, in the wallet.
      </p>
    ),
  },
  {
    q: "What can an app do once I approve it?",
    a: (
      <p>
        Only what you approved. Each app gets its own session with its own permissions and expiry — never your
        keys. You can review and revoke any session from the wallet, and verified partners are marked as such
        before you approve them.
      </p>
    ),
  },
  {
    q: "Which chains and tokens does the wallet support?",
    a: (
      <p>
        A smart account on Solana plus EVM chains — Ethereum, BNB Chain, Base and Arbitrum. The Explore tab lists
        trending tokens as well as tokenized stocks and ETFs, with market data from CoinGecko.
      </p>
    ),
  },
  {
    q: "Can I swap tokens or rebalance my portfolio?",
    a: (
      <p>
        Yes. Swaps route through Jupiter, and the Insight tab builds a rebalance plan from your target allocation
        and risk profile, showing each move and its value in Rupiah.
      </p>
    ),
  },
  {
    q: "Can an AI assistant access my wallet?",
    a: (
      <p>
        Only if you connect it. AI assistants connect through MCP with their own session, scoped permissions and
        expiry — you can review or revoke each connection from the wallet at any time.
      </p>
    ),
  },
  {
    q: "What happens if I lose my phone?",
    a: (
      <p>
        Passkeys sync through your password manager (iCloud Keychain, Google Password Manager, 1Password), so a
        new device can use the same passkey. If a device is gone for good, revoke its session from the wallet.
        There is no seed phrase to lose.
      </p>
    ),
  },
  {
    q: "Is PeridotID open source?",
    a: (
      <p>
        Yes. The wallet, the contracts and the SDKs are public —{" "}
        <a href={SOURCE_CODE_URL} target="_blank" rel="noopener noreferrer" className="text-foreground underline underline-offset-4">
          read the code
        </a>{" "}
        or start from the{" "}
        <a href="https://docs.peridot.id" target="_blank" rel="noopener noreferrer" className="text-foreground underline underline-offset-4">
          documentation
        </a>
        .
      </p>
    ),
  },
];

/** Cycles the hero word; the fade is the `about-word` keyframe in base.css. */
function useRotatingWord(words: string[], ms = 2600) {
  const [i, setI] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setI((n) => (n + 1) % words.length), ms);
    return () => clearInterval(id);
  }, [words.length, ms]);
  return words[i];
}

export function About() {
  const word = useRotatingWord(HERO_WORDS);
  const install = useInstallState();
  const onInstall = () => {
    if (install === "available") {
      void installApp();
      return;
    }
    if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
      window.alert("To install PeridotID, tap Share, then Add to Home Screen.");
    }
  };
  // `isolate`: AsciiRidges paints at z-index -1, so the page itself has to be
  // the stacking context or its own background hides the ridges.
  return (
    <div className="isolate flex min-h-dvh flex-col bg-background">
      <header className="flex h-16 shrink-0 items-center px-4 md:px-6 lg:px-8">
        <a href="/" className="inline-flex outline-0" aria-label="PeridotID home">
          <BrandTop />
        </a>
      </header>

      {/* Hero: the sign-in backdrop, dimmed to a header band and faded out at
          the bottom so the card row starts on flat ground. */}
      <section className="relative flex h-[392px] w-full items-center justify-center overflow-hidden px-6 sm:h-[512px]">
        <div className="absolute inset-0 hidden md:block">
          <AsciiRidges exposure={0.6} gain={3} elementSize={14} opacity={1} layers={8} detail={3} />
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[200px] bg-gradient-to-t from-background to-transparent" />
        <div className="relative flex w-full flex-col items-center justify-center text-center">
          <h1 className="mb-2 text-4xl leading-[1.1] text-muted-foreground md:text-5xl lg:text-7xl">Experience</h1>
          <span
            key={word}
            className="animate-[about-word_500ms_ease_both] font-sans text-4xl leading-[1.1] font-semibold text-foreground md:text-5xl lg:text-7xl"
          >
            {word}
          </span>
          <p className="mt-6 max-w-[600px] text-balance font-sans text-base text-paragraph">
            PeridotID gives you one identity for gaming: a passkey-secured wallet on Solana and Rupiah you can
            actually spend — no passwords, no seed phrase, no account to hand over.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <a href="/" className={cn(buttonVariants({ variant: "primary" }), "w-auto px-8")}>
              Get started
            </a>
            {install !== "installed" && (
              <button
                type="button"
                onClick={onInstall}
                className={cn(buttonVariants({ variant: "outline" }), "w-auto flex-row items-center gap-2 px-8")}
              >
                <Download className="size-4" aria-hidden />
                Install app
              </button>
            )}
          </div>
        </div>
      </section>

      <section className="relative border-b border-border">
        <div className="mx-auto w-full max-w-[1280px] px-6 py-16 sm:py-20 md:py-24 lg:px-12">
          <div className="flex flex-col items-center gap-3 text-center">
            <p className="font-sans text-xs tracking-widest text-muted-foreground">Product</p>
            <h2 className="max-w-2xl text-balance font-display text-3xl font-medium tracking-tight text-foreground sm:text-4xl md:text-5xl">
              One identity, a full wallet
            </h2>
            <p className="max-w-xl text-balance font-sans text-base text-paragraph">
              Everything a gamer needs from sign-in to spending — passkeys, multi-chain assets, Rupiah and insight,
              with a Solana smart account underneath.
            </p>
          </div>
          <div className="mt-12 grid gap-4 md:grid-cols-12">
            {PRODUCTS.map(({ title, description, icon: Icon, media, span }) => (
              <Card
                key={title}
                className={cn(
                  "group flex h-full flex-col transition-colors hover:border-white/20 hover:bg-elevated",
                  span,
                )}
              >
                <div className="flex flex-col gap-2 p-6">
                  <div className="flex items-center gap-2.5">
                    <Icon className="size-5 flex-none text-primary" aria-hidden />
                    <h3 className="font-sans text-xl font-medium tracking-tight text-foreground">{title}</h3>
                  </div>
                  <p className="font-sans text-sm text-paragraph">{description}</p>
                </div>
                <div aria-hidden="true" className="flex flex-1 items-center p-3 sm:p-4">
                  <div className="w-full overflow-hidden rounded-lg border border-border bg-background shadow-sm">
                    {media}
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      </section>

      <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-10 px-4 py-16 md:px-16 lg:flex-row lg:py-24">
        <div className="flex flex-1 flex-col gap-3">
          <p className="text-center font-sans text-xs text-muted-foreground md:text-start md:text-sm">
            Understanding PeridotID
          </p>
          <p className="text-center font-sans text-3xl font-semibold text-foreground md:text-start md:text-4xl">
            FAQs
          </p>
          <p className="text-center font-sans text-sm text-paragraph md:text-start md:text-lg">
            Everything you need to know about your PID, your passkey and your Rupiah balance.
          </p>
        </div>
        <div className="mx-5 flex flex-1 flex-col">
          {FAQ.map(({ q, a }) => (
            <details key={q} className="group pb-6">
              <summary className="flex cursor-pointer list-none items-center gap-4 py-8 font-sans text-base font-medium text-foreground select-none md:text-lg [&::-webkit-details-marker]:hidden">
                {q}
                <Plus
                  size={20}
                  aria-hidden
                  className="ml-auto shrink-0 text-muted-foreground transition-transform duration-200 [details[open]_&]:rotate-45"
                />
              </summary>
              <div className="-mt-2 flex flex-col gap-3 font-sans text-sm leading-relaxed text-paragraph md:text-base [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-4">
                {a}
              </div>
            </details>
          ))}
        </div>
      </div>

      <div className="mx-auto w-full max-w-[1100px] px-4 pb-2 md:px-16">
        <p className="font-sans text-xs text-muted-foreground">PeridotID is a product of PT Antigane Labs Indonesia.</p>
      </div>
      <PageFooter />
    </div>
  );
}
