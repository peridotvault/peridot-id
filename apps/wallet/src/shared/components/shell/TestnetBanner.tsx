import { useNetworkMode } from "../../hooks/useNetworkMode";
import { setNetworkMode } from "../../data/networkMode";
import { Button } from "../ui/Button";

// Announcement bar at the very top of the app (above the header, nav and info
// rail): the persistent TESTNET warning — ANT-15 safety req 4. Mounted once by
// AppColumn so every screen, push and column layout carries it.
export function TestnetBanner() {
  const net = useNetworkMode();
  if (!net.testnet) return null;
  return (
    <div className="flex w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-border bg-secondary px-6 py-2">
      <span className="font-sans text-xs font-bold tracking-[1px] text-foreground">TESTNET — test money only</span>
      <Button
        type="button"
        variant="outline"
        className="min-h-10 whitespace-nowrap px-4 text-xs"
        onClick={() => setNetworkMode("mainnet")}
      >
        Switch to Mainnet
      </Button>
    </div>
  );
}
