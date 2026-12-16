import { useEffect, useMemo, useState } from 'react';
import { doc, getDoc, Firestore } from 'firebase/firestore';
import {
  BannerConfig,
  BannerRotateMode,
  BannerShardKey,
  BannerSlideItem,
  PopupSwitchMode,
} from '../types/banner';

export const BANNER_SHARD_DOC_IDS: Record<BannerShardKey, string> = {
  sides: 'banner_slot_sides',
  hero: 'banner_slot_hero',
  mobile: 'banner_slot_mobile',
  popup: 'banner_slot_popup',
};

export const BANNER_SHARD_KEYS: BannerShardKey[] = ['sides', 'hero', 'mobile', 'popup'];

export function estimateJsonBytes(value: unknown): number {
  try {
    return new Blob([JSON.stringify(value)]).size;
  } catch {
    return 0;
  }
}

export async function hydrateBannerShards(
  db: Firestore,
  baseData: Partial<BannerConfig>
): Promise<Partial<BannerConfig>> {
  const shards = Array.isArray(baseData?.bannerShards)
    ? baseData.bannerShards.filter((k): k is BannerShardKey => k in BANNER_SHARD_DOC_IDS)
    : [];

  if (shards.length === 0) return baseData;

  const shardSnaps = await Promise.all(
    shards.map(async (key) => {
      try {
        const snap = await getDoc(doc(db, 'settings', BANNER_SHARD_DOC_IDS[key]));
        return snap.exists() ? (snap.data() as Partial<BannerConfig>) : null;
      } catch {
        return null;
      }
    })
  );

  let merged: Partial<BannerConfig> = { ...baseData };
  for (const part of shardSnaps) {
    if (part) {
      merged = { ...merged, ...part };
    }
  }
  return merged;
}

export type BannerSlotKey =
  | 'sideLeft'
  | 'sideRight'
  | 'heroLeft'
  | 'heroRight'
  | 'mobileBanner'
  | 'popup';

export function createBannerSlideId(): string {
  return `slide_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Normalize an array of slides for admin editing, falling back to legacy single URL fields if array isn't populated yet.
 */
export function normalizeEditableBannerItems(
  rawItems?: BannerSlideItem[] | null,
  fallbackImageUrl?: string,
  fallbackLinkUrl?: string,
  fallbackTitle?: string
): BannerSlideItem[] {
  if (Array.isArray(rawItems) && rawItems.length > 0) {
    return rawItems.map((item, idx) => ({
      id: item?.id || `legacy_${idx}_${createBannerSlideId()}`,
      imageUrl: typeof item?.imageUrl === 'string' ? item.imageUrl : '',
      linkUrl: typeof item?.linkUrl === 'string' ? item.linkUrl : '',
      weight:
        typeof item?.weight === 'number' && !Number.isNaN(item.weight)
          ? Math.max(0, Math.min(100, item.weight))
          : Math.round(100 / rawItems.length),
      title: typeof item?.title === 'string' ? item.title : '',
    }));
  }

  const cleanFallbackImg = (fallbackImageUrl || '').trim();
  if (cleanFallbackImg) {
    return [
      {
        id: 'slide_default_0',
        imageUrl: cleanFallbackImg,
        linkUrl: (fallbackLinkUrl || '').trim(),
        weight: 100,
        title: (fallbackTitle || '').trim(),
      },
    ];
  }

  return [];
}

/**
 * Get display-ready items (non-empty imageUrl) for a specific placement slot, supporting both new multi-item arrays and legacy flat fields.
 */
export function getBannerItems(
  config: Partial<BannerConfig> | null | undefined,
  slot: BannerSlotKey
): BannerSlideItem[] {
  if (!config) return [];

  let rawItems: BannerSlideItem[] | undefined;
  let fallbackUrl = '';
  let fallbackLink = '';
  let fallbackTitle = '';

  switch (slot) {
    case 'sideLeft':
      rawItems = config.sideLeftItems;
      fallbackUrl = config.sideLeftUrl || '';
      fallbackLink = config.sideLeftLinkUrl || '';
      break;
    case 'sideRight':
      rawItems = config.sideRightItems;
      fallbackUrl = config.sideRightUrl || '';
      fallbackLink = config.sideRightLinkUrl || '';
      break;
    case 'heroLeft':
      rawItems = config.heroLeftItems;
      fallbackUrl = config.heroLeftUrl || config.leftUrl || '';
      fallbackLink = config.heroLeftLinkUrl || config.leftLinkUrl || '';
      break;
    case 'heroRight':
      rawItems = config.heroRightItems;
      fallbackUrl = config.heroRightUrl || config.rightUrl || '';
      fallbackLink = config.heroRightLinkUrl || config.rightLinkUrl || '';
      break;
    case 'mobileBanner':
      rawItems = config.mobileBannerItems;
      fallbackUrl = config.mobileBannerUrl || '';
      fallbackLink = config.mobileBannerLinkUrl || '';
      break;
    case 'popup':
      rawItems = config.popupItems;
      fallbackUrl = config.popupImageUrl || '';
      fallbackLink = config.popupLinkUrl || '';
      fallbackTitle = config.popupTitle || '';
      break;
  }

  if (Array.isArray(rawItems) && rawItems.length > 0) {
    const valid = rawItems
      .filter((item) => item && typeof item.imageUrl === 'string' && item.imageUrl.trim().length > 0)
      .map((item, idx) => ({
        id: item.id || `${slot}_${idx}`,
        imageUrl: item.imageUrl.trim(),
        linkUrl: (item.linkUrl || '').trim(),
        weight: typeof item.weight === 'number' && !Number.isNaN(item.weight) ? Math.max(0, item.weight) : undefined,
        title: (item.title || '').trim(),
      }));
    if (valid.length > 0) return valid;
  }

  const cleanFallback = fallbackUrl.trim();
  if (cleanFallback) {
    return [
      {
        id: `${slot}_legacy`,
        imageUrl: cleanFallback,
        linkUrl: fallbackLink.trim(),
        weight: 100,
        title: fallbackTitle.trim(),
      },
    ];
  }

  return [];
}

/**
 * Pick an index according to configured % weights.
 * Falls back to uniform distribution if all weights are <= 0.
 */
export function pickWeightedIndex(items: BannerSlideItem[]): number {
  if (!items || items.length === 0) return -1;
  if (items.length === 1) return 0;

  const weights = items.map((item) => {
    const w = Number(item.weight);
    return Number.isFinite(w) && w > 0 ? w : 0;
  });

  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  if (totalWeight <= 0) {
    return Math.floor(Math.random() * items.length);
  }

  const threshold = Math.random() * totalWeight;
  let running = 0;
  for (let i = 0; i < weights.length; i++) {
    running += weights[i];
    if (threshold < running) {
      return i;
    }
  }
  return weights.length - 1;
}

/**
 * Pick the next popup item index based on switch mode ('weighted' or 'sequential').
 */
export function pickNextPopupIndex(
  items: BannerSlideItem[],
  mode: PopupSwitchMode = 'weighted',
  storageKey = 'sensei_popup_seq_idx'
): number {
  if (!items || items.length === 0) return -1;
  if (items.length === 1) return 0;

  if (mode === 'sequential') {
    try {
      const prevRaw = localStorage.getItem(storageKey);
      const prev = prevRaw !== null ? Number(prevRaw) : -1;
      const next = Number.isFinite(prev) && prev >= 0 ? (prev + 1) % items.length : 0;
      localStorage.setItem(storageKey, String(next));
      return next;
    } catch {
      return 0;
    }
  }

  return pickWeightedIndex(items);
}

/**
 * Shared React hook for auto-rotating (every N seconds) or weighted-per-visit banner placements.
 */
export function useBannerRotation(
  items: BannerSlideItem[],
  mode: BannerRotateMode = 'auto',
  intervalSeconds = 5
) {
  const itemsSignature = useMemo(
    () => items.map((item) => `${item.id}|${item.imageUrl}|${item.linkUrl || ''}|${item.weight ?? ''}`).join(';;'),
    [items]
  );

  const safeSeconds = Math.max(2, Math.min(300, Number(intervalSeconds) || 5));

  const [activeIndex, setActiveIndex] = useState<number>(() => {
    if (items.length === 0) return 0;
    return mode === 'weighted' ? Math.max(0, pickWeightedIndex(items)) : 0;
  });
  const [visitedIndices, setVisitedIndices] = useState<Set<number>>(() => new Set([activeIndex]));
  const [isPaused, setIsPaused] = useState(false);

  // Reset / re-pick when item list or mode changes
  useEffect(() => {
    if (items.length === 0) {
      setActiveIndex(0);
      setVisitedIndices(new Set());
      return;
    }
    if (mode === 'weighted') {
      const next = Math.max(0, pickWeightedIndex(items));
      setActiveIndex(next);
      setVisitedIndices(new Set([next]));
    } else {
      setActiveIndex((prev) => {
        const clamped = prev >= items.length ? 0 : prev;
        setVisitedIndices((old) => {
          const filtered = new Set(Array.from(old).filter((i) => i < items.length));
          filtered.add(clamped);
          return filtered;
        });
        return clamped;
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsSignature, mode]);

  // Mark any newly active slide as visited so it stays mounted in memory across rotations
  useEffect(() => {
    if (items.length === 0) return;
    const clamped = activeIndex % items.length;
    setVisitedIndices((prev) => {
      if (prev.has(clamped)) return prev;
      const next = new Set(prev);
      next.add(clamped);
      return next;
    });
  }, [activeIndex, items.length]);

  // Auto-rotate timer when in 'auto' mode with > 1 slide
  useEffect(() => {
    if (mode !== 'auto' || items.length <= 1 || isPaused) return;

    const timer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % items.length);
    }, safeSeconds * 1000);

    return () => window.clearInterval(timer);
  }, [mode, items.length, safeSeconds, isPaused, itemsSignature]);

  const safeIndex = items.length > 0 ? activeIndex % items.length : 0;
  const activeItem = items.length > 0 ? items[safeIndex] : null;

  return {
    activeItem,
    activeIndex: safeIndex,
    visitedIndices,
    totalCount: items.length,
    setActiveIndex,
    setIsPaused,
  };
}
