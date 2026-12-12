import { BrandTop } from "./BrandTop";
import { ProviderSelect } from "./ProviderSelect";
import { useWideLayout } from "../../hooks/useWideLayout";

// Phone header, owned by each parent page (Home, Money, Activity, Insight,
// Profile): asset source picker on the left where the page has one, brand on the
// right. Past 768 it renders nothing — the sidebar already carries the brand.
// Pushed screens never use it; they share PushHeader's boilerplate.
export function TopBar({ onAddProvider, showSource = false }: { onAddProvider?: () => void; showSource?: boolean }) {
  const wide = useWideLayout();
  if (wide) return null;
  if (!showSource || !onAddProvider) {
    return (
      <div className="px-6 pb-3 pt-5">
        <BrandTop />
      </div>
    );
  }
  return (
    <div className="flex flex-row items-center justify-between gap-3 px-6 pb-3 pt-5">
      <ProviderSelect onAddProvider={onAddProvider} />
      <BrandTop />
    </div>
  );
}
