import type { ExploreAsset } from '@peridotvault/pid-types';
export function mergeExplore(previous: ExploreAsset[], next: ExploreAsset[]): ExploreAsset[] {
  return [...new Map([...previous, ...next].map((item) => [item.id, item])).values()];
}
