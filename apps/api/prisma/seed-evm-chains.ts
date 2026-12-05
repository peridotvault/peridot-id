// Syncs the chain registry with the curated EVM mainnet list (prisma/chains-evm.ts).
// Safe to re-run:
//  - a chain already registered is never overwritten, so dashboard edits survive;
//  - a previously seeded row that fell out of the list is removed only when it is
//    still untouched (inactive, no RPC) and nothing references it.
// Run: `pnpm --filter @peridotvault/pid-api db:chains:evm`
import { PrismaClient } from "@prisma/client";
import { EVM_MAINNET_CHAINS } from "./chains-evm";

const prisma = new PrismaClient();

async function main() {
  let added = 0;
  for (const chain of EVM_MAINNET_CHAINS) {
    const existing = await prisma.chain.findUnique({
      where: { namespace_reference: { namespace: "eip155", reference: chain.chainId } },
      select: { id: true },
    });
    if (existing) continue;
    await prisma.chain.create({
      data: {
        namespace: "eip155",
        reference: chain.chainId,
        name: chain.name,
        nativeSymbol: chain.nativeSymbol,
        decimals: 18,
        rpcUrls: [],
        logoUrl: chain.logoUrl,
        isTestnet: false,
        isActive: false,
      },
    });
    added += 1;
  }

  const keep = EVM_MAINNET_CHAINS.map((chain) => chain.chainId);
  const stale = await prisma.chain.findMany({
    where: { namespace: "eip155", isTestnet: false, isActive: false, rpcUrls: { equals: [] }, reference: { notIn: keep } },
    select: { id: true },
  });
  let removed = 0;
  let kept = 0;
  for (const row of stale) {
    try {
      await prisma.chain.delete({ where: { id: row.id } });
      removed += 1;
    } catch {
      kept += 1; // referenced by an account/token/contract row — keep it
    }
  }

  console.log(`EVM chains: ${added} added, ${removed} removed, ${kept} kept (referenced).`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
