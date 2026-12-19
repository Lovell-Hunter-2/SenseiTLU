import { useState, useEffect } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { BannerConfig, DEFAULT_BANNER_CONFIG, normalizeMascotSrc } from '../types/banner';
import { getCachedData, setCachedData, CacheTTL } from '../services/cacheService';
import { useAuth } from '../contexts/AuthContext';
import { hydrateBannerShards } from '../utils/bannerRotation';

const CACHE_KEY = 'sensei_banner_config_v2';
const LAST_CHECK_KEY = 'sensei_banner_last_check_v2';
const STUDENT_THROTTLE_MS = 12 * 60 * 60 * 1000; // 12 hours across all tabs/reloads
const ADMIN_THROTTLE_MS = 15 * 60 * 1000; // 15 minutes for admin (edits reflect instantly via custom event)
let inflightStudentFetch: Promise<BannerConfig | null> | null = null;

function readLastCheck(): number {
  try {
    return Number(localStorage.getItem(LAST_CHECK_KEY) || 0);
  } catch {
    return 0;
  }
}

function writeLastCheck(ts: number): void {
  try {
    localStorage.setItem(LAST_CHECK_KEY, String(ts));
  } catch {}
}

function sanitizeItems(raw?: any): BannerConfig['sideLeftItems'] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item === 'object')
    .map((item, idx) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `item_${idx}`,
      imageUrl: typeof item.imageUrl === 'string' ? item.imageUrl : '',
      linkUrl: typeof item.linkUrl === 'string' ? item.linkUrl : '',
      weight:
        typeof item.weight === 'number' && !Number.isNaN(item.weight)
          ? Math.max(0, Math.min(100, item.weight))
          : undefined,
      title: typeof item.title === 'string' ? item.title : '',
    }));
}

function normalizeSeconds(val: any, fallback = 5): number {
  const num = Number(val);
  return Number.isFinite(num) && num >= 2 ? Math.min(300, Math.round(num)) : fallback;
}

function normalizeBannerConfig(raw?: Partial<BannerConfig> | null): BannerConfig {
  const merged = { ...DEFAULT_BANNER_CONFIG, ...(raw || {}) };
  return {
    ...merged,
    webTheme: merged.webTheme === 'christmas' ? 'christmas' : 'default',
    mainMascot: normalizeMascotSrc(merged.mainMascot),
    heroLeftItems: sanitizeItems(merged.heroLeftItems),
    heroLeftRotateMode: merged.heroLeftRotateMode === 'weighted' ? 'weighted' : 'auto',
    heroLeftRotateSeconds: normalizeSeconds(merged.heroLeftRotateSeconds, 5),
    heroRightItems: sanitizeItems(merged.heroRightItems),
    heroRightRotateMode: merged.heroRightRotateMode === 'weighted' ? 'weighted' : 'auto',
    heroRightRotateSeconds: normalizeSeconds(merged.heroRightRotateSeconds, 5),
    sideLeftItems: sanitizeItems(merged.sideLeftItems),
    sideLeftRotateMode: merged.sideLeftRotateMode === 'weighted' ? 'weighted' : 'auto',
    sideLeftRotateSeconds: normalizeSeconds(merged.sideLeftRotateSeconds, 5),
    sideRightItems: sanitizeItems(merged.sideRightItems),
    sideRightRotateMode: merged.sideRightRotateMode === 'weighted' ? 'weighted' : 'auto',
    sideRightRotateSeconds: normalizeSeconds(merged.sideRightRotateSeconds, 5),
    mobileBannerItems: sanitizeItems(merged.mobileBannerItems),
    mobileBannerRotateMode: merged.mobileBannerRotateMode === 'weighted' ? 'weighted' : 'auto',
    mobileBannerRotateSeconds: normalizeSeconds(merged.mobileBannerRotateSeconds, 5),
    popupItems: sanitizeItems(merged.popupItems),
    popupSwitchMode: merged.popupSwitchMode === 'sequential' ? 'sequential' : 'weighted',
  };
}

function fetchStudentBannerConfigOnce(cached?: BannerConfig | null): Promise<BannerConfig | null> {
  if (inflightStudentFetch) {
    return inflightStudentFetch;
  }

  inflightStudentFetch = (async () => {
    try {
      // If we already have a cached config with a version, check the tiny ~50B meta doc (1 Read Unit) first
      if (cached && cached.bannerMetaVersion) {
        try {
          const metaSnap = await getDoc(doc(db, 'settings', 'banner_meta'));
          if (metaSnap.exists()) {
            const remoteVersion = Number(metaSnap.data()?.version || 0);
            if (remoteVersion > 0 && remoteVersion === cached.bannerMetaVersion) {
              writeLastCheck(Date.now());
              setCachedData(CACHE_KEY, cached, CacheTTL.DAY);
              return cached;
            }
          }
        } catch {
          // Proceed to fallback or full fetch if meta read fails
        }
      }

      const snap = await getDoc(doc(db, 'settings', 'heroImages'));
      if (snap.exists()) {
        const raw = snap.data() as BannerConfig;
        const data = await hydrateBannerShards(db, raw);
        const merged = normalizeBannerConfig(data);
        setCachedData(CACHE_KEY, merged, CacheTTL.DAY);
        writeLastCheck(Date.now());
        window.dispatchEvent(new CustomEvent('sensei_hero_images_updated', { detail: merged }));
        return merged;
      }
      return null;
    } catch (err) {
      console.warn('Banner fetch error, fallback to cache:', err);
      return null;
    } finally {
      inflightStudentFetch = null;
    }
  })();

  return inflightStudentFetch;
}

export function useBannerConfig() {
  const { isAdmin } = useAuth();
  const [config, setConfig] = useState<BannerConfig>(() => {
    const cached = getCachedData<BannerConfig>(CACHE_KEY, true);
    return normalizeBannerConfig(cached);
  });

  useEffect(() => {
    // 1. Instant Cache Hydration
    const cached = getCachedData<BannerConfig>(CACHE_KEY, true);
    if (cached) {
      setConfig(normalizeBannerConfig(cached));
    }

    // 2. LocalStorage-persisted fetch throttle + 1-read version check
    const now = Date.now();
    const lastCheck = readLastCheck();
    const throttleMs = isAdmin ? ADMIN_THROTTLE_MS : STUDENT_THROTTLE_MS;

    if (!cached || now - lastCheck > throttleMs) {
      fetchStudentBannerConfigOnce(cached).then((merged) => {
        if (merged) {
          setConfig(merged);
        }
      });
    }

    // 3. Local custom event listener for instant reflection across hooks/saves
    const handleLocalUpdate = (e: any) => {
      if (e.detail) {
        writeLastCheck(Date.now());
        setConfig((prev) => normalizeBannerConfig({ ...prev, ...e.detail }));
      }
    };
    window.addEventListener('sensei_hero_images_updated', handleLocalUpdate);

    return () => {
      window.removeEventListener('sensei_hero_images_updated', handleLocalUpdate);
    };
  }, [isAdmin]);

  return config;
}

// Global helper to track doc clicks for 'docs' popup trigger
export function incrementDocViewCounter(): number {
  try {
    const current = Number(sessionStorage.getItem('sensei_doc_views_count') || 0) + 1;
    sessionStorage.setItem('sensei_doc_views_count', String(current));
    window.dispatchEvent(new CustomEvent('sensei_doc_viewed', { detail: { count: current } }));
    return current;
  } catch (e) {
    return 1;
  }
}
