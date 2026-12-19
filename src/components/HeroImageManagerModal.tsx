import React, { useState, useEffect, useMemo } from "react";
import { ensureModelViewerLoaded } from "../utils/modelViewerLoader";
import { 
  X, 
  UploadCloud, 
  Cloud, 
  Link as LinkIcon, 
  Monitor, 
  Smartphone, 
  Layers, 
  Sparkles, 
  Clock, 
  FileText, 
  Compass, 
  CheckCircle2,
  Columns,
  Ruler,
  Eye,
  Palette,
  Snowflake,
  RotateCcw,
  Check,
  AlertCircle,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Percent,
  RefreshCw,
  Shuffle,
  ListOrdered
} from "lucide-react";
import { doc, getDoc, setDoc, serverTimestamp } from "firebase/firestore";
import { db } from "../firebase";
import { setCachedData, CacheTTL } from "../services/cacheService";
import { GoogleOAuthProvider, useGoogleLogin } from '@react-oauth/google';
import {
  BannerConfig,
  BannerRotateMode,
  BannerShardKey,
  BannerSlideItem,
  DEFAULT_BANNER_CONFIG,
  DEFAULT_MAIN_MASCOT,
  MASCOT_OPTIONS,
  PopupSwitchMode,
  WebTheme,
  normalizeMascotSrc,
  withMascotVersion,
} from "../types/banner";
import {
  BANNER_SHARD_DOC_IDS,
  BANNER_SHARD_KEYS,
  createBannerSlideId,
  estimateJsonBytes,
  hydrateBannerShards,
  normalizeEditableBannerItems,
  pickNextPopupIndex,
  useBannerRotation,
} from "../utils/bannerRotation";

const SHARD_THRESHOLD_BYTES = 780 * 1024;
const DOC_HARD_LIMIT_BYTES = 950 * 1024;

const SHARD_LABELS: Record<BannerShardKey, string> = {
  sides: 'Banner Dọc 2 Bên Lề',
  hero: 'Ảnh Trang Chủ (Hero)',
  mobile: 'Banner Điện Thoại (Ngang)',
  popup: 'Quảng Cáo Pop-up',
};

const SHARD_FIELD_MAP: Record<BannerShardKey, (keyof BannerConfig)[]> = {
  sides: [
    'sideLeftItems',
    'sideLeftRotateMode',
    'sideLeftRotateSeconds',
    'sideLeftUrl',
    'sideLeftLinkUrl',
    'sideRightItems',
    'sideRightRotateMode',
    'sideRightRotateSeconds',
    'sideRightUrl',
    'sideRightLinkUrl',
  ],
  hero: [
    'heroLeftItems',
    'heroLeftRotateMode',
    'heroLeftRotateSeconds',
    'heroLeftUrl',
    'heroLeftLinkUrl',
    'leftUrl',
    'leftLinkUrl',
    'heroRightItems',
    'heroRightRotateMode',
    'heroRightRotateSeconds',
    'heroRightUrl',
    'heroRightLinkUrl',
    'rightUrl',
    'rightLinkUrl',
  ],
  mobile: [
    'mobileBannerItems',
    'mobileBannerRotateMode',
    'mobileBannerRotateSeconds',
    'mobileBannerUrl',
    'mobileBannerLinkUrl',
  ],
  popup: [
    'popupEnabled',
    'popupTitle',
    'popupItems',
    'popupSwitchMode',
    'popupImageUrl',
    'popupLinkUrl',
    'popupTriggerType',
    'popupFrequency',
  ],
};

function normalizeExternalImageUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('data:')) return trimmed;
  // Auto-convert standard Google Drive share/view/uc links to reliable direct image CDN URL
  const fileMatch = trimmed.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (fileMatch?.[1]) {
    return `https://lh3.googleusercontent.com/d/${fileMatch[1]}`;
  }
  const idMatch = trimmed.match(/drive\.google\.com\/(?:open|uc)\?[^#]*[?&]id=([a-zA-Z0-9_-]+)/) ||
    trimmed.match(/drive\.google\.com\/(?:open|uc)\?id=([a-zA-Z0-9_-]+)/);
  if (idMatch?.[1]) {
    return `https://lh3.googleusercontent.com/d/${idMatch[1]}`;
  }
  return trimmed;
}

type BannerCompressionPreset = 'hero' | 'sides' | 'mobile' | 'popup';

const SLOT_COMPRESSION_PRESETS: Record<
  BannerCompressionPreset,
  { maxDim: number; targetBytes: number }
> = {
  hero: { maxDim: 320, targetBytes: 12 * 1024 },   // Displayed ~128-160px wide -> <=12 KB
  sides: { maxDim: 340, targetBytes: 15 * 1024 },  // Displayed 160px wide -> <=15 KB
  mobile: { maxDim: 520, targetBytes: 15 * 1024 }, // Mobile horizontal strip -> <=15 KB
  popup: { maxDim: 480, targetBytes: 18 * 1024 },  // Modal popup -> <=18 KB
};

async function compressImageSourceToTargetWebp(
  srcDataUrl: string,
  preset: BannerCompressionPreset = 'popup'
): Promise<string> {
  if (!srcDataUrl || srcDataUrl.startsWith('data:image/gif')) {
    return srcDataUrl;
  }

  const { maxDim, targetBytes } = SLOT_COMPRESSION_PRESETS[preset];

  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(srcDataUrl);
    img.onload = () => {
      try {
        let width = img.width || maxDim;
        let height = img.height || maxDim;

        if (width > height) {
          if (width > maxDim) {
            height = Math.max(1, Math.round((height * maxDim) / width));
            width = maxDim;
          }
        } else {
          if (height > maxDim) {
            width = Math.max(1, Math.round((width * maxDim) / height));
            height = maxDim;
          }
        }

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(srcDataUrl);
          return;
        }

        const renderWithSize = (w: number, h: number, quality: number): string => {
          canvas.width = w;
          canvas.height = h;
          ctx.clearRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          return canvas.toDataURL('image/webp', quality);
        };

        let best = renderWithSize(width, height, 0.68);
        const qualities = [0.56, 0.45, 0.36];

        for (const q of qualities) {
          if (best.length <= targetBytes) break;
          const candidate = renderWithSize(width, height, q);
          if (candidate.length < best.length) best = candidate;
        }

        // If still over budget, step dimensions down by 20% once
        if (best.length > targetBytes && width > 180 && height > 120) {
          const w2 = Math.max(120, Math.round(width * 0.8));
          const h2 = Math.max(80, Math.round(height * 0.8));
          const candidate = renderWithSize(w2, h2, 0.42);
          if (candidate.length < best.length) best = candidate;
        }

        // Keep original if somehow original was already smaller
        if (srcDataUrl.startsWith('data:') && srcDataUrl.length < best.length) {
          resolve(srcDataUrl);
        } else {
          resolve(best);
        }
      } catch {
        resolve(srcDataUrl);
      }
    };
    img.src = srcDataUrl;
  });
}

const CLIENT_ID = import.meta.env.VITE_OAUTH_CLIENT_ID || "";

let cachedDriveAuth: { token: string; expiresAt: number } | null = null;

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64Data] = dataUrl.split(',');
  const mimeMatch = header.match(/data:([^;]+);/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/webp';
  const binary = atob(base64Data || '');
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

async function compressImageForDrive(rawDataUrl: string, mimeType?: string): Promise<Blob> {
  if (!rawDataUrl || mimeType === 'image/gif' || rawDataUrl.startsWith('data:image/gif')) {
    return dataUrlToBlob(rawDataUrl);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(dataUrlToBlob(rawDataUrl));
    img.onload = () => {
      try {
        const MAX_DIM = 960;
        let width = img.width || MAX_DIM;
        let height = img.height || MAX_DIM;
        if (width > height) {
          if (width > MAX_DIM) {
            height = Math.max(1, Math.round((height * MAX_DIM) / width));
            width = MAX_DIM;
          }
        } else if (height > MAX_DIM) {
          width = Math.max(1, Math.round((width * MAX_DIM) / height));
          height = MAX_DIM;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrlToBlob(rawDataUrl));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const outUrl = canvas.toDataURL('image/webp', 0.82);
        resolve(dataUrlToBlob(outUrl));
      } catch {
        resolve(dataUrlToBlob(rawDataUrl));
      }
    };
    img.src = rawDataUrl;
  });
}

async function getOrCreateDriveBannerFolder(token: string): Promise<string | null> {
  try {
    const q = encodeURIComponent(
      "name='SenseiTLU_Banners' and mimeType='application/vnd.google-apps.folder' and trashed=false"
    );
    const searchRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&pageSize=1`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (searchRes.ok) {
      const data = await searchRes.json();
      if (data.files?.[0]?.id) return data.files[0].id;
    }

    const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'SenseiTLU_Banners',
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    if (createRes.ok) {
      const created = await createRes.json();
      return created.id || null;
    }
  } catch {
    // Fallback to Drive root if folder lookup fails
  }
  return null;
}

async function uploadBlobToGoogleDrive(
  blob: Blob,
  filename: string,
  token: string,
  folderId?: string | null
): Promise<string> {
  const metadata: Record<string, any> = {
    name: filename,
    mimeType: blob.type || 'image/webp',
  };
  if (folderId) {
    metadata.parents = [folderId];
  }

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', blob);

  const uploadRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    }
  );
  if (!uploadRes.ok) {
    const errText = await uploadRes.text();
    throw new Error(`Upload Drive thất bại (${uploadRes.status}): ${errText}`);
  }
  const uploaded = await uploadRes.json();
  const fileId = uploaded.id;
  if (!fileId) {
    throw new Error('Không nhận được File ID từ Google Drive.');
  }

  const permRes = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}/permissions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ role: 'reader', type: 'anyone' }),
  });
  if (!permRes.ok) {
    console.warn('Could not set public reader permission on Drive file:', fileId);
  }

  return `https://lh3.googleusercontent.com/d/${fileId}`;
}

interface Props {
  isOpen?: boolean;
  onClose?: () => void;
  inline?: boolean;
}

const DriveDirectUploadButton = ({
  multiple = false,
  label = 'Lên Drive (0 KB)',
  className = '',
  onUploaded,
  onError,
}: {
  multiple?: boolean;
  label?: string;
  className?: string;
  onUploaded: (urls: string[]) => void;
  onError?: (msg: string) => void;
}) => {
  const [uploading, setUploading] = useState(false);
  const pendingFilesRef = React.useRef<File[]>([]);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  const processUpload = async (files: File[], token: string) => {
    if (files.length === 0) return;
    setUploading(true);
    try {
      const folderId = await getOrCreateDriveBannerFolder(token);
      const uploadedUrls: string[] = [];
      for (const file of files) {
        const rawDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error('Không đọc được file ảnh'));
          reader.onloadend = () => resolve((reader.result as string) || '');
          reader.readAsDataURL(file);
        });
        const blob = await compressImageForDrive(rawDataUrl, file.type);
        const ext = blob.type === 'image/gif' ? 'gif' : 'webp';
        const cleanName = `${file.name.replace(/\.[^.]+$/, '')}_${Date.now()}.${ext}`;
        const url = await uploadBlobToGoogleDrive(blob, cleanName, token, folderId);
        uploadedUrls.push(url);
      }
      if (uploadedUrls.length > 0) {
        onUploaded(uploadedUrls);
      }
    } catch (err: any) {
      cachedDriveAuth = null;
      onError?.(err?.message || 'Lỗi khi tải ảnh lên Google Drive.');
    } finally {
      pendingFilesRef.current = [];
      setUploading(false);
    }
  };

  const login = useGoogleLogin({
    scope: 'https://www.googleapis.com/auth/drive.file',
    onSuccess: (tokenResponse) => {
      const expiresInSec = Number(tokenResponse.expires_in) || 3000;
      cachedDriveAuth = {
        token: tokenResponse.access_token,
        expiresAt: Date.now() + Math.max(60, expiresInSec - 120) * 1000,
      };
      processUpload(pendingFilesRef.current, tokenResponse.access_token);
    },
    onError: () => {
      pendingFilesRef.current = [];
      onError?.('Chưa cấp quyền Google Drive nên không thể tải ảnh lên.');
    },
  });

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;

    if (cachedDriveAuth && Date.now() < cachedDriveAuth.expiresAt) {
      processUpload(files, cachedDriveAuth.token);
    } else {
      pendingFilesRef.current = files;
      login();
    }
  };

  return (
    <label
      className={
        className ||
        'flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-800 rounded-lg cursor-pointer hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors text-xs font-semibold'
      }
      title="Chọn ảnh từ máy và tự động đẩy lên Google Drive công khai (0 KB Firestore, 0 KB Vercel)"
    >
      <UploadCloud className={`w-3.5 h-3.5 ${uploading ? 'animate-bounce' : ''}`} />
      <span>{uploading ? 'Đang đẩy Drive...' : label}</span>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple={multiple}
        disabled={uploading}
        className="hidden"
        onChange={handleFileChange}
      />
    </label>
  );
};

const DriveMigrateAllButton = ({
  count,
  onMigrateWithToken,
  onError,
}: {
  count: number;
  onMigrateWithToken: (token: string) => Promise<void>;
  onError: (msg: string) => void;
}) => {
  const [migrating, setMigrating] = useState(false);

  const runMigration = async (token: string) => {
    setMigrating(true);
    try {
      await onMigrateWithToken(token);
    } catch (err: any) {
      cachedDriveAuth = null;
      onError(err?.message || 'Lỗi khi chuyển ảnh sang Google Drive.');
    } finally {
      setMigrating(false);
    }
  };

  const login = useGoogleLogin({
    scope: 'https://www.googleapis.com/auth/drive.file',
    onSuccess: (tokenResponse) => {
      const expiresInSec = Number(tokenResponse.expires_in) || 3000;
      cachedDriveAuth = {
        token: tokenResponse.access_token,
        expiresAt: Date.now() + Math.max(60, expiresInSec - 120) * 1000,
      };
      runMigration(tokenResponse.access_token);
    },
    onError: () => {
      onError('Chưa cấp quyền Google Drive nên không thể chuyển ảnh lên Drive.');
    },
  });

  const handleClick = () => {
    if (migrating) return;
    if (cachedDriveAuth && Date.now() < cachedDriveAuth.expiresAt) {
      runMigration(cachedDriveAuth.token);
    } else {
      login();
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={migrating}
      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
      title="Đẩy toàn bộ ảnh tải từ máy hiện tại lên Google Drive công khai để Firestore giảm về ~2 KB"
    >
      <Cloud className={`w-3.5 h-3.5 ${migrating ? 'animate-bounce' : ''}`} />
      {migrating ? 'Đang chuyển lên Drive...' : `Đưa ${count} ảnh lên Drive (0 KB)`}
    </button>
  );
};

const DrivePicker = ({ onPick }: { onPick: (url: string) => void }) => {
  const login = useGoogleLogin({
    scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.metadata.readonly',
    onSuccess: (tokenResponse) => {
      const loadPicker = async () => {
         await new Promise((resolve) => {
            if ((window as any).google?.picker) {
                resolve(true);
            } else {
                const script = document.createElement('script');
                script.src = 'https://apis.google.com/js/api.js';
                script.onload = () => {
                    (window as any).gapi.load('picker', () => resolve(true));
                }
                document.body.appendChild(script);
            }
         });
         
         const pickerOrigin =
          window.location.ancestorOrigins &&
          window.location.ancestorOrigins.length > 0
            ? window.location.ancestorOrigins[window.location.ancestorOrigins.length - 1]
            : window.location.origin;

        const view = new (window as any).google.picker.DocsView((window as any).google.picker.ViewId.DOCS)
          .setMimeTypes('image/png,image/jpeg,image/jpg,image/webp,image/gif');

        const picker = new (window as any).google.picker.PickerBuilder()
          .addView(view)
          .setOAuthToken(tokenResponse.access_token)
          .setCallback((data: any) => {
            if (data.action === (window as any).google.picker.Action.PICKED) {
              const file = data.docs[0];
              onPick(`https://lh3.googleusercontent.com/d/${file.id}`);
            }
          })
          .setOrigin(pickerOrigin)
          .build();
        picker.setVisible(true);
      };
      loadPicker();
    }
  });

  return (
    <button
      type="button"
      onClick={() => login()}
      className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 rounded-lg cursor-pointer hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors text-xs font-semibold"
    >
      <Cloud className="w-3.5 h-3.5" /> Drive
    </button>
  );
};

/* =========================================================================
   REALISTIC MINI LIVE PREVIEWS (Mô phỏng thực tế giao diện khi hiển thị)
   ========================================================================= */

// 1. Desktop Subject Detail Skyscraper Preview
const SidesLivePreview = ({
  leftItems,
  leftMode,
  leftSeconds,
  rightItems,
  rightMode,
  rightSeconds,
}: {
  leftItems: BannerSlideItem[];
  leftMode: BannerRotateMode;
  leftSeconds: number;
  rightItems: BannerSlideItem[];
  rightMode: BannerRotateMode;
  rightSeconds: number;
}) => {
  const validLeft = useMemo(() => leftItems.filter((i) => i.imageUrl.trim()), [leftItems]);
  const validRight = useMemo(() => rightItems.filter((i) => i.imageUrl.trim()), [rightItems]);
  const leftRot = useBannerRotation(validLeft, leftMode, leftSeconds);
  const rightRot = useBannerRotation(validRight, rightMode, rightSeconds);

  return (
    <div className="w-full rounded-2xl bg-slate-950 border border-slate-800/90 overflow-hidden shadow-2xl p-3 text-slate-100 select-none">
      {/* Browser Bar */}
      <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-800 text-[10px] text-slate-400">
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-red-500/80" />
          <span className="w-2 h-2 rounded-full bg-yellow-500/80" />
          <span className="w-2 h-2 rounded-full bg-green-500/80" />
          <span className="ml-2 font-mono text-slate-500 text-[9px]">senseitlu.edu.vn/subject/tieng-anh</span>
        </div>
        <span className="text-[10px] text-blue-400 font-semibold flex items-center gap-1">
          <Monitor className="w-3 h-3" /> Màn hình máy tính (Môn học)
        </span>
      </div>

      {/* Top Navbar */}
      <div className="flex items-center justify-between py-1 px-2 mb-2.5 bg-slate-900/80 rounded-lg text-[9px] text-slate-400 border border-slate-800/60">
        <div className="flex items-center gap-2 font-bold text-white">
          <span className="text-blue-400">🎓</span> SenseiTLU
          <span className="font-normal text-slate-400 ml-1">Trang chủ</span>
          <span className="font-normal text-slate-400">Blog</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="bg-slate-800 px-1.5 py-0.5 rounded text-[8px] text-amber-300">22:00</span>
          <div className="w-4 h-4 rounded-full bg-blue-500 text-[8px] text-center font-bold text-white leading-4">A</div>
        </div>
      </div>

      {/* 3-Column Layout: Left Skyscraper - Content Center - Right Skyscraper */}
      <div className="flex justify-between items-start gap-2 min-h-[175px]">
        {/* Left Skyscraper Column */}
        <div className="w-16 shrink-0 flex flex-col items-center gap-1">
          {leftRot.activeItem?.imageUrl ? (
            <div className="w-full rounded-lg overflow-hidden border border-blue-500/50 shadow-lg bg-slate-900">
              <img
                key={`${leftRot.activeItem.id}-${leftRot.activeIndex}`}
                src={leftRot.activeItem.imageUrl}
                alt="Banner trái"
                className="w-full h-36 object-contain object-top animate-in fade-in duration-300"
              />
            </div>
          ) : (
            <div className="w-full h-36 border border-dashed border-slate-800 rounded-lg flex items-center justify-center p-1 text-center bg-slate-900/30">
              <span className="text-[7.5px] text-slate-600 font-medium leading-tight">Chưa đặt banner trái</span>
            </div>
          )}
          {validLeft.length > 1 && (
            <span className="text-[8px] text-blue-300 font-mono">
              {leftRot.activeIndex + 1}/{validLeft.length} · {leftMode === 'auto' ? `${leftSeconds}s` : '%'}
            </span>
          )}
        </div>

        {/* Middle Content */}
        <div className="flex-1 max-w-[280px] mx-auto text-center space-y-1 py-0.5">
          <div className="inline-flex items-center gap-1 text-[11px] font-bold text-white">
            <span>📘 Tiếng Anh đầu ra</span>
          </div>
          <div className="w-fit mx-auto px-2 py-0.5 rounded-full bg-blue-950/60 border border-blue-800/40 text-[7px] text-blue-300">
            Lượt truy cập: Hôm nay: 5 • Tổng: 420
          </div>
          <div className="w-44 mx-auto py-1 px-2 rounded-full bg-slate-900 border border-slate-800 text-[8px] text-slate-500 text-left truncate">
            🔍 Tìm kiếm môn học khác...
          </div>

          {/* Action bar & Cards */}
          <div className="text-left pt-1">
            <span className="text-[8px] font-bold uppercase text-slate-400 tracking-wider">Tài liệu môn học</span>
            <div className="grid grid-cols-2 gap-1 mt-1">
              <div className="p-1.5 rounded-md bg-slate-900/90 border border-slate-800 text-[7px]">
                <span className="block font-semibold text-slate-200 truncate">Destination B1</span>
                <div className="mt-1 bg-blue-600 text-white rounded text-[7px] px-1 py-0.5 w-fit">Xem tài liệu</div>
              </div>
              <div className="p-1.5 rounded-md bg-slate-900/90 border border-slate-800 text-[7px]">
                <span className="block font-semibold text-slate-200 truncate">English Vocab</span>
                <div className="mt-1 bg-blue-600 text-white rounded text-[7px] px-1 py-0.5 w-fit">Xem tài liệu</div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Skyscraper Column */}
        <div className="w-16 shrink-0 flex flex-col items-center gap-1">
          {rightRot.activeItem?.imageUrl ? (
            <div className="w-full rounded-lg overflow-hidden border border-blue-500/50 shadow-lg bg-slate-900">
              <img
                key={`${rightRot.activeItem.id}-${rightRot.activeIndex}`}
                src={rightRot.activeItem.imageUrl}
                alt="Banner phải"
                className="w-full h-36 object-contain object-top animate-in fade-in duration-300"
              />
            </div>
          ) : (
            <div className="w-full h-36 border border-dashed border-slate-800 rounded-lg flex items-center justify-center p-1 text-center bg-slate-900/30">
              <span className="text-[7.5px] text-slate-600 font-medium leading-tight">Chưa đặt banner phải</span>
            </div>
          )}
          {validRight.length > 1 && (
            <span className="text-[8px] text-indigo-300 font-mono">
              {rightRot.activeIndex + 1}/{validRight.length} · {rightMode === 'auto' ? `${rightSeconds}s` : '%'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

// 2. Desktop Home Hero Preview
const HeroLivePreview = ({
  leftItems,
  leftMode,
  leftSeconds,
  rightItems,
  rightMode,
  rightSeconds,
}: {
  leftItems: BannerSlideItem[];
  leftMode: BannerRotateMode;
  leftSeconds: number;
  rightItems: BannerSlideItem[];
  rightMode: BannerRotateMode;
  rightSeconds: number;
}) => {
  const validLeft = useMemo(() => leftItems.filter((i) => i.imageUrl.trim()), [leftItems]);
  const validRight = useMemo(() => rightItems.filter((i) => i.imageUrl.trim()), [rightItems]);
  const leftRot = useBannerRotation(validLeft, leftMode, leftSeconds);
  const rightRot = useBannerRotation(validRight, rightMode, rightSeconds);

  return (
    <div className="w-full rounded-2xl bg-slate-950 border border-slate-800/90 overflow-hidden shadow-2xl p-3 text-slate-100 select-none">
      {/* Browser Bar */}
      <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-800 text-[10px] text-slate-400">
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-red-500/80" />
          <span className="w-2 h-2 rounded-full bg-yellow-500/80" />
          <span className="w-2 h-2 rounded-full bg-green-500/80" />
          <span className="ml-2 font-mono text-slate-500 text-[9px]">senseitlu.edu.vn</span>
        </div>
        <span className="text-[10px] text-emerald-400 font-semibold flex items-center gap-1">
          <Monitor className="w-3 h-3" /> Trang chủ máy tính (Hero)
        </span>
      </div>

      {/* Top Navbar */}
      <div className="flex items-center justify-between py-1 px-2 mb-2 bg-slate-900/80 rounded-lg text-[9px] text-slate-400 border border-slate-800/60">
        <div className="flex items-center gap-2 font-bold text-white">
          <span className="text-blue-400">🎓</span> SenseiTLU
          <span className="font-normal text-blue-400 ml-1">Trang chủ</span>
          <span className="font-normal text-slate-400">Blog</span>
        </div>
        <div className="w-4 h-4 rounded-full bg-blue-500 text-[8px] text-center font-bold text-white leading-4">A</div>
      </div>

      {/* Hero Section with left & right images flanking search */}
      <div className="relative flex items-center justify-between gap-2 py-3 px-2 bg-slate-900/40 rounded-xl min-h-[125px]">
        {/* Left Hero Image */}
        <div className="w-20 shrink-0 flex flex-col items-center justify-center gap-1">
          {leftRot.activeItem?.imageUrl ? (
            <img
              key={`${leftRot.activeItem.id}-${leftRot.activeIndex}`}
              src={leftRot.activeItem.imageUrl}
              alt="Hero Trái"
              className="max-w-full max-h-20 object-contain drop-shadow-md rounded-lg animate-in fade-in duration-300"
            />
          ) : (
            <div className="w-16 h-16 border border-dashed border-slate-800 rounded-lg flex items-center justify-center text-[7px] text-slate-600 text-center p-1 bg-slate-900/20">
              Chưa đặt ảnh trái
            </div>
          )}
          {validLeft.length > 1 && (
            <span className="text-[8px] text-blue-300 font-mono">
              {leftRot.activeIndex + 1}/{validLeft.length} · {leftMode === 'auto' ? `${leftSeconds}s` : '%'}
            </span>
          )}
        </div>

        {/* Middle Hero Title & Search */}
        <div className="flex-1 text-center space-y-1">
          <div className="text-xs font-extrabold text-white">
            📚 Tài liệu <span className="text-blue-400">SenseiTLU</span>
          </div>
          <p className="text-[8px] text-slate-400 max-w-[200px] mx-auto truncate">
            Nền tảng chia sẻ tài liệu học tập sinh viên TLU
          </p>
          <div className="w-48 mx-auto py-1 px-2.5 rounded-xl bg-slate-900 border border-slate-700/80 text-[8px] text-slate-400 text-left flex items-center gap-1.5 shadow-xs">
            <span>🔍</span> Tìm môn học...
          </div>
        </div>

        {/* Right Hero Image */}
        <div className="w-20 shrink-0 flex flex-col items-center justify-center gap-1">
          {rightRot.activeItem?.imageUrl ? (
            <img
              key={`${rightRot.activeItem.id}-${rightRot.activeIndex}`}
              src={rightRot.activeItem.imageUrl}
              alt="Hero Phải"
              className="max-w-full max-h-20 object-contain drop-shadow-md rounded-lg animate-in fade-in duration-300"
            />
          ) : (
            <div className="w-16 h-16 border border-dashed border-slate-800 rounded-lg flex items-center justify-center text-[7px] text-slate-600 text-center p-1 bg-slate-900/20">
              Chưa đặt ảnh phải
            </div>
          )}
          {validRight.length > 1 && (
            <span className="text-[8px] text-indigo-300 font-mono">
              {rightRot.activeIndex + 1}/{validRight.length} · {rightMode === 'auto' ? `${rightSeconds}s` : '%'}
            </span>
          )}
        </div>
      </div>

      {/* Subject Cards Preview */}
      <div className="mt-2 pt-2 border-t border-slate-900/80">
        <span className="text-[8px] font-bold uppercase text-slate-500 tracking-wider">Danh sách môn học</span>
        <div className="grid grid-cols-3 gap-1.5 mt-1">
          <div className="p-1.5 rounded-md bg-slate-900 border border-slate-800 text-[7px] text-slate-300">
            📘 English Books
          </div>
          <div className="p-1.5 rounded-md bg-slate-900 border border-slate-800 text-[7px] text-slate-300">
            🌐 Tiếng Anh 1
          </div>
          <div className="p-1.5 rounded-md bg-slate-900 border border-slate-800 text-[7px] text-slate-300">
            💻 Cơ sở dữ liệu
          </div>
        </div>
      </div>
    </div>
  );
};

// 3. Mobile Live Phone Preview
const MobileLivePreview = ({
  items,
  mode,
  seconds,
}: {
  items: BannerSlideItem[];
  mode: BannerRotateMode;
  seconds: number;
}) => {
  const validItems = useMemo(() => items.filter((i) => i.imageUrl.trim()), [items]);
  const rot = useBannerRotation(validItems, mode, seconds);

  return (
    <div className="w-full flex justify-center py-2 select-none">
      <div className="w-60 bg-slate-950 border-4 border-slate-700 rounded-3xl p-3 shadow-2xl relative flex flex-col overflow-hidden text-slate-100">
        {/* Top Phone Notch / Island */}
        <div className="w-16 h-2.5 bg-slate-800 rounded-full mx-auto mb-2 shrink-0" />

        {/* Phone Header */}
        <div className="flex items-center justify-between pb-1.5 border-b border-slate-800 text-[9px] text-slate-400">
          <span className="font-bold text-white flex items-center gap-1">
            <span className="text-blue-400">🎓</span> SenseiTLU
          </span>
          <span className="text-[10px]">☰</span>
        </div>

        {/* Clock widget pill */}
        <div className="flex items-center justify-center gap-2 my-1 text-[8px] text-slate-400">
          <span className="bg-slate-900 px-2 py-0.5 rounded-full border border-slate-800 text-amber-300">🌸 22:00</span>
          <span className="bg-slate-900 px-2 py-0.5 rounded-full border border-slate-800">🌱 2h 40s</span>
        </div>

        {/* Title */}
        <div className="text-center my-0.5">
          <div className="text-[10px] font-bold text-white">📚 Tài liệu SenseiTLU</div>
        </div>

        {/* Search Input */}
        <div className="w-full py-1 px-2 rounded-xl bg-slate-900 border border-slate-800 text-[8px] text-slate-400 text-left mb-1.5">
          🔍 Tìm môn học...
        </div>

        {/* The Horizontal Mobile Banner */}
        <div className="w-full my-1 relative">
          {rot.activeItem?.imageUrl ? (
            <div className="w-full h-12 rounded-lg overflow-hidden border border-amber-500/50 shadow-xs bg-slate-900 relative">
              <img
                key={`${rot.activeItem.id}-${rot.activeIndex}`}
                src={rot.activeItem.imageUrl}
                alt="Banner ngang"
                className="w-full h-full object-cover animate-in fade-in duration-300"
              />
              {validItems.length > 1 && (
                <span className="absolute bottom-0.5 right-1 px-1 rounded bg-slate-950/80 text-[7px] text-amber-300 font-mono">
                  {rot.activeIndex + 1}/{validItems.length} · {mode === 'auto' ? `${seconds}s` : '%'}
                </span>
              )}
            </div>
          ) : (
            <div className="w-full h-10 border border-dashed border-slate-800 rounded-lg flex items-center justify-center text-[7.5px] text-slate-600 bg-slate-900/30">
              Chưa đặt banner ngang
            </div>
          )}
        </div>

        {/* Subject List */}
        <div className="mt-1 space-y-1">
          <div className="text-[7px] font-bold uppercase text-slate-500">Danh sách môn học</div>
          <div className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[8px] flex justify-between items-center">
            <span>📘 English Books</span>
            <span className="text-[7px] text-blue-400">Xem ngay →</span>
          </div>
          <div className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[8px] flex justify-between items-center">
            <span>🌐 Tiếng Anh đầu ra</span>
            <span className="text-[7px] text-blue-400">Xem ngay →</span>
          </div>
        </div>
      </div>
    </div>
  );
};

// 4. Pop-up Live Dialog Preview (Frameless clean image with floating X & sample switcher)
const PopupLivePreview = ({
  items,
  fallbackTitle,
  switchMode,
  enabled,
}: {
  items: BannerSlideItem[];
  fallbackTitle?: string;
  switchMode: PopupSwitchMode;
  enabled?: boolean;
}) => {
  const validItems = useMemo(() => items.filter((i) => i.imageUrl.trim()), [items]);
  const [previewIdx, setPreviewIdx] = useState(0);

  const safeIdx = validItems.length > 0 ? previewIdx % validItems.length : 0;
  const activeItem = validItems[safeIdx] || null;
  const displayTitle = (activeItem?.title || fallbackTitle || '').trim();

  const handleTestNext = () => {
    if (validItems.length <= 1) return;
    if (switchMode === 'sequential') {
      setPreviewIdx((prev) => (prev + 1) % validItems.length);
    } else {
      const next = pickNextPopupIndex(validItems, 'weighted', 'sensei_popup_preview_seq');
      setPreviewIdx(Math.max(0, next));
    }
  };

  return (
    <div className="w-full rounded-2xl bg-slate-950 border border-slate-800/90 p-5 relative overflow-hidden shadow-2xl min-h-[190px] flex flex-col items-center justify-center gap-3 select-none">
      <div className="w-full flex items-center justify-center">
        {enabled && activeItem?.imageUrl ? (
          <div className="relative flex flex-col items-center animate-in zoom-in-95 duration-200">
            {displayTitle && (
              <div className="mb-2 px-2.5 py-0.5 bg-slate-900 text-white rounded-full border border-slate-700 text-[9px] font-semibold flex items-center gap-1 shadow-md">
                <span>{displayTitle}</span>
              </div>
            )}

            <div className="relative">
              <div className="absolute -top-2.5 -right-2.5 w-6 h-6 bg-slate-900 hover:bg-red-600 text-white rounded-full flex items-center justify-center border border-white/20 shadow-xl text-[10px] font-bold z-10">
                ✕
              </div>
              <div className="w-64 max-h-48 rounded-2xl overflow-hidden shadow-2xl bg-transparent flex items-center justify-center border border-slate-700/40">
                <img
                  key={`${activeItem.id}-${safeIdx}`}
                  src={activeItem.imageUrl}
                  alt="Popup preview"
                  className="w-full h-auto max-h-44 object-contain rounded-2xl animate-in fade-in duration-200"
                />
              </div>
            </div>

            <span className="mt-2 text-[10px] text-slate-400 underline">Bỏ qua quảng cáo</span>
          </div>
        ) : (
          <div className="text-center p-5 rounded-xl border border-dashed border-slate-800 bg-slate-900/40">
            <span className="text-xs text-slate-400 font-medium block">
              {!enabled
                ? '⚠️ Pop-up hiện đang TẮT (Gạt công tắc Bật phía trên để kích hoạt)'
                : 'Chưa có link ảnh Pop-up'}
            </span>
          </div>
        )}
      </div>

      {enabled && validItems.length > 1 && (
        <div className="flex items-center gap-2 pt-1">
          <span className="text-[10px] text-slate-400 font-mono">
            Ảnh {safeIdx + 1}/{validItems.length}
            {switchMode === 'weighted' && typeof activeItem?.weight === 'number'
              ? ` (${activeItem.weight}%)`
              : ''}
          </span>
          <button
            type="button"
            onClick={handleTestNext}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] font-semibold text-purple-300 cursor-pointer transition-colors"
          >
            <RefreshCw className="w-3 h-3" /> Thử lần bật tiếp theo
          </button>
        </div>
      )}
    </div>
  );
};

// 5. Web UI Theme Live Comparison Preview (Immune to active page theme via .xmas-preview-preserve)
const WebThemeLivePreview = ({ theme }: { theme: WebTheme }) => {
  const isXmas = theme === "christmas";
  return (
    <div
      className="xmas-preview-preserve w-full rounded-2xl overflow-hidden border select-none shadow-lg transition-all"
      style={{
        backgroundColor: isXmas ? "#0D2B1F" : "#020617",
        borderColor: isXmas ? "#2D6A4F" : "#1E293B",
        color: isXmas ? "#F0EDE8" : "#F8FAFC",
      }}
    >
      {/* Mini Navbar */}
      <div
        className="px-3 py-2 flex items-center justify-between border-b"
        style={{
          backgroundColor: isXmas ? "#07160E" : "#0F172A",
          borderColor: isXmas ? "#2D6A4F" : "#1E293B",
        }}
      >
        <div className="flex items-center gap-1.5 text-[10px] font-bold">
          <span>{isXmas ? "🎄" : "🎓"}</span>
          <span
            style={{
              color: isXmas ? "#F5C842" : "#60A5FA",
              fontFamily: isXmas ? "'Playfair Display', Georgia, serif" : undefined,
            }}
          >
            SenseiTLU
          </span>
        </div>
        <div className="flex items-center gap-2 text-[8.5px]" style={{ color: isXmas ? "#B8C4BB" : "#94A3B8" }}>
          <span style={{ color: isXmas ? "#F5C842" : "#60A5FA", fontWeight: 600 }}>Trang chủ</span>
          <span>Blog</span>
          <span style={{ color: isXmas ? "#E74C3C" : "#FB7185", fontWeight: 700 }}>Ủng hộ</span>
        </div>
      </div>

      {/* Festive Fairy Light Line for Christmas */}
      {isXmas && (
        <div className="flex items-center justify-around px-3 py-1" style={{ backgroundColor: "#07160E" }}>
          {["#F5C842", "#E74C3C", "#A8D8EA", "#FFD700", "#2D6A4F", "#F5C842", "#C0392B", "#A8D8EA"].map((c, idx) => (
            <span
              key={idx}
              className="w-1 h-1 rounded-full block"
              style={{ backgroundColor: c, boxShadow: `0 0 6px ${c}` }}
            />
          ))}
        </div>
      )}

      {/* Mini Hero & Cards */}
      <div className="p-3 space-y-2.5">
        <div className="text-center space-y-1">
          {isXmas && (
            <div className="text-[8px] font-medium" style={{ color: "#F5C842" }}>
              ✦ Merry &amp; Bright · Deep Forest Night ✦
            </div>
          )}
          <div
            className="text-xs font-bold"
            style={{
              fontFamily: isXmas ? "'Playfair Display', Georgia, serif" : undefined,
              color: isXmas ? "#F0EDE8" : "#F8FAFC",
            }}
          >
            {isXmas ? "🎄" : "📚"} Tài liệu{" "}
            <span style={{ color: isXmas ? "#F5C842" : "#60A5FA" }}>SenseiTLU</span>
          </div>
          <div
            className="mx-auto max-w-[200px] h-5 rounded-lg border px-2 flex items-center text-[8px]"
            style={{
              backgroundColor: isXmas ? "#07160E" : "#0F172A",
              borderColor: isXmas ? "#2D6A4F" : "#334155",
              color: isXmas ? "#B8C4BB" : "#64748B",
            }}
          >
            Tìm môn học...
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {["Tiếng Anh đầu ra", "Cơ sở dữ liệu"].map((title) => (
            <div
              key={title}
              className="p-2 rounded-xl border space-y-1.5"
              style={{
                backgroundColor: isXmas ? "#1B4332" : "#0F172A",
                borderColor: isXmas ? "#2D6A4F" : "#1E293B",
              }}
            >
              <div className="text-[9px] font-bold truncate" style={{ color: isXmas ? "#F0EDE8" : "#F1F5F9" }}>
                {title}
              </div>
              <div
                className="w-full py-1 rounded-lg text-center text-[8.5px] font-bold"
                style={{
                  backgroundColor: isXmas ? "#F5C842" : "#22D3EE",
                  color: isXmas ? "#07160E" : "#0F172A",
                  boxShadow: isXmas ? "0 0 12px rgba(245,200,66,0.35)" : undefined,
                }}
              >
                Xem ngay →
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

/* =========================================================================
   REUSABLE MULTI-BANNER LIST & ROTATION EDITOR
   ========================================================================= */

interface BannerSlotEditorProps {
  title: string;
  accentDotClass?: string;
  icon?: React.ReactNode;
  items: BannerSlideItem[];
  onChangeItems: (next: BannerSlideItem[]) => void;
  imagePlaceholder: string;
  imageHint: string;
  kind: 'rotatable' | 'popup';
  rotateMode?: BannerRotateMode;
  onChangeRotateMode?: (mode: BannerRotateMode) => void;
  rotateSeconds?: number;
  onChangeRotateSeconds?: (secs: number) => void;
  popupSwitchMode?: PopupSwitchMode;
  onChangePopupSwitchMode?: (mode: PopupSwitchMode) => void;
  onCompressFile: (file: File, onDone: (base64: string) => void) => void;
  onUploadError?: (msg: string) => void;
}

const BannerSlotEditor = ({
  title,
  accentDotClass = 'bg-blue-500',
  icon,
  items,
  onChangeItems,
  imagePlaceholder,
  imageHint,
  kind,
  rotateMode = 'auto',
  onChangeRotateMode,
  rotateSeconds = 5,
  onChangeRotateSeconds,
  popupSwitchMode = 'weighted',
  onChangePopupSwitchMode,
  onCompressFile,
  onUploadError,
}: BannerSlotEditorProps) => {
  const showWeightInputs =
    (kind === 'popup' && popupSwitchMode === 'weighted') ||
    (kind === 'rotatable' && rotateMode === 'weighted');

  const totalWeight = useMemo(
    () => items.reduce((sum, item) => sum + (Number(item.weight) || 0), 0),
    [items]
  );

  const handleAddEmpty = () => {
    const defaultWeight =
      items.length === 0 ? 100 : Math.max(10, Math.round(100 / (items.length + 1)));
    onChangeItems([
      ...items,
      {
        id: createBannerSlideId(),
        imageUrl: '',
        linkUrl: '',
        weight: defaultWeight,
        title: '',
      },
    ]);
  };

  const handleAddFromFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const fileList: File[] = Array.from(files);
    e.target.value = '';

    const compressedUrls = await Promise.all(
      fileList.map(
        (file) =>
          new Promise<string | null>((resolve) => {
            onCompressFile(file, (dataUrl) => resolve(dataUrl));
          })
      )
    );

    const newSlides: BannerSlideItem[] = compressedUrls
      .filter((url): url is string => Boolean(url))
      .map((dataUrl, i) => ({
        id: `${createBannerSlideId()}_${i}`,
        imageUrl: dataUrl,
        linkUrl: '',
        weight:
          items.length === 0 && compressedUrls.length === 1
            ? 100
            : Math.max(10, Math.round(100 / (items.length + compressedUrls.length))),
        title: '',
      }));

    if (newSlides.length > 0) {
      onChangeItems([...items, ...newSlides]);
    }
  };

  const handleUpdateItem = (id: string, patch: Partial<BannerSlideItem>) => {
    onChangeItems(items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const handleRemoveItem = (id: string) => {
    onChangeItems(items.filter((item) => item.id !== id));
  };

  const handleMoveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChangeItems(next);
  };

  const handleEqualizeWeights = () => {
    if (items.length === 0) return;
    const base = Math.floor(100 / items.length);
    const remainder = 100 - base * items.length;
    onChangeItems(
      items.map((item, idx) => ({
        ...item,
        weight: base + (idx < remainder ? 1 : 0),
      }))
    );
  };

  return (
    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {icon || <span className={`w-2.5 h-2.5 rounded-full ${accentDotClass}`} />}
          <span className="text-sm font-bold text-slate-800 dark:text-slate-100">{title}</span>
          <span className="px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-700/80 text-[11px] font-bold text-slate-700 dark:text-slate-200">
            {items.length} ảnh
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleAddEmpty}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Thêm ảnh &amp; link</span>
          </button>
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => onChangeItems([])}
              className="text-xs text-red-500 hover:underline px-1 cursor-pointer"
            >
              Xóa tất cả
            </button>
          )}
        </div>
      </div>

      {/* Mode Selector Box */}
      <div className="p-3 rounded-xl bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700/80 space-y-2.5">
        {kind === 'rotatable' ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <RefreshCw className="w-3.5 h-3.5 text-blue-500" />
                Chế độ hiển thị khi có nhiều ảnh:
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onChangeRotateMode?.('auto')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                    rotateMode === 'auto'
                      ? 'bg-blue-600 border-blue-600 text-white shadow-xs'
                      : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>Tự động chuyển theo giây</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeRotateMode?.('weighted')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                    rotateMode === 'weighted'
                      ? 'bg-blue-600 border-blue-600 text-white shadow-xs'
                      : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Percent className="w-3.5 h-3.5" />
                  <span>Ngẫu nhiên theo % khi vào trang</span>
                </button>
              </div>
            </div>

            {rotateMode === 'auto' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Tự động nhảy sang ảnh &amp; link tiếp theo sau mỗi:
                </span>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <div className="flex items-center gap-1 bg-slate-50 dark:bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-600">
                    <input
                      type="number"
                      min={2}
                      max={300}
                      value={rotateSeconds || ''}
                      onChange={(e) => {
                        const v = e.target.value === '' ? 0 : parseInt(e.target.value, 10);
                        onChangeRotateSeconds?.(Number.isNaN(v) ? 5 : v);
                      }}
                      onBlur={() => {
                        if (!rotateSeconds || rotateSeconds < 2) {
                          onChangeRotateSeconds?.(5);
                        }
                      }}
                      className="w-12 bg-transparent text-xs font-bold text-center outline-none text-slate-800 dark:text-slate-100"
                    />
                    <span className="text-[11px] font-semibold text-slate-500">giây</span>
                  </div>
                  {[3, 5, 8, 15].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => onChangeRotateSeconds?.(sec)}
                      className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-all cursor-pointer ${
                        (rotateSeconds || 5) === sec
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Tổng tỉ lệ hiện tại:{' '}
                  <strong className={totalWeight === 100 ? 'text-emerald-500' : 'text-amber-500'}>
                    {totalWeight}%
                  </strong>{' '}
                  (Tự chia tỉ lệ tương đối nếu tổng khác 100%)
                </span>
                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={handleEqualizeWeights}
                    className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    Chia đều %
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Shuffle className="w-3.5 h-3.5 text-purple-500" />
                Cách đổi quảng cáo mỗi lần bật Pop-up:
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onChangePopupSwitchMode?.('weighted')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                    popupSwitchMode === 'weighted'
                      ? 'bg-purple-600 border-purple-600 text-white shadow-xs'
                      : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Percent className="w-3.5 h-3.5" />
                  <span>Chọn theo % mỗi lần mở</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangePopupSwitchMode?.('sequential')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                    popupSwitchMode === 'sequential'
                      ? 'bg-purple-600 border-purple-600 text-white shadow-xs'
                      : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <ListOrdered className="w-3.5 h-3.5" />
                  <span>Đổi lần lượt từng ảnh</span>
                </button>
              </div>
            </div>

            {popupSwitchMode === 'weighted' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Mỗi lần pop-up bật lên sẽ random theo % từng ảnh. Tổng hiện tại:{' '}
                  <strong className={totalWeight === 100 ? 'text-emerald-500' : 'text-amber-500'}>
                    {totalWeight}%
                  </strong>
                </span>
                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={handleEqualizeWeights}
                    className="text-[11px] font-semibold text-purple-600 dark:text-purple-400 hover:underline cursor-pointer"
                  >
                    Chia đều %
                  </button>
                )}
              </div>
            ) : (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                Mỗi lần pop-up kích hoạt sẽ chuyển sang ảnh kế tiếp theo thứ tự (#1 → #2 → #3...).
              </div>
            )}
          </>
        )}
      </div>

      {/* Item Cards or Empty State */}
      {items.length === 0 ? (
        <div className="p-5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white/60 dark:bg-slate-900/40 text-center space-y-3">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Chưa có ảnh nào ở vị trí này. Bấm dấu <strong>+</strong> để thêm link ảnh hoặc tải ảnh từ thiết bị.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={handleAddEmpty}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Thêm ảnh &amp; link
            </button>
            {CLIENT_ID && (
              <DriveDirectUploadButton
                multiple={true}
                label="Chọn ảnh máy → Drive (0 KB)"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 text-xs font-semibold cursor-pointer transition-colors"
                onError={onUploadError}
                onUploaded={(urls) => {
                  const newSlides: BannerSlideItem[] = urls.map((url, i) => ({
                    id: `${createBannerSlideId()}_drv_${i}`,
                    imageUrl: url,
                    linkUrl: '',
                    weight:
                      urls.length === 1
                        ? 100
                        : Math.max(10, Math.round(100 / urls.length)),
                    title: '',
                  }));
                  if (newSlides.length > 0) {
                    onChangeItems(newSlides);
                  }
                }}
              />
            )}
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold cursor-pointer">
              <UploadCloud className="w-3.5 h-3.5" /> Tải nhanh (nén nhỏ)
              <input
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={handleAddFromFile}
              />
            </label>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item, idx) => {
            const sharePercent =
              totalWeight > 0
                ? Math.round(((Number(item.weight) || 0) / totalWeight) * 100)
                : Math.round(100 / items.length);

            return (
              <div
                key={item.id}
                className="p-3.5 rounded-xl bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/80 space-y-3"
              >
                {/* Item Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-300 text-xs font-bold">
                      Ảnh #{idx + 1}
                    </span>
                    {showWeightInputs && (
                      <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800 px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700">
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                          Tỉ lệ:
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={item.weight ?? ''}
                          placeholder="50"
                          onChange={(e) => {
                            const val =
                              e.target.value === ''
                                ? 0
                                : Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 0));
                            handleUpdateItem(item.id, { weight: val });
                          }}
                          className="w-11 bg-transparent text-xs font-bold text-center outline-none text-slate-800 dark:text-slate-100"
                        />
                        <span className="text-[11px] font-bold text-slate-500">%</span>
                        {totalWeight !== 100 && items.length > 1 && (
                          <span className="text-[10px] text-slate-400">
                            (≈ {sharePercent}%)
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    {items.length > 1 && (
                      <>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveItem(idx, -1)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                          title="Đưa lên"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === items.length - 1}
                          onClick={() => handleMoveItem(idx, 1)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                          title="Đưa xuống"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => handleRemoveItem(item.id)}
                      className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 cursor-pointer"
                      title="Xóa mục này"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Main Inputs + Thumbnail */}
                <div className="flex flex-col sm:flex-row gap-3">
                  {/* Small Thumbnail */}
                  <div className="w-full sm:w-20 h-20 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-950/70 flex items-center justify-center overflow-hidden shrink-0">
                    {item.imageUrl.trim() ? (
                      <img
                        src={item.imageUrl}
                        alt={`Ảnh ${idx + 1}`}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <span className="text-[10px] text-slate-500 text-center px-1">Chưa có ảnh</span>
                    )}
                  </div>

                  <div className="flex-1 space-y-2.5 min-w-0">
                    {kind === 'popup' && (
                      <div>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 block mb-1">
                          Tiêu đề riêng cho ảnh này (để trống nếu dùng tiêu đề chung hoặc chỉ hiện ảnh):
                        </span>
                        <input
                          type="text"
                          placeholder="Tiêu đề popup riêng (không bắt buộc)"
                          value={item.title || ''}
                          onChange={(e) => handleUpdateItem(item.id, { title: e.target.value })}
                          className="w-full px-3 py-1.5 border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-950 text-sm outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>
                    )}

                    <div>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 block mb-1">
                        {imageHint}
                      </span>
                      <input
                        type="text"
                        placeholder={imagePlaceholder}
                        value={item.imageUrl}
                        onChange={(e) =>
                          handleUpdateItem(item.id, {
                            imageUrl: normalizeExternalImageUrl(e.target.value),
                          })
                        }
                        className="w-full px-3 py-1.5 border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-950 text-sm outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>

                    <div>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 mb-1 flex items-center gap-1">
                        <LinkIcon className="w-3 h-3 text-blue-500" />
                        Link đích liên kết khi bấm vào ảnh #{idx + 1} (không bắt buộc):
                      </span>
                      <input
                        type="url"
                        placeholder="https://sponsor-website.com (không bắt buộc)"
                        value={item.linkUrl || ''}
                        onChange={(e) => handleUpdateItem(item.id, { linkUrl: e.target.value })}
                        className="w-full px-3 py-1.5 border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-950 text-sm outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {CLIENT_ID && (
                        <DriveDirectUploadButton
                          label="Tải từ máy → Drive (0 KB)"
                          onError={onUploadError}
                          onUploaded={(urls) => {
                            if (urls[0]) handleUpdateItem(item.id, { imageUrl: urls[0] });
                          }}
                        />
                      )}
                      {CLIENT_ID && (
                        <DrivePicker
                          onPick={(url) => handleUpdateItem(item.id, { imageUrl: url })}
                        />
                      )}
                      <label className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors text-xs font-semibold">
                        <UploadCloud className="w-3.5 h-3.5" /> Nén nhẹ lưu nhanh
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) {
                              onCompressFile(f, (dataUrl) => {
                                if (dataUrl) {
                                  handleUpdateItem(item.id, { imageUrl: dataUrl });
                                }
                              });
                            }
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Bottom quick '+' action bar */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleAddEmpty}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-dashed border-blue-500/60 bg-blue-50/50 dark:bg-blue-950/20 text-blue-600 dark:text-blue-400 hover:bg-blue-100/70 dark:hover:bg-blue-900/30 text-xs font-bold transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Thêm ảnh &amp; link khác</span>
            </button>
            {CLIENT_ID && (
              <DriveDirectUploadButton
                multiple={true}
                label="Chọn nhiều ảnh máy → Drive (0 KB)"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-dashed border-emerald-500/60 bg-emerald-50/60 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/70 dark:hover:bg-emerald-900/30 text-xs font-bold transition-colors cursor-pointer"
                onError={onUploadError}
                onUploaded={(urls) => {
                  const totalAfter = items.length + urls.length;
                  const newSlides: BannerSlideItem[] = urls.map((url, i) => ({
                    id: `${createBannerSlideId()}_drv_${i}`,
                    imageUrl: url,
                    linkUrl: '',
                    weight:
                      items.length === 0 && urls.length === 1
                        ? 100
                        : Math.max(10, Math.round(100 / totalAfter)),
                    title: '',
                  }));
                  if (newSlides.length > 0) {
                    onChangeItems([...items, ...newSlides]);
                  }
                }}
              />
            )}
            <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold transition-colors cursor-pointer">
              <UploadCloud className="w-3.5 h-3.5" />
              <span>Tải nhanh từ máy (nén nhỏ)</span>
              <input
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={handleAddFromFile}
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
};

/* =========================================================================
   MAIN COMPONENT
   ========================================================================= */

export default function HeroImageManagerModal(props: Props) {
  if (!CLIENT_ID) {
    return <HeroImageManagerModalContent {...props} />;
  }
  
  return (
    <GoogleOAuthProvider clientId={CLIENT_ID}>
      <HeroImageManagerModalContent {...props} />
    </GoogleOAuthProvider>
  );
}

function HeroImageManagerModalContent({
  isOpen,
  onClose,
  inline,
}: Props) {
  const [activeTab, setActiveTab] = useState<'appearance' | 'sides' | 'hero' | 'mobile' | 'popup'>('appearance');
  
  // Banner & appearance config state
  const [form, setForm] = useState<BannerConfig>(DEFAULT_BANNER_CONFIG);
  const [saving, setSaving] = useState(false);
  const [recompressing, setRecompressing] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [mascotFileMissing, setMascotFileMissing] = useState(false);
  const [viewerReady, setViewerReady] = useState(false);

  const selectedMascotSrc = normalizeMascotSrc(form.mainMascot);

  useEffect(() => {
    if ((!isOpen && !inline) || activeTab !== 'appearance') return;
    let cancelled = false;
    ensureModelViewerLoaded()
      .then(() => {
        if (!cancelled) setViewerReady(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, inline, activeTab]);

  useEffect(() => {
    if (!isOpen && !inline) return;
    let cancelled = false;
    setMascotFileMissing(false);
    if (selectedMascotSrc.startsWith('/')) {
      fetch(withMascotVersion(selectedMascotSrc), { method: 'HEAD' })
        .then((res) => {
          if (cancelled) return;
          const ct = res.headers.get('content-type') || '';
          if (!res.ok || ct.includes('text/html')) {
            setMascotFileMissing(true);
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [isOpen, inline, selectedMascotSrc]);

  const cleanItemsForSave = (items?: BannerSlideItem[]): BannerSlideItem[] => {
    if (!Array.isArray(items)) return [];
    return items
      .filter((item) => item && typeof item.imageUrl === 'string' && item.imageUrl.trim().length > 0)
      .map((item, idx) => ({
        id: item.id || `slide_${idx}`,
        imageUrl: normalizeExternalImageUrl(item.imageUrl),
        linkUrl: (item.linkUrl || '').trim(),
        weight:
          typeof item.weight === 'number' && !Number.isNaN(item.weight)
            ? Math.max(0, Math.min(100, item.weight))
            : 100,
        ...(item.title?.trim() ? { title: item.title.trim() } : {}),
      }));
  };

  // Never duplicate large base64 data URLs inside legacy flat fields (saves 50-66% Firestore doc size!)
  const scalarFallbackUrl = (items: BannerSlideItem[]): string => {
    const first = items[0]?.imageUrl || '';
    return first.startsWith('data:') ? '' : first;
  };

  const buildSavePayload = (source: BannerConfig): BannerConfig => {
    const heroLeftItems = cleanItemsForSave(source.heroLeftItems);
    const heroRightItems = cleanItemsForSave(source.heroRightItems);
    const sideLeftItems = cleanItemsForSave(source.sideLeftItems);
    const sideRightItems = cleanItemsForSave(source.sideRightItems);
    const mobileBannerItems = cleanItemsForSave(source.mobileBannerItems);
    const popupItems = cleanItemsForSave(source.popupItems);

    const heroLeftUrl = scalarFallbackUrl(heroLeftItems);
    const heroLeftLinkUrl = heroLeftUrl ? (heroLeftItems[0]?.linkUrl || '') : '';
    const heroRightUrl = scalarFallbackUrl(heroRightItems);
    const heroRightLinkUrl = heroRightUrl ? (heroRightItems[0]?.linkUrl || '') : '';
    const sideLeftUrl = scalarFallbackUrl(sideLeftItems);
    const sideLeftLinkUrl = sideLeftUrl ? (sideLeftItems[0]?.linkUrl || '') : '';
    const sideRightUrl = scalarFallbackUrl(sideRightItems);
    const sideRightLinkUrl = sideRightUrl ? (sideRightItems[0]?.linkUrl || '') : '';
    const mobileBannerUrl = scalarFallbackUrl(mobileBannerItems);
    const mobileBannerLinkUrl = mobileBannerUrl ? (mobileBannerItems[0]?.linkUrl || '') : '';
    const popupImageUrl = scalarFallbackUrl(popupItems);
    const popupLinkUrl = popupImageUrl ? (popupItems[0]?.linkUrl || '') : '';

    const safeSec = (val?: number) => {
      const n = Number(val);
      return Number.isFinite(n) && n >= 2 ? Math.min(300, Math.round(n)) : 5;
    };

    const cleanResult: BannerConfig = {
      ...source,
      webTheme: source.webTheme === 'christmas' ? 'christmas' : 'default',
      mainMascot: normalizeMascotSrc(source.mainMascot),

      heroLeftItems,
      heroLeftRotateMode: source.heroLeftRotateMode === 'weighted' ? 'weighted' : 'auto',
      heroLeftRotateSeconds: safeSec(source.heroLeftRotateSeconds),
      heroLeftUrl,
      heroLeftLinkUrl,
      leftUrl: heroLeftUrl,
      leftLinkUrl: heroLeftLinkUrl,

      heroRightItems,
      heroRightRotateMode: source.heroRightRotateMode === 'weighted' ? 'weighted' : 'auto',
      heroRightRotateSeconds: safeSec(source.heroRightRotateSeconds),
      heroRightUrl,
      heroRightLinkUrl,
      rightUrl: heroRightUrl,
      rightLinkUrl: heroRightLinkUrl,

      sideLeftItems,
      sideLeftRotateMode: source.sideLeftRotateMode === 'weighted' ? 'weighted' : 'auto',
      sideLeftRotateSeconds: safeSec(source.sideLeftRotateSeconds),
      sideLeftUrl,
      sideLeftLinkUrl,

      sideRightItems,
      sideRightRotateMode: source.sideRightRotateMode === 'weighted' ? 'weighted' : 'auto',
      sideRightRotateSeconds: safeSec(source.sideRightRotateSeconds),
      sideRightUrl,
      sideRightLinkUrl,

      mobileBannerItems,
      mobileBannerRotateMode: source.mobileBannerRotateMode === 'weighted' ? 'weighted' : 'auto',
      mobileBannerRotateSeconds: safeSec(source.mobileBannerRotateSeconds),
      mobileBannerUrl,
      mobileBannerLinkUrl,

      popupItems,
      popupSwitchMode: source.popupSwitchMode === 'sequential' ? 'sequential' : 'weighted',
      popupImageUrl,
      popupLinkUrl,
    };
    delete cleanResult.updatedAt;
    delete cleanResult.bannerShards;
    return cleanResult;
  };

  useEffect(() => {
    if (isOpen || inline) {
      const fetchImages = async () => {
        try {
          const docRef = doc(db, "settings", "heroImages");
          const docSnap = await getDoc(docRef);
          if (docSnap.exists()) {
            const rawDoc = docSnap.data() as Partial<BannerConfig>;
            const data = await hydrateBannerShards(db, rawDoc);
            const rawHeroLeftUrl = data.heroLeftUrl || data.leftUrl || '';
            const rawHeroLeftLinkUrl = data.heroLeftLinkUrl || data.leftLinkUrl || '';
            const rawHeroRightUrl = data.heroRightUrl || data.rightUrl || '';
            const rawHeroRightLinkUrl = data.heroRightLinkUrl || data.rightLinkUrl || '';
            const rawSideLeftUrl = data.sideLeftUrl || '';
            const rawSideLeftLinkUrl = data.sideLeftLinkUrl || '';
            const rawSideRightUrl = data.sideRightUrl || '';
            const rawSideRightLinkUrl = data.sideRightLinkUrl || '';
            const rawMobileBannerUrl = data.mobileBannerUrl || '';
            const rawMobileBannerLinkUrl = data.mobileBannerLinkUrl || '';
            const rawPopupImageUrl = data.popupImageUrl || '';
            const rawPopupLinkUrl = data.popupLinkUrl || '';
            const popupTitle = data.popupTitle || '';

            const heroLeftItems = normalizeEditableBannerItems(
              data.heroLeftItems,
              rawHeroLeftUrl,
              rawHeroLeftLinkUrl
            );
            const heroRightItems = normalizeEditableBannerItems(
              data.heroRightItems,
              rawHeroRightUrl,
              rawHeroRightLinkUrl
            );
            const sideLeftItems = normalizeEditableBannerItems(
              data.sideLeftItems,
              rawSideLeftUrl,
              rawSideLeftLinkUrl
            );
            const sideRightItems = normalizeEditableBannerItems(
              data.sideRightItems,
              rawSideRightUrl,
              rawSideRightLinkUrl
            );
            const mobileBannerItems = normalizeEditableBannerItems(
              data.mobileBannerItems,
              rawMobileBannerUrl,
              rawMobileBannerLinkUrl
            );
            const popupItems = normalizeEditableBannerItems(
              data.popupItems,
              rawPopupImageUrl,
              rawPopupLinkUrl,
              popupTitle
            );

            setForm({
              ...DEFAULT_BANNER_CONFIG,
              ...data,
              webTheme: data.webTheme === 'christmas' ? 'christmas' : 'default',
              mainMascot: normalizeMascotSrc(data.mainMascot),

              heroLeftItems,
              heroLeftRotateMode: data.heroLeftRotateMode === 'weighted' ? 'weighted' : 'auto',
              heroLeftRotateSeconds: Number(data.heroLeftRotateSeconds) >= 2 ? Number(data.heroLeftRotateSeconds) : 5,
              heroLeftUrl: scalarFallbackUrl(heroLeftItems),
              heroLeftLinkUrl: rawHeroLeftUrl.startsWith('data:') ? '' : rawHeroLeftLinkUrl,
              leftUrl: scalarFallbackUrl(heroLeftItems),
              leftLinkUrl: rawHeroLeftUrl.startsWith('data:') ? '' : rawHeroLeftLinkUrl,

              heroRightItems,
              heroRightRotateMode: data.heroRightRotateMode === 'weighted' ? 'weighted' : 'auto',
              heroRightRotateSeconds: Number(data.heroRightRotateSeconds) >= 2 ? Number(data.heroRightRotateSeconds) : 5,
              heroRightUrl: scalarFallbackUrl(heroRightItems),
              heroRightLinkUrl: rawHeroRightUrl.startsWith('data:') ? '' : rawHeroRightLinkUrl,
              rightUrl: scalarFallbackUrl(heroRightItems),
              rightLinkUrl: rawHeroRightUrl.startsWith('data:') ? '' : rawHeroRightLinkUrl,

              sideLeftItems,
              sideLeftRotateMode: data.sideLeftRotateMode === 'weighted' ? 'weighted' : 'auto',
              sideLeftRotateSeconds: Number(data.sideLeftRotateSeconds) >= 2 ? Number(data.sideLeftRotateSeconds) : 5,
              sideLeftUrl: scalarFallbackUrl(sideLeftItems),
              sideLeftLinkUrl: rawSideLeftUrl.startsWith('data:') ? '' : rawSideLeftLinkUrl,

              sideRightItems,
              sideRightRotateMode: data.sideRightRotateMode === 'weighted' ? 'weighted' : 'auto',
              sideRightRotateSeconds: Number(data.sideRightRotateSeconds) >= 2 ? Number(data.sideRightRotateSeconds) : 5,
              sideRightUrl: scalarFallbackUrl(sideRightItems),
              sideRightLinkUrl: rawSideRightUrl.startsWith('data:') ? '' : rawSideRightLinkUrl,

              mobileBannerItems,
              mobileBannerRotateMode: data.mobileBannerRotateMode === 'weighted' ? 'weighted' : 'auto',
              mobileBannerRotateSeconds: Number(data.mobileBannerRotateSeconds) >= 2 ? Number(data.mobileBannerRotateSeconds) : 5,
              mobileBannerUrl: scalarFallbackUrl(mobileBannerItems),
              mobileBannerLinkUrl: rawMobileBannerUrl.startsWith('data:') ? '' : rawMobileBannerLinkUrl,

              popupEnabled: Boolean(data.popupEnabled),
              popupImageUrl: scalarFallbackUrl(popupItems),
              popupLinkUrl: rawPopupImageUrl.startsWith('data:') ? '' : rawPopupLinkUrl,
              popupTitle,
              popupItems,
              popupSwitchMode: data.popupSwitchMode === 'sequential' ? 'sequential' : 'weighted',
              popupTriggerType: data.popupTriggerType || 'time',
              popupFrequency: Number(data.popupFrequency) || 15,
            });
          }
        } catch (e) {
          console.error("Error fetching hero/banner config:", e);
        }
      };
      fetchImages();
    }
  }, [isOpen, inline]);

  const shardPlan = useMemo(() => {
    const cleanBase = buildSavePayload(form);
    const totalBytes = estimateJsonBytes(cleanBase);

    const shardPayloads: Record<BannerShardKey, Partial<BannerConfig>> = {
      sides: {},
      hero: {},
      mobile: {},
      popup: {},
    };
    const shardBytes: Record<BannerShardKey, number> = {
      sides: 0,
      hero: 0,
      mobile: 0,
      popup: 0,
    };

    for (const key of BANNER_SHARD_KEYS) {
      const part: Partial<BannerConfig> = {};
      for (const field of SHARD_FIELD_MAP[key]) {
        (part as any)[field] = (cleanBase as any)[field];
      }
      shardPayloads[key] = part;
      shardBytes[key] = estimateJsonBytes(part);
    }

    const shardsToUse: BannerShardKey[] = [];
    const mainDocPayload: BannerConfig = { ...cleanBase, bannerShards: [] };

    if (totalBytes > SHARD_THRESHOLD_BYTES) {
      const sortedBySize = [...BANNER_SHARD_KEYS].sort((a, b) => shardBytes[b] - shardBytes[a]);
      for (const key of sortedBySize) {
        if (estimateJsonBytes(mainDocPayload) <= SHARD_THRESHOLD_BYTES) break;
        shardsToUse.push(key);
        for (const field of SHARD_FIELD_MAP[key]) {
          (mainDocPayload as any)[field] = (DEFAULT_BANNER_CONFIG as any)[field];
        }
        mainDocPayload.bannerShards = [...shardsToUse];
      }
    }

    const mainDocBytes = estimateJsonBytes(mainDocPayload);
    const oversizedShards = shardsToUse
      .filter((key) => shardBytes[key] > DOC_HARD_LIMIT_BYTES)
      .map((key) => ({
        key,
        label: SHARD_LABELS[key],
        kb: Math.round(shardBytes[key] / 1024),
      }));

    return {
      cleanBase,
      totalBytes,
      totalKB: Math.round(totalBytes / 1024),
      shardsToUse,
      shardPayloads,
      shardBytes,
      mainDocPayload,
      mainDocBytes,
      mainDocKB: Math.round(mainDocBytes / 1024),
      oversizedShards,
    };
  }, [form]);

  const base64SlideCount = useMemo(() => {
    const allLists = [
      ...(form.heroLeftItems || []),
      ...(form.heroRightItems || []),
      ...(form.sideLeftItems || []),
      ...(form.sideRightItems || []),
      ...(form.mobileBannerItems || []),
      ...(form.popupItems || []),
    ];
    return allLists.filter((item) => item?.imageUrl?.trim().startsWith('data:')).length;
  }, [form]);

  if (!isOpen && !inline) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (shardPlan.oversizedShards.length > 0) {
      const first = shardPlan.oversizedShards[0];
      setSaveFeedback({
        type: 'error',
        message: `Mục "${first.label}" đang nặng ${first.kb} KB (vượt giới hạn 950 KB của riêng 1 khu vực). Hãy bớt ảnh tải trực tiếp trong mục này hoặc dùng link ngoài (Google Drive / ImgBB / Cloudinary).`,
      });
      return;
    }

    if (shardPlan.mainDocBytes > DOC_HARD_LIMIT_BYTES) {
      setSaveFeedback({
        type: 'error',
        message: `Cấu hình chính đang là ${shardPlan.mainDocKB} KB (vượt 950 KB). Vui lòng giảm bớt dung lượng ảnh trực tiếp.`,
      });
      return;
    }

    setSaving(true);
    setSaveFeedback(null);
    try {
      const { cleanBase, shardsToUse, shardPayloads, mainDocPayload } = shardPlan;
      const metaVersion = Date.now();

      const writeTasks: Promise<void>[] = [
        setDoc(
          doc(db, "settings", "heroImages"),
          {
            ...mainDocPayload,
            bannerShards: shardsToUse,
            bannerMetaVersion: metaVersion,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ),
        setDoc(
          doc(db, "settings", "banner_meta"),
          {
            version: metaVersion,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ),
      ];

      for (const key of shardsToUse) {
        writeTasks.push(
          setDoc(
            doc(db, "settings", BANNER_SHARD_DOC_IDS[key]),
            {
              ...shardPayloads[key],
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          )
        );
      }

      await Promise.all(writeTasks);

      // Update form cleanly with sanitized arrays
      setForm((prev) => ({
        ...prev,
        ...cleanBase,
        bannerShards: shardsToUse,
        bannerMetaVersion: metaVersion,
        updatedAt: undefined,
      }));

      // Instantly update cache and dispatch live event across all open windows/tabs
      const broadcastPayload: BannerConfig = {
        ...cleanBase,
        bannerShards: shardsToUse,
        bannerMetaVersion: metaVersion,
        updatedAt: metaVersion,
      };
      setCachedData("hero_images_settings", broadcastPayload, CacheTTL.DAY);
      setCachedData("sensei_banner_config_v2", broadcastPayload, CacheTTL.DAY);
      try {
        localStorage.setItem("sensei_banner_last_check_v2", String(metaVersion));
      } catch {}
      window.dispatchEvent(
        new CustomEvent("sensei_hero_images_updated", {
          detail: broadcastPayload,
        })
      );

      if (onClose) {
        onClose();
      } else {
        setSaveFeedback({
          type: 'success',
          message:
            shardsToUse.length > 0
              ? `Đã lưu cấu hình thành công (tự động tách ${shardsToUse.length} khu vực banner để vượt giới hạn 950 KB)!`
              : 'Đã lưu cấu hình Giao diện web, Mascot 3D & Banner đa luân chuyển thành công! Mọi thay đổi áp dụng ngay lập tức.',
        });
      }
    } catch (error: any) {
      console.error("Error saving appearance & banners:", error);
      setSaveFeedback({
        type: 'error',
        message: `Đã xảy ra lỗi khi lưu: ${error.message || "Lỗi không xác định"}`,
      });
    } finally {
      setSaving(false);
    }
  };

  const compressBannerFile = (
    file: File,
    onDone: (base64: string) => void,
    preset: BannerCompressionPreset = 'popup'
  ) => {
    if (file.type === "image/gif" && file.size > 250 * 1024) {
      setSaveFeedback({
        type: 'error',
        message: 'Ảnh GIF tải trực tiếp phải dưới 250KB để tránh đầy Reads Firestore. Với ảnh nặng hơn, hãy up lên Google Drive/ImgBB rồi dán link.',
      });
      onDone('');
      return;
    } else if (file.size > 5 * 1024 * 1024) {
      setSaveFeedback({
        type: 'error',
        message: 'Kích thước ảnh quá lớn. Vui lòng chọn ảnh dưới 5MB.',
      });
      onDone('');
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => onDone('');
    reader.onloadend = async () => {
      const rawDataUrl = (reader.result as string) || '';
      if (!rawDataUrl || file.type === "image/gif") {
        onDone(rawDataUrl);
        return;
      }
      const compressed = await compressImageSourceToTargetWebp(rawDataUrl, preset);
      onDone(compressed);
    };
    reader.readAsDataURL(file);
  };

  const handleRecompressAllBase64 = async () => {
    if (recompressing) return;
    setRecompressing(true);
    setSaveFeedback(null);
    const beforeKB = shardPlan.totalKB;

    try {
      const recompressList = async (
        items: BannerSlideItem[] | undefined,
        preset: BannerCompressionPreset
      ): Promise<BannerSlideItem[]> => {
        if (!Array.isArray(items) || items.length === 0) return [];
        return Promise.all(
          items.map(async (item) => {
            if (!item?.imageUrl?.trim().startsWith('data:')) return item;
            const optimized = await compressImageSourceToTargetWebp(item.imageUrl.trim(), preset);
            return { ...item, imageUrl: optimized };
          })
        );
      };

      const [
        heroLeftItems,
        heroRightItems,
        sideLeftItems,
        sideRightItems,
        mobileBannerItems,
        popupItems,
      ] = await Promise.all([
        recompressList(form.heroLeftItems, 'hero'),
        recompressList(form.heroRightItems, 'hero'),
        recompressList(form.sideLeftItems, 'sides'),
        recompressList(form.sideRightItems, 'sides'),
        recompressList(form.mobileBannerItems, 'mobile'),
        recompressList(form.popupItems, 'popup'),
      ]);

      const nextForm: BannerConfig = {
        ...form,
        heroLeftItems,
        heroRightItems,
        sideLeftItems,
        sideRightItems,
        mobileBannerItems,
        popupItems,
      };
      setForm(nextForm);

      const afterKB = Math.round(estimateJsonBytes(buildSavePayload(nextForm)) / 1024);
      const savedKB = Math.max(0, beforeKB - afterKB);
      setSaveFeedback({
        type: 'success',
        message:
          savedKB > 0
            ? `Đã nén siêu gọn ${base64SlideCount} ảnh từ ${beforeKB} KB xuống còn ${afterKB} KB (giảm ${savedKB} KB)! Hãy bấm "Lưu cài đặt" bên dưới để cập nhật lên Firestore.`
            : `Các ảnh hiện tại đã ở mức tối ưu (${afterKB} KB).`,
      });
    } catch (err) {
      console.error('Recompress error:', err);
      setSaveFeedback({
        type: 'error',
        message: 'Không thể nén lại ảnh, vui lòng thử lại.',
      });
    } finally {
      setRecompressing(false);
    }
  };

  const handleMigrateAllBase64ToDrive = async (token: string) => {
    setSaveFeedback(null);
    const beforeKB = shardPlan.totalKB;
    const folderId = await getOrCreateDriveBannerFolder(token);
    let migratedCount = 0;

    const migrateList = async (
      items: BannerSlideItem[] | undefined,
      prefix: string
    ): Promise<BannerSlideItem[]> => {
      if (!Array.isArray(items) || items.length === 0) return [];
      const result: BannerSlideItem[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const url = item?.imageUrl?.trim() || '';
        if (!url.startsWith('data:')) {
          result.push(item);
          continue;
        }
        const blob = await compressImageForDrive(url);
        const ext = blob.type === 'image/gif' ? 'gif' : 'webp';
        const driveUrl = await uploadBlobToGoogleDrive(
          blob,
          `senseitlu_${prefix}_${i + 1}_${Date.now()}.${ext}`,
          token,
          folderId
        );
        migratedCount++;
        result.push({ ...item, imageUrl: driveUrl });
      }
      return result;
    };

    const heroLeftItems = await migrateList(form.heroLeftItems, 'hero_left');
    const heroRightItems = await migrateList(form.heroRightItems, 'hero_right');
    const sideLeftItems = await migrateList(form.sideLeftItems, 'side_left');
    const sideRightItems = await migrateList(form.sideRightItems, 'side_right');
    const mobileBannerItems = await migrateList(form.mobileBannerItems, 'mobile');
    const popupItems = await migrateList(form.popupItems, 'popup');

    const nextForm: BannerConfig = {
      ...form,
      heroLeftItems,
      heroRightItems,
      sideLeftItems,
      sideRightItems,
      mobileBannerItems,
      popupItems,
    };
    setForm(nextForm);

    const afterKB = Math.round(estimateJsonBytes(buildSavePayload(nextForm)) / 1024);
    setSaveFeedback({
      type: 'success',
      message: `Đã đẩy ${migratedCount} ảnh lên Google Drive thành công! Dung lượng Firestore giảm từ ${beforeKB} KB xuống còn ${afterKB} KB (~1 Read Unit/khách). Hãy bấm "Lưu cài đặt" ngay bên dưới!`,
    });
  };

  const selectedMascotObj =
    MASCOT_OPTIONS.find((m) => m.src === normalizeMascotSrc(form.mainMascot)) ||
    MASCOT_OPTIONS[0];

  const content = (
    <div className={`bg-white dark:bg-slate-900 ${inline ? "" : "rounded-2xl max-w-4xl w-full p-6 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-y-auto max-h-[92vh]"}`}>
      <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-slate-800">
        <div>
          <h3 className="text-xl font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-amber-500" />
            Quản Lý Giao Diện, Mascot &amp; Banner
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Chuyển đổi chủ đề giao diện toàn web, chọn linh vật 3D chính và thiết lập banner quảng cáo kèm Live Preview.
          </p>
        </div>
        {!inline && onClose && (
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* 5 Tabs: Giao diện web đứng đầu tiên, tiếp theo là 4 tab Banner */}
      <div className="flex border-b border-slate-200 dark:border-slate-800 mt-4 mb-6 gap-1 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab('appearance')}
          className={`flex items-center gap-2 px-3.5 py-2.5 text-xs sm:text-sm font-semibold rounded-t-xl transition-colors border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
            activeTab === 'appearance'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 bg-blue-50/50 dark:bg-blue-900/10'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <Palette className="w-4 h-4" />
          <span>Giao diện web</span>
          {form.webTheme === 'christmas' && (
            <span className="text-[11px] leading-none" aria-hidden="true">🎄</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('sides')}
          className={`flex items-center gap-2 px-3.5 py-2.5 text-xs sm:text-sm font-semibold rounded-t-xl transition-colors border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
            activeTab === 'sides'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 bg-blue-50/50 dark:bg-blue-900/10'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <Columns className="w-4 h-4" />
          <span>Banner Dọc 2 Bên Lề</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('hero')}
          className={`flex items-center gap-2 px-3.5 py-2.5 text-xs sm:text-sm font-semibold rounded-t-xl transition-colors border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
            activeTab === 'hero'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 bg-blue-50/50 dark:bg-blue-900/10'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <Monitor className="w-4 h-4" />
          <span>Ảnh Trang Chủ (Hero)</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('mobile')}
          className={`flex items-center gap-2 px-3.5 py-2.5 text-xs sm:text-sm font-semibold rounded-t-xl transition-colors border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
            activeTab === 'mobile'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 bg-blue-50/50 dark:bg-blue-900/10'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <Smartphone className="w-4 h-4" />
          <span>Điện Thoại (Ngang)</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('popup')}
          className={`flex items-center gap-2 px-3.5 py-2.5 text-xs sm:text-sm font-semibold rounded-t-xl transition-colors border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
            activeTab === 'popup'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 bg-blue-50/50 dark:bg-blue-900/10'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>Quảng Cáo Pop-up</span>
          {form.popupEnabled && (
            <span className="text-[10px] font-bold text-emerald-500">ON</span>
          )}
        </button>
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        {/* ================= TAB 0: GIAO DIỆN WEB (CHỦ ĐỀ UI & MASCOT 3D) ================= */}
        {activeTab === 'appearance' && (
          <div className="space-y-6 animate-in fade-in duration-150">
            {/* SECTION A: CHỦ ĐỀ GIAO DIỆN WEBSITE */}
            <div className="p-4 sm:p-5 bg-slate-50 dark:bg-slate-800/40 rounded-2xl border border-slate-200 dark:border-slate-700/80 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                    <Palette className="w-4 h-4 text-blue-500" />
                    Chủ đề Giao diện Website (Đồng bộ toàn web &amp; Admin)
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Admin quyết định giao diện chung cho toàn bộ người dùng. Không làm tăng lượt đọc Firestore.
                  </p>
                </div>
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-300 shrink-0">
                  Đang chọn:{" "}
                  <strong className="text-blue-600 dark:text-blue-400">
                    {form.webTheme === 'christmas' ? 'Giáng Sinh (Deep Forest Night)' : 'Mặc định (Default)'}
                  </strong>
                </span>
              </div>

              {/* 2 Theme Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Option 1: Default Theme */}
                <button
                  type="button"
                  onClick={() => setForm((prev) => ({ ...prev, webTheme: 'default' }))}
                  className={`text-left p-4 rounded-2xl border-2 transition-all space-y-3 cursor-pointer ${
                    (form.webTheme || 'default') === 'default'
                      ? 'border-blue-600 bg-blue-50/40 dark:bg-blue-900/15 shadow-md'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 hover:border-slate-400 dark:hover:border-slate-500'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                        <span>Mặc định (Default)</span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Giao diện SenseiTLU nguyên bản hiện đại với sắc xanh dương &amp; cyan.
                      </p>
                    </div>
                    <div
                      className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                        (form.webTheme || 'default') === 'default'
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'border-slate-400 dark:border-slate-600'
                      }`}
                    >
                      {(form.webTheme || 'default') === 'default' && <Check className="w-3.5 h-3.5" />}
                    </div>
                  </div>

                  {/* Color Swatches */}
                  <div className="xmas-preview-preserve flex items-center gap-1.5">
                    {['#020617', '#0F172A', '#1E293B', '#2563EB', '#22D3EE', '#F8FAFC'].map((hex) => (
                      <span
                        key={hex}
                        className="w-5 h-5 rounded-md border border-white/20 shadow-xs"
                        style={{ backgroundColor: hex }}
                        title={hex}
                      />
                    ))}
                  </div>

                  <WebThemeLivePreview theme="default" />
                </button>

                {/* Option 2: Christmas Deep Forest Night Theme */}
                <button
                  type="button"
                  onClick={() => setForm((prev) => ({ ...prev, webTheme: 'christmas' }))}
                  className={`text-left p-4 rounded-2xl border-2 transition-all space-y-3 cursor-pointer ${
                    form.webTheme === 'christmas'
                      ? 'border-amber-400 bg-amber-500/10 shadow-md'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 hover:border-slate-400 dark:hover:border-slate-500'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                        <Snowflake className="w-4 h-4 text-sky-400 shrink-0" />
                        <span>Giáng Sinh — Deep Forest Night</span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Bảng màu rừng thông đêm đông, nút vàng kim, font Playfair Display, tuyết rơi &amp; đèn lễ hội.
                      </p>
                    </div>
                    <div
                      className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                        form.webTheme === 'christmas'
                          ? 'bg-amber-400 border-amber-400 text-slate-950'
                          : 'border-slate-400 dark:border-slate-600'
                      }`}
                    >
                      {form.webTheme === 'christmas' && <Check className="w-3.5 h-3.5" />}
                    </div>
                  </div>

                  {/* Color Swatches from Christmas UI Kit */}
                  <div className="xmas-preview-preserve flex items-center gap-1.5">
                    {['#07160E', '#0D2B1F', '#1B4332', '#2D6A4F', '#F5C842', '#C0392B', '#A8D8EA', '#F0EDE8'].map((hex) => (
                      <span
                        key={hex}
                        className="w-5 h-5 rounded-md border border-white/20 shadow-xs"
                        style={{ backgroundColor: hex }}
                        title={hex}
                      />
                    ))}
                  </div>

                  <WebThemeLivePreview theme="christmas" />
                </button>
              </div>
            </div>

            {/* SECTION B: CHỌN MASCOT 3D CHÍNH */}
            <div className="p-4 sm:p-5 bg-slate-50 dark:bg-slate-800/40 rounded-2xl border border-slate-200 dark:border-slate-700/80 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-amber-500" />
                    Chọn Mascot 3D Chính ({MASCOT_OPTIONS.length} mẫu có sẵn)
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Áp dụng cho linh vật nổi ở góc màn hình Trang chủ (Desktop &amp; Mobile). Mặc định là CapyTLU Mặc Định (đã tối ưu dung lượng dưới 1MB).
                  </p>
                </div>
                {normalizeMascotSrc(form.mainMascot) !== DEFAULT_MAIN_MASCOT && (
                  <button
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, mainMascot: DEFAULT_MAIN_MASCOT }))}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Về Mascot Mặc định
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
                {/* Retained Mascot Selection Cards */}
                <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {MASCOT_OPTIONS.map((mascot) => {
                    const isSelected = normalizeMascotSrc(form.mainMascot) === mascot.src;
                    return (
                      <button
                        key={mascot.id}
                        type="button"
                        onClick={() => setForm((prev) => ({ ...prev, mainMascot: mascot.src }))}
                        className={`text-left p-3 rounded-xl border transition-all flex items-start justify-between gap-2.5 cursor-pointer ${
                          isSelected
                            ? 'border-blue-600 bg-blue-50/50 dark:bg-blue-900/20 shadow-sm'
                            : 'border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/70 hover:border-slate-400 dark:hover:border-slate-500'
                        }`}
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                              {mascot.name}
                            </span>
                            {mascot.tag && (
                              <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                                · {mascot.tag}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug line-clamp-2">
                            {mascot.description}
                          </p>
                          <div className="text-[10px] font-mono text-slate-400 truncate">
                            {mascot.src.replace('/', '')}
                          </div>
                        </div>
                        <div
                          className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 mt-0.5 border ${
                            isSelected
                              ? 'bg-blue-600 border-blue-600 text-white'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {isSelected && <Check className="w-3 h-3" />}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Single Interactive 3D Live Preview Stage (1 WebGL context for smooth performance) */}
                <div className="lg:col-span-5 flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700/80 bg-slate-950/90 p-4 justify-between min-h-[280px]">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
                    <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <Eye className="w-3.5 h-3.5 text-blue-400" />
                      Xem trước 3D trực tiếp
                    </span>
                    <span className="text-[10px] text-slate-400">Kéo để xoay góc nhìn</span>
                  </div>

                  <div className="relative flex-1 flex items-center justify-center min-h-[200px] my-2">
                    {viewerReady ? (
                      <model-viewer
                        key={withMascotVersion(selectedMascotObj.src)}
                        src={withMascotVersion(selectedMascotObj.src)}
                        alt={selectedMascotObj.name}
                        loading="lazy"
                        camera-controls
                        auto-rotate
                        rotation-per-second="18deg"
                        disable-zoom
                        camera-orbit="0deg 78deg 100%"
                        field-of-view="28deg"
                        environment-image="neutral"
                        tone-mapping="neutral"
                        exposure="1.2"
                        shadow-intensity="1"
                        shadow-softness="0.35"
                        interaction-prompt="none"
                        style={{
                          width: "100%",
                          height: "210px",
                          backgroundColor: "transparent",
                        }}
                      />
                    ) : (
                      <div className="w-8 h-8 border-2 border-blue-400/50 border-t-transparent rounded-full animate-spin" />
                    )}
                    {mascotFileMissing && (
                      <div className="absolute inset-x-2 bottom-1 p-2 rounded-lg bg-amber-950/90 border border-amber-500/50 text-[11px] text-amber-200 text-center">
                        File <code>{selectedMascotObj.src}</code> chưa có trên server hiện tại (ngoài web sẽ tự fallback về <code>/capytlu.glb</code>). Hãy đẩy đủ file lên <code>public/</code> và deploy lại.
                      </div>
                    )}
                  </div>

                  <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-bold text-slate-100 truncate">{selectedMascotObj.name}</div>
                      <div className="text-[11px] text-slate-400 font-mono truncate">
                        {selectedMascotObj.src}
                      </div>
                    </div>
                    <span className={`text-[10px] font-semibold shrink-0 ${mascotFileMissing ? 'text-amber-400' : 'text-emerald-400'}`}>
                      {mascotFileMissing ? 'Chưa có file trên server' : 'Sẵn sàng hiển thị'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 2: BANNER DỌC 2 BÊN LỀ (SKYSCRAPER SÁT LỀ) ================= */}
        {activeTab === 'sides' && (
          <div className="space-y-6 animate-in fade-in duration-150">
            {/* Guide & Size Recommendation Box */}
            <div className="p-4 bg-blue-50/70 dark:bg-blue-950/20 rounded-2xl border border-blue-200/60 dark:border-blue-900/40 space-y-2">
              <div className="flex items-center gap-2 text-blue-700 dark:text-blue-300 font-bold text-xs sm:text-sm">
                <Ruler className="w-4 h-4 text-blue-600" />
                <span>KÍCH THƯỚC CHUẨN KHUYẾN NGHỊ CHO BANNER DỌC (SKYSCRAPER):</span>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                • <strong>Kích thước chuẩn:</strong> <code>160 x 600 px</code> hoặc <code>300 x 600 px</code> (Tỉ lệ dọc từ <strong>1:3 đến 1:4</strong> như <code>200 x 700 px</code> hoặc <code>240 x 800 px</code>).<br />
                • <strong>Đa luân chuyển:</strong> Hỗ trợ gắn nhiều ảnh + link cho mỗi bên, tự động nhảy ảnh (kèm link mới) sau mỗi X giây hoặc chia theo %.
              </p>
            </div>

            {/* LIVE REALISTIC PREVIEW FOR SIDES */}
            <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                  <Eye className="w-4 h-4 text-blue-400" /> Mô phỏng thực tế trang Môn học (Máy tính):
                </span>
                <span className="text-[11px] text-slate-400">2 banner dọc bám sát 2 bên mép lề</span>
              </div>
              <SidesLivePreview
                leftItems={form.sideLeftItems || []}
                leftMode={form.sideLeftRotateMode || 'auto'}
                leftSeconds={form.sideLeftRotateSeconds || 5}
                rightItems={form.sideRightItems || []}
                rightMode={form.sideRightRotateMode || 'auto'}
                rightSeconds={form.sideRightRotateSeconds || 5}
              />
            </div>

            <BannerSlotEditor
              title="Banner Dọc Bên Trái (Sát lề trái)"
              accentDotClass="bg-blue-500"
              items={form.sideLeftItems || []}
              onChangeItems={(next) => setForm((prev) => ({ ...prev, sideLeftItems: next }))}
              imagePlaceholder="https://example.com/banner-doc-trai-160x600.png"
              imageHint="Link ảnh banner dọc trái (Khuyên dùng 160x600 hoặc 300x600):"
              kind="rotatable"
              rotateMode={form.sideLeftRotateMode || 'auto'}
              onChangeRotateMode={(mode) => setForm((prev) => ({ ...prev, sideLeftRotateMode: mode }))}
              rotateSeconds={form.sideLeftRotateSeconds || 5}
              onChangeRotateSeconds={(secs) => setForm((prev) => ({ ...prev, sideLeftRotateSeconds: secs }))}
              onCompressFile={(file, cb) => compressBannerFile(file, cb, 'sides')}
              onUploadError={(msg) => setSaveFeedback({ type: 'error', message: msg })}
            />

            <BannerSlotEditor
              title="Banner Dọc Bên Phải (Sát lề phải)"
              accentDotClass="bg-indigo-500"
              items={form.sideRightItems || []}
              onChangeItems={(next) => setForm((prev) => ({ ...prev, sideRightItems: next }))}
              imagePlaceholder="https://example.com/banner-doc-phai-160x600.png"
              imageHint="Link ảnh banner dọc phải (Khuyên dùng 160x600 hoặc 300x600):"
              kind="rotatable"
              rotateMode={form.sideRightRotateMode || 'auto'}
              onChangeRotateMode={(mode) => setForm((prev) => ({ ...prev, sideRightRotateMode: mode }))}
              rotateSeconds={form.sideRightRotateSeconds || 5}
              onChangeRotateSeconds={(secs) => setForm((prev) => ({ ...prev, sideRightRotateSeconds: secs }))}
              onCompressFile={(file, cb) => compressBannerFile(file, cb, 'sides')}
              onUploadError={(msg) => setSaveFeedback({ type: 'error', message: msg })}
            />
          </div>
        )}

        {/* ================= TAB 2: ẢNH HERO TRANG CHỦ (2 BÊN TÌM KIẾM) ================= */}
        {activeTab === 'hero' && (
          <div className="space-y-6 animate-in fade-in duration-150">
            {/* Guide & Size Recommendation Box */}
            <div className="p-4 bg-emerald-50/70 dark:bg-emerald-950/20 rounded-2xl border border-emerald-200/60 dark:border-emerald-900/40 space-y-2">
              <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-bold text-xs sm:text-sm">
                <Ruler className="w-4 h-4 text-emerald-600" />
                <span>KÍCH THƯỚC CHUẨN KHUYẾN NGHỊ CHO ẢNH HERO TRANG CHỦ:</span>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                • <strong>Kích thước chuẩn:</strong> <code>400 x 400 px</code> (Vuông 1:1) hoặc <code>500 x 350 px</code> (Tỉ lệ 4:3).<br />
                • <strong>Mẹo hay:</strong> Nên dùng ảnh <strong>PNG hoặc WebP tách nền</strong> để hài hòa với nền tối.<br />
                • <strong>Đa luân chuyển:</strong> Hỗ trợ gắn nhiều ảnh + link 2 bên tìm kiếm và tự động đổi theo giây.
              </p>
            </div>

            {/* LIVE REALISTIC PREVIEW FOR HERO */}
            <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                  <Eye className="w-4 h-4 text-emerald-400" /> Mô phỏng thực tế Trang chủ (Máy tính):
                </span>
                <span className="text-[11px] text-slate-400">2 ảnh linh vật/logo nằm 2 bên thanh tìm kiếm</span>
              </div>
              <HeroLivePreview
                leftItems={form.heroLeftItems || []}
                leftMode={form.heroLeftRotateMode || 'auto'}
                leftSeconds={form.heroLeftRotateSeconds || 5}
                rightItems={form.heroRightItems || []}
                rightMode={form.heroRightRotateMode || 'auto'}
                rightSeconds={form.heroRightRotateSeconds || 5}
              />
            </div>

            <BannerSlotEditor
              title="Ảnh Hero Bên Trái (Ví dụ: Linh vật Capybara / Tài trợ trái)"
              accentDotClass="bg-blue-500"
              items={form.heroLeftItems || []}
              onChangeItems={(next) => setForm((prev) => ({ ...prev, heroLeftItems: next }))}
              imagePlaceholder="https://example.com/capybara.png"
              imageHint="Link ảnh Hero bên trái:"
              kind="rotatable"
              rotateMode={form.heroLeftRotateMode || 'auto'}
              onChangeRotateMode={(mode) => setForm((prev) => ({ ...prev, heroLeftRotateMode: mode }))}
              rotateSeconds={form.heroLeftRotateSeconds || 5}
              onChangeRotateSeconds={(secs) => setForm((prev) => ({ ...prev, heroLeftRotateSeconds: secs }))}
              onCompressFile={(file, cb) => compressBannerFile(file, cb, 'hero')}
              onUploadError={(msg) => setSaveFeedback({ type: 'error', message: msg })}
            />

            <BannerSlotEditor
              title="Ảnh Hero Bên Phải (Ví dụ: Trường TLU / Đối tác phải)"
              accentDotClass="bg-indigo-500"
              items={form.heroRightItems || []}
              onChangeItems={(next) => setForm((prev) => ({ ...prev, heroRightItems: next }))}
              imagePlaceholder="https://example.com/dai-hoc-thuy-loi.png"
              imageHint="Link ảnh Hero bên phải:"
              kind="rotatable"
              rotateMode={form.heroRightRotateMode || 'auto'}
              onChangeRotateMode={(mode) => setForm((prev) => ({ ...prev, heroRightRotateMode: mode }))}
              rotateSeconds={form.heroRightRotateSeconds || 5}
              onChangeRotateSeconds={(secs) => setForm((prev) => ({ ...prev, heroRightRotateSeconds: secs }))}
              onCompressFile={(file, cb) => compressBannerFile(file, cb, 'hero')}
              onUploadError={(msg) => setSaveFeedback({ type: 'error', message: msg })}
            />
          </div>
        )}

        {/* ================= TAB 3: BANNER NGANG ĐIỆN THOẠI ================= */}
        {activeTab === 'mobile' && (
          <div className="space-y-5 animate-in fade-in duration-150">
            {/* Guide & Size Recommendation Box */}
            <div className="p-4 bg-amber-50/70 dark:bg-amber-950/20 rounded-2xl border border-amber-200/60 dark:border-amber-900/40 space-y-2">
              <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300 font-bold text-xs sm:text-sm">
                <Ruler className="w-4 h-4 text-amber-600" />
                <span>KÍCH THƯỚC CHUẨN KHUYẾN NGHỊ CHO BANNER NGANG ĐIỆN THOẠI:</span>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                • <strong>Kích thước chuẩn:</strong> <code>728 x 90 px</code> hoặc <code>600 x 150 px</code> hoặc <code>800 x 200 px</code> (Tỉ lệ ngang từ <strong>4:1 đến 5:1</strong>).<br />
                • <strong>Vị trí hiển thị:</strong> Khung chữ nhật nằm ngay dưới thanh tìm kiếm ở cả Trang chủ và trang Môn học trên điện thoại. Hỗ trợ nhiều ảnh tự động chuyển theo giây.
              </p>
            </div>

            {/* LIVE REALISTIC PREVIEW FOR MOBILE */}
            <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                  <Eye className="w-4 h-4 text-amber-400" /> Mô phỏng thực tế màn hình Điện thoại:
                </span>
                <span className="text-[11px] text-slate-400">Banner ngang chữ nhật đặt dưới thanh tìm kiếm</span>
              </div>
              <MobileLivePreview
                items={form.mobileBannerItems || []}
                mode={form.mobileBannerRotateMode || 'auto'}
                seconds={form.mobileBannerRotateSeconds || 5}
              />
            </div>

            <BannerSlotEditor
              title="Danh Sách Banner Ngang Điện Thoại"
              icon={<Smartphone className="w-4 h-4 text-emerald-500" />}
              items={form.mobileBannerItems || []}
              onChangeItems={(next) => setForm((prev) => ({ ...prev, mobileBannerItems: next }))}
              imagePlaceholder="https://example.com/mobile-banner-600x150.png"
              imageHint="Link ảnh banner ngang (Khuyên dùng 600x150 hoặc 728x90):"
              kind="rotatable"
              rotateMode={form.mobileBannerRotateMode || 'auto'}
              onChangeRotateMode={(mode) => setForm((prev) => ({ ...prev, mobileBannerRotateMode: mode }))}
              rotateSeconds={form.mobileBannerRotateSeconds || 5}
              onChangeRotateSeconds={(secs) => setForm((prev) => ({ ...prev, mobileBannerRotateSeconds: secs }))}
              onCompressFile={(file, cb) => compressBannerFile(file, cb, 'mobile')}
              onUploadError={(msg) => setSaveFeedback({ type: 'error', message: msg })}
            />
          </div>
        )}

        {/* ================= TAB 4: QUẢNG CÁO POP-UP ================= */}
        {activeTab === 'popup' && (
          <div className="space-y-5 animate-in fade-in duration-150">
            {/* Guide & Size Recommendation Box */}
            <div className="p-4 bg-purple-50/70 dark:bg-purple-950/20 rounded-2xl border border-purple-200/60 dark:border-purple-900/40 space-y-2">
              <div className="flex items-center gap-2 text-purple-700 dark:text-purple-300 font-bold text-xs sm:text-sm">
                <Ruler className="w-4 h-4 text-purple-600" />
                <span>KÍCH THƯỚC CHUẨN KHUYẾN NGHỊ CHO QUẢNG CÁO POP-UP:</span>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                • <strong>Kích thước chuẩn:</strong> <code>600 x 600 px</code> (Vuông 1:1) hoặc <code>800 x 600 px</code> (Ngang 4:3) hoặc <code>600 x 800 px</code> (Dọc 3:4).<br />
                • <strong>Xoay vòng Pop-up:</strong> Có thể gắn nhiều ảnh + link và chia % xuất hiện cho từng ảnh, hoặc đổi lần lượt mỗi lần người dùng mở pop-up.
              </p>
            </div>

            {/* LIVE REALISTIC PREVIEW FOR POPUP */}
            <div className="p-4 rounded-2xl bg-slate-900/60 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                  <Eye className="w-4 h-4 text-purple-400" /> Mô phỏng thực tế hộp thoại Pop-up:
                </span>
                <span className="text-[11px] text-slate-400">Cửa sổ nổi toàn màn hình kèm nút đóng</span>
              </div>
              <PopupLivePreview
                items={form.popupItems || []}
                fallbackTitle={form.popupTitle}
                switchMode={form.popupSwitchMode || 'weighted'}
                enabled={Boolean(form.popupEnabled)}
              />
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 space-y-4">
              {/* Enable Toggle */}
              <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-700">
                <div>
                  <span className="text-sm font-bold text-slate-800 dark:text-slate-200 block">Bật Quảng Cáo Pop-up</span>
                  <span className="text-xs text-slate-500">Hiển thị popup tài trợ cho người dùng truy cập web</span>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(form.popupEnabled)}
                    onChange={(e) => setForm(prev => ({ ...prev, popupEnabled: e.target.checked }))}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
                </label>
              </div>

              {/* Global fallback title */}
              <div>
                <span className="text-xs text-slate-500 dark:text-slate-400 block mb-1">
                  Tiêu đề popup mặc định (không bắt buộc — để trống nếu chỉ muốn hiện ảnh thuần túy):
                </span>
                <input
                  type="text"
                  placeholder="Để trống nếu chỉ muốn hiện ảnh"
                  value={form.popupTitle || ''}
                  onChange={(e) => setForm(prev => ({ ...prev, popupTitle: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-900 text-sm outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {/* Multi-item Popup Editor */}
              <BannerSlotEditor
                title="Danh Sách Ảnh &amp; Link Pop-up"
                accentDotClass="bg-purple-500"
                items={form.popupItems || []}
                onChangeItems={(next) => setForm((prev) => ({ ...prev, popupItems: next }))}
                imagePlaceholder="https://example.com/popup-banner-600x600.png"
                imageHint="Link ảnh Pop-up:"
                kind="popup"
                popupSwitchMode={form.popupSwitchMode || 'weighted'}
                onChangePopupSwitchMode={(mode) => setForm((prev) => ({ ...prev, popupSwitchMode: mode }))}
                onCompressFile={(file, cb) => compressBannerFile(file, cb, 'popup')}
                onUploadError={(msg) => setSaveFeedback({ type: 'error', message: msg })}
              />

              {/* Trigger Mechanism */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-700 space-y-3">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300 block uppercase tracking-wider">
                  Cơ chế kích hoạt hiển thị Pop-up:
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {/* Option 1: Theo thời gian */}
                  <label className={`p-3 rounded-xl border cursor-pointer transition-all flex flex-col justify-between ${
                    (form.popupTriggerType || 'time') === 'time'
                      ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                  }`}>
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="popupTriggerType"
                        value="time"
                        checked={(form.popupTriggerType || 'time') === 'time'}
                        onChange={() => setForm(prev => ({ ...prev, popupTriggerType: 'time' }))}
                        className="text-blue-600"
                      />
                      <Clock className="w-4 h-4 text-blue-500" />
                      <span className="text-xs font-bold">Theo thời gian</span>
                    </div>
                    <span className="text-[11px] text-slate-500 mt-1">Cứ sau bao nhiêu phút hiện 1 lần</span>
                  </label>

                  {/* Option 2: Theo số lượt bấm tài liệu */}
                  <label className={`p-3 rounded-xl border cursor-pointer transition-all flex flex-col justify-between ${
                    form.popupTriggerType === 'docs'
                      ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                  }`}>
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="popupTriggerType"
                        value="docs"
                        checked={form.popupTriggerType === 'docs'}
                        onChange={() => setForm(prev => ({ ...prev, popupTriggerType: 'docs' }))}
                        className="text-blue-600"
                      />
                      <FileText className="w-4 h-4 text-indigo-500" />
                      <span className="text-xs font-bold">Theo lượt bấm tài liệu</span>
                    </div>
                    <span className="text-[11px] text-slate-500 mt-1">Bấm xem X tài liệu thì hiện</span>
                  </label>

                  {/* Option 3: Khi vừa vào web */}
                  <label className={`p-3 rounded-xl border cursor-pointer transition-all flex flex-col justify-between ${
                    form.popupTriggerType === 'entry'
                      ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                  }`}>
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="popupTriggerType"
                        value="entry"
                        checked={form.popupTriggerType === 'entry'}
                        onChange={() => setForm(prev => ({ ...prev, popupTriggerType: 'entry' }))}
                        className="text-blue-600"
                      />
                      <Compass className="w-4 h-4 text-emerald-500" />
                      <span className="text-xs font-bold">Khi vừa vào web</span>
                    </div>
                    <span className="text-[11px] text-slate-500 mt-1">Hiện 1 lần sau X giây vào trang</span>
                  </label>
                </div>

                {/* Frequency selector according to trigger with custom input & quick presets */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                  {(form.popupTriggerType || 'time') === 'time' && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-slate-200/80 dark:border-slate-700/80">
                      <div>
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Khoảng cách lặp lại:
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Tự điền số phút hoặc bấm chọn nhanh bên cạnh
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        {/* Direct input for custom value */}
                        <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-600 shadow-sm focus-within:ring-2 focus-within:ring-blue-500">
                          <input
                            type="number"
                            min="1"
                            max="1440"
                            value={form.popupFrequency || ''}
                            placeholder="15"
                            onChange={(e) => {
                              const val = e.target.value === '' ? 0 : parseInt(e.target.value);
                              setForm(prev => ({ ...prev, popupFrequency: isNaN(val) ? 0 : val }));
                            }}
                            onBlur={() => {
                              if (!form.popupFrequency || form.popupFrequency < 1) {
                                setForm(prev => ({ ...prev, popupFrequency: 15 }));
                              }
                            }}
                            className="w-16 bg-transparent text-xs font-bold text-center outline-none text-slate-800 dark:text-slate-100"
                          />
                          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">phút</span>
                        </div>

                        {/* Quick preset buttons */}
                        <div className="flex items-center gap-1 flex-wrap">
                          <span className="text-[11px] text-slate-400 font-medium mr-0.5 hidden sm:inline">Chọn nhanh:</span>
                          {[5, 15, 30, 60].map((mins) => {
                            const isSelected = (form.popupFrequency || 15) === mins;
                            return (
                              <button
                                key={mins}
                                type="button"
                                onClick={() => setForm(prev => ({ ...prev, popupFrequency: mins }))}
                                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                                  isSelected
                                    ? 'bg-blue-600 text-white shadow-sm ring-2 ring-blue-400/30'
                                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                }`}
                              >
                                {mins === 60 ? '60p (1 tiếng)' : `${mins} phút`} {mins === 15 ? '⭐' : ''}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {form.popupTriggerType === 'docs' && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-slate-200/80 dark:border-slate-700/80">
                      <div>
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Số lượt xem tài liệu:
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Cứ bấm xem đủ số tài liệu này thì bật quảng cáo pop-up
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        {/* Direct input for custom value */}
                        <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-600 shadow-sm focus-within:ring-2 focus-within:ring-blue-500">
                          <input
                            type="number"
                            min="1"
                            max="100"
                            value={form.popupFrequency || ''}
                            placeholder="3"
                            onChange={(e) => {
                              const val = e.target.value === '' ? 0 : parseInt(e.target.value);
                              setForm(prev => ({ ...prev, popupFrequency: isNaN(val) ? 0 : val }));
                            }}
                            onBlur={() => {
                              if (!form.popupFrequency || form.popupFrequency < 1) {
                                setForm(prev => ({ ...prev, popupFrequency: 3 }));
                              }
                            }}
                            className="w-16 bg-transparent text-xs font-bold text-center outline-none text-slate-800 dark:text-slate-100"
                          />
                          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">tài liệu</span>
                        </div>

                        {/* Quick preset buttons */}
                        <div className="flex items-center gap-1 flex-wrap">
                          <span className="text-[11px] text-slate-400 font-medium mr-0.5 hidden sm:inline">Chọn nhanh:</span>
                          {[2, 3, 5, 10].map((docs) => {
                            const isSelected = (form.popupFrequency || 3) === docs;
                            return (
                              <button
                                key={docs}
                                type="button"
                                onClick={() => setForm(prev => ({ ...prev, popupFrequency: docs }))}
                                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                                  isSelected
                                    ? 'bg-blue-600 text-white shadow-sm ring-2 ring-blue-400/30'
                                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                }`}
                              >
                                {docs} tài liệu {docs === 3 ? '⭐' : ''}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {form.popupTriggerType === 'entry' && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-slate-200/80 dark:border-slate-700/80">
                      <div>
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Độ trễ sau khi vào web:
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Chờ bao nhiêu giây khi vào trang rồi mới hiện pop-up
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        {/* Direct input for custom value */}
                        <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-600 shadow-sm focus-within:ring-2 focus-within:ring-blue-500">
                          <input
                            type="number"
                            min="1"
                            max="120"
                            value={form.popupFrequency || ''}
                            placeholder="3"
                            onChange={(e) => {
                              const val = e.target.value === '' ? 0 : parseInt(e.target.value);
                              setForm(prev => ({ ...prev, popupFrequency: isNaN(val) ? 0 : val }));
                            }}
                            onBlur={() => {
                              if (!form.popupFrequency || form.popupFrequency < 1) {
                                setForm(prev => ({ ...prev, popupFrequency: 3 }));
                              }
                            }}
                            className="w-16 bg-transparent text-xs font-bold text-center outline-none text-slate-800 dark:text-slate-100"
                          />
                          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">giây</span>
                        </div>

                        {/* Quick preset buttons */}
                        <div className="flex items-center gap-1 flex-wrap">
                          <span className="text-[11px] text-slate-400 font-medium mr-0.5 hidden sm:inline">Chọn nhanh:</span>
                          {[1, 2, 3, 5, 10].map((secs) => {
                            const isSelected = (form.popupFrequency || 3) === secs;
                            return (
                              <button
                                key={secs}
                                type="button"
                                onClick={() => setForm(prev => ({ ...prev, popupFrequency: secs }))}
                                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                                  isSelected
                                    ? 'bg-blue-600 text-white shadow-sm ring-2 ring-blue-400/30'
                                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                }`}
                              >
                                {secs} giây {secs === 3 ? '⭐' : ''}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Inline Save Feedback */}
        {saveFeedback && (
          <div
            className={`flex items-center gap-2 p-3 rounded-xl border text-xs font-medium ${
              saveFeedback.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-600 dark:text-emerald-300'
                : 'bg-red-500/10 border-red-500/35 text-red-600 dark:text-red-300'
            }`}
          >
            {saveFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{saveFeedback.message}</span>
          </div>
        )}

        {/* Real-time notice & Firestore Sharding / Transfer Indicator */}
        <div className="space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/60 dark:border-blue-900/40 text-xs text-blue-700 dark:text-blue-300">
            <span>
              <strong>Cập nhật tức thì:</strong> Mọi cài đặt giao diện, mascot 3D, banner và popup tại đây sẽ đồng bộ ngay lập tức lên toàn web mà <em>không cần bấm Đồng bộ hay Deploy</em>.
            </span>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <span
                className="font-mono font-bold px-2 py-0.5 rounded-md border bg-emerald-500/15 border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                title="Banner lưu trên Firestore hoặc URL ngoài không đi qua server Vercel"
              >
                Vercel Transfer: 0 KB
              </span>
              <span
                className={`font-mono font-bold px-2 py-0.5 rounded-md border ${
                  shardPlan.oversizedShards.length > 0 || shardPlan.mainDocBytes > DOC_HARD_LIMIT_BYTES
                    ? 'bg-red-500/15 border-red-500/40 text-red-500'
                    : shardPlan.shardsToUse.length > 0
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-600 dark:text-amber-400'
                    : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
                }`}
                title="Hệ thống tự động tách document theo từng tab nếu tổng cấu hình vượt 780 KB (tối đa 950 KB mỗi khu vực)"
              >
                {shardPlan.shardsToUse.length > 0
                  ? `Tách ${shardPlan.shardsToUse.length} vùng · Tổng ${shardPlan.totalKB} KB`
                  : `Firestore: ${shardPlan.totalKB} KB / 950 KB`}
              </span>
            </div>
          </div>

          {(base64SlideCount > 0 || shardPlan.shardsToUse.length > 0) && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  ⚠️ <strong>Cảnh báo Quota Firestore Enterprise:</strong> Đang có <strong>{base64SlideCount} ảnh lưu trực tiếp</strong> ({shardPlan.totalKB} KB ≈ <strong>{Math.max(1, Math.ceil(shardPlan.totalBytes / 4096)).toLocaleString('vi-VN')} Read Units/khách</strong> · <strong>{Math.max(1, Math.ceil(shardPlan.totalBytes / 1024)).toLocaleString('vi-VN')} Write Units/lần lưu</strong>).
                </div>
                {base64SlideCount > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {CLIENT_ID && (
                      <DriveMigrateAllButton
                        count={base64SlideCount}
                        onMigrateWithToken={handleMigrateAllBase64ToDrive}
                        onError={(msg) => setSaveFeedback({ type: 'error', message: msg })}
                      />
                    )}
                    <button
                      type="button"
                      onClick={handleRecompressAllBase64}
                      disabled={recompressing}
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${recompressing ? 'animate-spin' : ''}`} />
                      {recompressing ? 'Đang nén ảnh...' : `Nén nhẹ ${base64SlideCount} ảnh`}
                    </button>
                  </div>
                )}
              </div>
              <div>
                ✅ <strong>Dùng ảnh tự thiết kế (customize) mà vẫn gần như 0 Reads Firestore:</strong> Bấm nút <strong>"Tải từ máy → Drive (0 KB)"</strong> ngay trên từng khung ảnh (hoặc nút xanh <strong>"Đưa {base64SlideCount} ảnh lên Drive (0 KB)"</strong> ở trên) để web tự upload ảnh từ máy lên Google Drive của bạn &amp; tạo link công khai — Firestore tụt về <strong>~2 KB (1 Read/khách)</strong> và <strong>0 KB Vercel</strong>!
              </div>
              {shardPlan.shardsToUse.length > 0 && (
                <div>
                  📦 Hệ thống đang tự tách sang {shardPlan.shardsToUse.length} khu vực con để tránh lỗi vượt 1 MB/document.
                </div>
              )}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex gap-3 pt-2">
          {!inline && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              Hủy
            </button>
          )}
          <button
            type="submit"
            disabled={saving}
            className="flex-1 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl transition-colors font-semibold shadow-md shadow-blue-500/20 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            {saving ? "Đang lưu cài đặt..." : "Lưu cài đặt giao diện & banner"}
          </button>
        </div>
      </form>
    </div>
  );

  if (inline) return content;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm shadow-xl">
      {content}
    </div>
  );
}
