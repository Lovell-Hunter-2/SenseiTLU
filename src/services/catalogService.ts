/**
 * Catalog Service (Zero-Firestore-Read Mode)
 *
 * Serves subjects and study materials directly from static CDN json (/data/catalog.json)
 * with Memory + LocalStorage caching and ETag-friendly HTTP revalidation.
 * Cuts Firestore reads by 95-100% and eliminates redundant CDN bandwidth transfers.
 */

export interface StaticDocument {
  id: string;
  subjectId?: string;
  title: string;
  type: string;
  url?: string;
  chapter?: string;
  isHidden?: boolean;
  isFolder?: boolean;
  items?: Array<{ title: string; url: string }>;
  createdAt?: any;
}

export interface StaticSubject {
  id: string;
  name: string;
  iconName?: string;
  description?: string;
  isPriority?: boolean;
  createdAt?: any;
}

export interface CatalogData {
  lastUpdated: string;
  version: number;
  subjects: StaticSubject[];
  documents: Record<string, StaticDocument[]>;
}

const CATALOG_URL = '/data/catalog.json';
const LOCAL_STORAGE_KEY = 'sensei_static_catalog_v1';
const LAST_CHECK_STORAGE_KEY = 'sensei_catalog_last_checked_at';
const BUILD_ID_STORAGE_KEY = 'sensei_catalog_build_id';
const REVALIDATE_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes across refreshes unless new deploy or forced

let memoryCatalog: CatalogData | null = null;
let isFetchingPromise: Promise<CatalogData | null> | null = null;
let isRevalidatingPromise: Promise<CatalogData | null> | null = null;
let lastRevalidationTime = 0;

function getCurrentBuildId(): string {
  try {
    return typeof __APP_BUILD_ID__ !== 'undefined' ? String(__APP_BUILD_ID__) : '';
  } catch {
    return '';
  }
}

function getStoredLastCheck(): number {
  try {
    return Number(localStorage.getItem(LAST_CHECK_STORAGE_KEY) || 0);
  } catch {
    return 0;
  }
}

function markCheckedNow(buildId: string): void {
  const now = Date.now();
  lastRevalidationTime = now;
  try {
    localStorage.setItem(LAST_CHECK_STORAGE_KEY, String(now));
    if (buildId) {
      localStorage.setItem(BUILD_ID_STORAGE_KEY, buildId);
    }
  } catch {}
}

function isNewDeploymentBuild(currentBuildId: string): boolean {
  if (!currentBuildId) return false;
  try {
    const saved = localStorage.getItem(BUILD_ID_STORAGE_KEY) || '';
    return saved !== currentBuildId;
  } catch {
    return false;
  }
}

/**
 * Revalidate the catalog from CDN in the background without blocking the UI.
 * Relies on HTTP ETag / 304 Not Modified (no random timestamp cache-busting)
 * and automatically triggers once whenever a new build is deployed.
 */
export async function revalidateCatalogInBackground(force = false): Promise<CatalogData | null> {
  const now = Date.now();
  const currentBuildId = getCurrentBuildId();
  const newDeploy = isNewDeploymentBuild(currentBuildId);
  const lastStoredCheck = getStoredLastCheck();
  const effectiveLastCheck = Math.max(lastRevalidationTime, lastStoredCheck);

  if (!force && !newDeploy && now - effectiveLastCheck < REVALIDATE_COOLDOWN_MS) {
    return memoryCatalog;
  }

  if (isRevalidatingPromise && !force) {
    return isRevalidatingPromise;
  }

  const run = async (): Promise<CatalogData | null> => {
    markCheckedNow(currentBuildId);
    try {
      const response = await fetch(CATALOG_URL, {
        cache: force || newDeploy ? 'reload' : 'default',
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) return null;
      const incoming: CatalogData = await response.json();
      if (!incoming || !Array.isArray(incoming.subjects) || incoming.subjects.length === 0) return null;

      const currentVersion = memoryCatalog?.version || 0;
      const currentUpdated = memoryCatalog?.lastUpdated || '';

      const isNewer = incoming.version !== currentVersion || incoming.lastUpdated !== currentUpdated;
      if (isNewer || !memoryCatalog) {
        memoryCatalog = incoming;
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(incoming));
        } catch {}

        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('sensei-catalog-updated', { detail: incoming }));
        }
      }
      return incoming;
    } catch {
      // Network error or offline - silently ignore
      return null;
    } finally {
      isRevalidatingPromise = null;
    }
  };

  isRevalidatingPromise = run();
  return isRevalidatingPromise;
}

/**
 * Load the catalog from static file or cache (Stale-While-Revalidate)
 * Returns cached catalog instantly (0ms) and only checks CDN when cooldown expires or deploy changes.
 */
export async function loadCatalog(forceFresh = false): Promise<CatalogData | null> {
  if (forceFresh) {
    return revalidateCatalogInBackground(true);
  }

  // 1. If memory catalog exists, return immediately & conditionally revalidate if stale/new build
  if (memoryCatalog) {
    revalidateCatalogInBackground(false).catch(() => {});
    return memoryCatalog;
  }

  // 2. Check LocalStorage next
  try {
    const stored = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (stored) {
      const parsed: CatalogData = JSON.parse(stored);
      if (parsed && Array.isArray(parsed.subjects) && parsed.subjects.length > 0) {
        memoryCatalog = parsed;
        revalidateCatalogInBackground(false).catch(() => {});
        return parsed;
      }
    }
  } catch {
    // ignore parsing error
  }

  // 3. Fallback: First time visitor with empty cache - fetch directly using HTTP cache / ETag
  if (isFetchingPromise) {
    return isFetchingPromise;
  }

  const currentBuildId = getCurrentBuildId();
  isFetchingPromise = (async () => {
    try {
      const response = await fetch(CATALOG_URL, {
        cache: 'default',
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) {
        throw new Error(`Failed to fetch catalog: ${response.status}`);
      }

      const data: CatalogData = await response.json();
      markCheckedNow(currentBuildId);
      if (data && Array.isArray(data.subjects) && data.subjects.length > 0) {
        memoryCatalog = data;
        try {
          localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(data));
        } catch {}
        return data;
      }
      return memoryCatalog;
    } catch (err) {
      console.warn('[CatalogService] Could not load /data/catalog.json:', err);
      return memoryCatalog;
    } finally {
      isFetchingPromise = null;
    }
  })();

  return isFetchingPromise;
}

/**
 * Get static subjects (0 Firestore reads)
 */
export async function getStaticSubjects(forceFresh = false): Promise<StaticSubject[] | null> {
  const catalog = await loadCatalog(forceFresh);
  if (catalog && Array.isArray(catalog.subjects) && catalog.subjects.length > 0) {
    return catalog.subjects;
  }
  return null;
}

/**
 * Get static documents for a given subject (0 Firestore reads)
 */
export async function getStaticDocuments(subjectId: string, forceFresh = false): Promise<StaticDocument[] | null> {
  const catalog = await loadCatalog(forceFresh);
  if (catalog && catalog.documents && catalog.documents[subjectId]) {
    return catalog.documents[subjectId];
  }
  return null;
}

/**
 * Save / Update catalog in client storage
 */
export function setCatalogDataLocally(data: CatalogData): void {
  memoryCatalog = data;
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(data));
  } catch (e) {
    console.warn('[CatalogService] Failed to persist catalog in localStorage:', e);
  }
}

/**
 * Sync catalog directly to GitHub repository via GitHub REST API
 * This triggers an automatic Vercel redeployment without any manual downloads or git commands!
 */
export async function syncCatalogToGitHub(
  data: CatalogData,
  token: string,
  owner: string = 'Lovell-Hunter-2',
  repo: string = 'SenseiTLU',
  branch: string = 'main'
): Promise<{ success: boolean; message: string; commitUrl?: string; sha?: string }> {
  try {
    const filePath = 'public/data/catalog.json';
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`;

    // 1. Get current file SHA if exists
    let sha: string | undefined;
    const getRes = await fetch(`${apiUrl}?ref=${branch}`, {
      headers: {
        'Authorization': `Bearer ${token.trim()}`,
        'Accept': 'application/vnd.github+json',
      }
    });

    if (getRes.ok) {
      const existing = await getRes.json();
      sha = existing.sha;
    } else if (getRes.status !== 404) {
      const errText = await getRes.text();
      throw new Error(`Không thể kết nối GitHub (Mã ${getRes.status}): ${errText}`);
    }

    // 2. Base64 encode JSON
    const jsonStr = JSON.stringify(data, null, 2);
    // Safe utf-8 base64 encoding in browser
    const base64Content = btoa(
      encodeURIComponent(jsonStr).replace(/%([0-9A-F]{2})/g, (_, p1) =>
        String.fromCharCode(parseInt(p1, 16))
      )
    );

    // 3. Put to GitHub
    const putRes = await fetch(apiUrl, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${token.trim()}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        message: `Chore: Cập nhật catalog.json (${data.subjects.length} môn học) qua Sensei Admin`,
        content: base64Content,
        sha: sha,
        branch: branch
      })
    });

    if (!putRes.ok) {
      const putErr = await putRes.text();
      throw new Error(`GitHub từ chối lưu file (${putRes.status}): ${putErr}`);
    }

    const putData = await putRes.json();
    return {
      success: true,
      message: `Đã đẩy commit lên GitHub thành công! Vercel đang tự động kích hoạt Build & Deploy (~30s).`,
      commitUrl: putData.commit?.html_url,
      sha: putData.commit?.sha
    };
  } catch (err: any) {
    console.error('Error syncing catalog to GitHub:', err);
    return {
      success: false,
      message: err.message || 'Lỗi khi đồng bộ lên GitHub'
    };
  }
}
