import { useEffect, useState } from 'react';
import { getItem } from '../engine/items.ts';

/** How long the rare-drop banner stays up (matches the 3D loot beam). */
export const RARE_BANNER_MS = 4000;

/**
 * Celebratory rare-drop banner state driven by the latest loot beam. A new rare beam shows the
 * banner for `RARE_BANNER_MS`; when the beam is cleared (zone change) the banner is cleared too —
 * the effect cleanup cancels the pending hide timer, so it must hide here or it would stay stuck.
 */
export function useRareBanner(beam: { id: number; itemId: string; rare: boolean } | null | undefined) {
  const [rareBanner, setRareBanner] = useState<{ id: number; name: string } | null>(null);
  useEffect(() => {
    if (!beam?.rare) {
      setRareBanner(null);
      return;
    }
    setRareBanner({ id: beam.id, name: getItem(beam.itemId).name });
    const t = setTimeout(() => setRareBanner((b) => (b?.id === beam.id ? null : b)), RARE_BANNER_MS);
    return () => clearTimeout(t);
  }, [beam]);
  return rareBanner;
}
