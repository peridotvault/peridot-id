// Loads chain + token registry metadata for agent payment assets so base-unit
// amounts are shown with the asset's real decimals (never a guessed scale).
import type { RegistryToken } from "@peridotvault/pid-types";
import { API_BASE_URL } from "../../../shared/app/config";
import { getCachedChains, refreshRegistryChains } from "../../../shared/data/selectedChains";
import { parseAgentAsset, type AssetMetadata } from "./agentPaymentsModel";
import type { AgentPaymentsTransport } from "./agentPaymentsApi";

const TOKEN_TTL_MS = 60_000;
const tokenCache = new Map<string, { at: number; rows: RegistryToken[] }>();

export function resetAssetCatalogForTests(): void {
  tokenCache.clear();
}

async function tokensForChain(
  transport: Pick<AgentPaymentsTransport, "get">,
  chain: string,
): Promise<RegistryToken[]> {
  const m = /^(eip155|solana):(.+)$/.exec(chain);
  if (!m) return [];
  const hit = tokenCache.get(chain);
  if (hit && Date.now() - hit.at < TOKEN_TTL_MS) return hit.rows;
  try {
    const res = await transport.get<RegistryToken[]>(
      `/v1/tokens?namespace=${encodeURIComponent(m[1])}&reference=${encodeURIComponent(m[2])}`,
    );
    const rows = res.ok && Array.isArray(res.data) ? (res.data as RegistryToken[]) : [];
    tokenCache.set(chain, { at: Date.now(), rows });
    return rows;
  } catch {
    return [];
  }
}

export async function loadAssetMetadata(
  transport: Pick<AgentPaymentsTransport, "get">,
  assets: string[],
): Promise<AssetMetadata> {
  let chains = getCachedChains();
  if (!chains) chains = await refreshRegistryChains(API_BASE_URL).catch(() => []);
  const chainKeys = new Set<string>();
  for (const asset of assets) {
    const parsed = parseAgentAsset(asset);
    if (parsed) chainKeys.add(parsed.chain);
  }
  const lists = await Promise.all([...chainKeys].map((chain) => tokensForChain(transport, chain)));
  const tokens = lists.flat();
  return { chains: chains ?? [], tokens };
}
