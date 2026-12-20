// Loads chain + token registry metadata for agent payment assets so base-unit
// amounts are shown with the asset's real decimals (never a guessed scale).
import { API_BASE_URL } from "../../../shared/app/config";
import { getCachedChains, refreshRegistryChains } from "../../../shared/data/selectedChains";
import { clearRegistryTokensCache, registryTokens } from "../../../shared/data/tokenRegistry";
import { parseAgentAsset, type AssetMetadata } from "./agentPaymentsModel";
import type { AgentPaymentsTransport } from "./agentPaymentsApi";

export function resetAssetCatalogForTests(): void {
  clearRegistryTokensCache();
}

async function tokensForChain(
  transport: Pick<AgentPaymentsTransport, "get">,
  chain: string,
): Promise<ReturnType<typeof registryTokens> extends Promise<infer T> ? T : never> {
  const m = /^(eip155|solana):(.+)$/.exec(chain);
  if (!m) return [];
  return registryTokens(transport, m[1], m[2]);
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
