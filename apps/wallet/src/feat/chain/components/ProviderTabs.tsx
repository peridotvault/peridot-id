import { Pressable } from "../../../shared/components/ui/Pressable";
import { Wallet } from "../../../shared/components/icons";

export interface ProviderTab {
  key: string;
  label: string;
  image?: string;
}

// Provider strip shared by Send and Receive: one tab per provider, scrolls
// sideways when there are more than fit the width.
export function ProviderTabs({
  providers,
  activeKey,
  onSelect,
  a11yPrefix,
}: {
  providers: ProviderTab[];
  activeKey?: string;
  onSelect: (key: string) => void;
  /** Screen-reader verb phrase, e.g. "Send from" / "Receive to". */
  a11yPrefix: string;
}) {
  return (
    <div className="-mx-[var(--content-pad,1.5rem)] flex gap-2 overflow-x-auto px-[var(--content-pad,1.5rem)] pb-1">
      {providers.map((p) => {
        const active = p.key === activeKey;
        return (
          <Pressable
            key={p.key}
            className="shrink-0"
            onPress={() => onSelect(p.key)}
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${a11yPrefix} ${p.label}`}
          >
            <div
              className={`flex items-center gap-2 rounded-md border px-3 py-2 ${
                active ? "border-primary bg-elevated" : "border-border hover:bg-hover"
              }`}
            >
              {p.image ? (
                <img
                  src={p.image}
                  alt=""
                  width={16}
                  height={16}
                  loading="lazy"
                  crossOrigin="anonymous"
                  referrerPolicy="no-referrer"
                  className="shrink-0 object-contain"
                />
              ) : (
                <Wallet size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
              <span className="whitespace-nowrap font-sans text-sm font-medium text-foreground">{p.label}</span>
            </div>
          </Pressable>
        );
      })}
    </div>
  );
}
