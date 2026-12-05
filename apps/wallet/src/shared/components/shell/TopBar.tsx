import { BrandTop } from "./BrandTop";
import { ProviderSelect } from "./ProviderSelect";

// Phone header (<768): asset source picker on the left, brand on the right —
// the profile lives in the bottom bar now. Mounted once by the shell on tab
// roots so it never unmounts on navigation. From 768 up it is not rendered at
// all: the brand moves into the sidebar.
export function TopBar({ onAddProvider, showSource = false }: { onAddProvider: () => void; showSource?: boolean }) {
  if (!showSource) {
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
