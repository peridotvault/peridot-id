import { API_BASE_URL } from "./config";

const CALLBACK_KEYS = ["data", "nonce", "phantom_encryption_public_key", "errorCode", "errorMessage"] as const;

/**
 * `/wallet-callback` landing: Phantom redirected the OS here (usually the
 * default browser, not the installed PWA). Forward the encrypted query to the
 * mailbox the originating app is polling, then tell the user to go back.
 * Runs standalone from main.tsx — no session, no app boot.
 */
export async function runWalletCallback(): Promise<void> {
  document.getElementById("splash")?.remove();
  const params = new URLSearchParams(window.location.search);
  const flow = params.get("flow") ?? "";
  const payload: Record<string, string> = {};
  for (const key of CALLBACK_KEYS) {
    const value = params.get(key);
    if (value) payload[key] = value;
  }
  let delivered = false;
  if (flow && Object.keys(payload).length > 0) {
    try {
      const res = await fetch(
        `${API_BASE_URL}/v1/auth/wallet/deeplink-callbacks/${encodeURIComponent(flow)}`,
        { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
      );
      delivered = res.ok;
    } catch {
      delivered = false;
    }
  }
  const root = document.getElementById("root");
  if (!root) return;
  root.textContent = "";
  const box = document.createElement("main");
  box.style.cssText =
    "min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center;background:#151515;color:#ededed;font-family:Manrope,system-ui,sans-serif;";
  const title = document.createElement("h1");
  title.style.cssText = "margin:0;font-size:20px;font-weight:600;";
  title.textContent = delivered ? "Sign-in received" : "Sign-in link expired";
  const hint = document.createElement("p");
  hint.style.cssText = "margin:0;max-width:360px;color:#a0a0a0;font-size:14px;line-height:1.5;";
  hint.textContent = delivered
    ? "Go back to the PeridotID app to finish signing in. You can close this tab."
    : "Go back to the PeridotID app and try again. You can close this tab.";
  box.append(title, hint);
  root.append(box);
}
