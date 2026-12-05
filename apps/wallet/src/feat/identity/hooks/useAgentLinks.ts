import type { AgentIdentityLinkView, AgentLinkStartView, ApiError } from "@peridotvault/pid-types";
import { useCallback, useEffect, useState } from "react";
import { usePeridot } from "../../../shared/app/AppContext";

/** Any ApiError shape → Error, so the screen can render one message. */
function unwrap<T>(res: T | ApiError): T {
  const maybe = res as ApiError;
  if (maybe && typeof maybe === "object" && "error" in maybe && !Array.isArray(res)) {
    throw new Error(typeof maybe.error === "string" ? maybe.error : "Request failed");
  }
  return res as T;
}

/**
 * Agent ID attachment for this PID (docs/plan/07-agent-integration.md).
 * The browser cannot sign for an Agentic Wallet, so `start` hands the EIP-712
 * request to the holder's trusted client and `finish` takes the signature back.
 * Holder status is re-read by the API on finish — never trusted from here.
 */
export function useAgentLinks() {
  const { peridot } = usePeridot();
  const [links, setLinks] = useState<AgentIdentityLinkView[]>([]);
  const [request, setRequest] = useState<AgentLinkStartView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const res = await peridot.agent.links();
    setLinks(Array.isArray(res) ? (res as AgentIdentityLinkView[]) : []);
  }, [peridot]);

  useEffect(() => {
    reload().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [reload]);

  const run = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const start = (input: { reportedName: string; holderAddress: string }) =>
    run(async () => {
      const view = unwrap(await peridot.agent.startLink(input));
      setRequest(view);
      return view;
    });

  const finish = (input: { signature: string; signatureRecovery?: string; registryTxHash?: string }) =>
    run(async () => {
      if (!request) throw new Error("Prepare a signing request first");
      const link = unwrap(await peridot.agent.finishLink({ challengeId: request.challengeId, ...input }));
      setRequest(null);
      await reload();
      return link;
    });

  const checkRegistry = (id: string) =>
    run(async () => {
      const link = unwrap(await peridot.agent.checkRegistry(id));
      await reload();
      return link;
    });

  const unlink = (id: string) =>
    run(async () => {
      const ok = await peridot.agent.unlink(id);
      await reload();
      return ok;
    });

  return { links, request, busy, error, start, finish, checkRegistry, unlink, reset: () => setRequest(null) };
}
