"use client";

import { useState } from "react";
import type { Chain, PeridotClient } from "@peridotvault/pid-sdk-js";
import { unwrap } from "../../shared/api";
import { ERROR, FIELD, MUTED, MiniButton } from "../../shared/ui/kit";
import { Textarea } from "../../shared/ui/textarea";

export function EditChainForm({
  client,
  chain,
  onDone,
}: {
  client: PeridotClient;
  chain: Chain;
  onDone: () => void;
}) {
  const [name, setName] = useState(chain.name);
  const [symbol, setSymbol] = useState(chain.nativeSymbol);
  const [decimals, setDecimals] = useState(String(chain.decimals ?? ""));
  const [rpcUrls, setRpcUrls] = useState((chain.rpcUrls ?? []).join("\n"));
  const [explorerUrl, setExplorerUrl] = useState(chain.explorerUrl ?? "");
  const [logoUrl, setLogoUrl] = useState(chain.logoUrl ?? "");
  const [uploading, setUploading] = useState(false);
  const [isTestnet, setIsTestnet] = useState(chain.isTestnet);
  const [isActive, setIsActive] = useState(chain.isActive);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const uploadLogo = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const updated = await client.admin
        .uploadChainLogo(chain.id, file)
        .then((r) => unwrap({ ok: true, data: r }, "Uploading logo"));
      setLogoUrl(updated.logoUrl ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    if (!name.trim() || !symbol.trim()) {
      setError("Name and native symbol are required.");
      return;
    }
    const parsedDecimals = decimals.trim() === "" ? undefined : Number.parseInt(decimals.trim(), 10);
    if (parsedDecimals !== undefined && (!Number.isInteger(parsedDecimals) || parsedDecimals < 0)) {
      setError("Decimals must be a whole number of 0 or more.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await client.admin
        .updateChain(chain.id, {
          name: name.trim(),
          nativeSymbol: symbol.trim(),
          ...(parsedDecimals !== undefined ? { decimals: parsedDecimals } : {}),
          rpcUrls: rpcUrls.split("\n").map((u) => u.trim()).filter(Boolean),
          ...(explorerUrl.trim() ? { explorerUrl: explorerUrl.trim() } : {}),
          ...(logoUrl.trim() ? { logoUrl: logoUrl.trim() } : {}),
          isTestnet,
          isActive,
        })
        .then((r) => unwrap({ ok: true, data: r }, "Saving chain"));
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className={`break-all rounded-lg border border-line bg-background px-3 py-2 font-sans text-xs ${MUTED}`}>
        {chain.namespace}:{chain.reference} · id {chain.id}
      </div>
      {error && <p role="alert" className={`mt-3 text-sm ${ERROR}`}>{error}</p>}
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="text-sm">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} className={FIELD} />
        </label>
        <label className="text-sm">
          Native symbol
          <input value={symbol} onChange={(e) => setSymbol(e.target.value)} maxLength={12} className={FIELD} />
        </label>
        <label className="text-sm">
          Decimals
          <input
            value={decimals}
            onChange={(e) => setDecimals(e.target.value)}
            inputMode="numeric"
            placeholder="18"
            className={`${FIELD} font-sans`}
          />
        </label>
        <label className="text-sm">
          Explorer URL
          <input
            value={explorerUrl}
            onChange={(e) => setExplorerUrl(e.target.value)}
            placeholder="https://…"
            inputMode="url"
            maxLength={256}
            className={FIELD}
          />
        </label>
        <div className="text-sm sm:col-span-2">
          <span>Logo</span>
          <div className="mt-1 flex items-center gap-3">
            {logoUrl ? (
              <img src={logoUrl} alt="" className="h-8 w-8 rounded-full" />
            ) : (
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-muted text-xs font-bold">
                {symbol.slice(0, 3).toUpperCase() || "?"}
              </span>
            )}
            <label className="inline-flex cursor-pointer items-center rounded-md border border-line px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground">
              {uploading ? "Uploading…" : "Upload to our storage"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                disabled={uploading || busy}
                onChange={(e) => {
                  void uploadLogo(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
          <input
            value={logoUrl}
            onChange={(e) => setLogoUrl(e.target.value)}
            placeholder="https://… (or upload above)"
            inputMode="url"
            maxLength={512}
            className={`${FIELD} mt-2`}
          />
        </div>
        <label className="text-sm sm:col-span-2">
          RPC URLs <span className={MUTED}>(one per line, max 5)</span>
          <Textarea
            value={rpcUrls}
            onChange={(e) => setRpcUrls(e.target.value)}
            placeholder="https://…"
            rows={3}
            spellCheck={false}
            className="font-sans"
          />
        </label>
      </div>
      <div className="mt-3 flex gap-6">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={isTestnet}
            onChange={(e) => setIsTestnet(e.target.checked)}
            className="h-4 w-4 accent-brand-1"
          />
          Testnet
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
            className="h-4 w-4 accent-brand-1"
          />
          Active
        </label>
      </div>
      <MiniButton variant="solid" size="lg"
        type="button"
        onClick={save}
        disabled={busy}
        className="mt-4"
      >
        {busy ? "Saving…" : "Save chain"}
      </MiniButton>
    </div>
  );
}
