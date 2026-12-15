import { useMemo } from "react";
import { Avatar as DiceBear, Style, type StyleDefinition } from "@dicebear/core";
import thumbs from "@dicebear/styles/thumbs.json";
import { cn } from "../../styles/cn";

// One generated fallback so identities without a photo still read as distinct.
// Seed is the pid: stable across screens and unchanged by display-name edits.
const style = new Style(thumbs as StyleDefinition);
const cache = new Map<string, string>();

function generated(seed: string, size: number) {
  const key = `${seed}:${size}`;
  let uri = cache.get(key);
  if (!uri) {
    uri = new DiceBear(style, { seed, size }).toDataUri();
    cache.set(key, uri);
  }
  return uri;
}

export function Avatar({
  src,
  seed,
  size = 32,
  className,
}: {
  src?: string | null;
  seed: string;
  /** Pixel size for the generated fallback (existing photos keep their own aspect). */
  size?: number;
  className?: string;
}) {
  const uri = useMemo(() => src || generated(seed, size), [src, seed, size]);
  return <img src={uri} alt="" width={size} height={size} className={cn("object-cover", className)} />;
}
