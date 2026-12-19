export type WebTheme = 'default' | 'christmas';

export interface MascotOption {
  id: string;
  src: string;
  name: string;
  description: string;
  tag?: string;
}

export const DEFAULT_MAIN_MASCOT = '/capytlu.glb';
export const MASCOT_ASSET_VERSION = '20261210';

export const MASCOT_OPTIONS: MascotOption[] = [
  {
    id: 'classic',
    src: '/capytlu.glb',
    name: 'CapyTLU Mặc Định',
    description: 'Linh vật chính SenseiTLU (đã nén tối ưu băng thông)',
    tag: 'Chính',
  },
  {
    id: 'bow',
    src: '/capytlu_bow.glb',
    name: 'CapyTLU Cúi Chào',
    description: 'Tư thế cúi đầu lễ phép (dùng cho màn hình bảo trì)',
    tag: 'Bảo trì',
  },
];

const ALLOWED_MASCOT_SRCS = new Set(MASCOT_OPTIONS.map((m) => m.src));

export function normalizeMascotSrc(src?: string | null): string {
  if (src && ALLOWED_MASCOT_SRCS.has(src)) {
    return src;
  }
  return DEFAULT_MAIN_MASCOT;
}

export function isBuiltInMascotSrc(src?: string | null): boolean {
  return Boolean(src && ALLOWED_MASCOT_SRCS.has(src));
}

export function withMascotVersion(src: string): string {
  if (!src || !src.startsWith('/') || src.includes('v=')) return src;
  const separator = src.includes('?') ? '&' : '?';
  return `${src}${separator}v=${MASCOT_ASSET_VERSION}`;
}

export type BannerRotateMode = 'auto' | 'weighted';
export type PopupSwitchMode = 'weighted' | 'sequential';
export type BannerShardKey = 'sides' | 'hero' | 'mobile' | 'popup';

export interface BannerSlideItem {
  id: string;
  imageUrl: string;
  linkUrl?: string;
  weight?: number; // Percentage weight (0-100) for weighted random selection
  title?: string;  // Optional per-item title (mainly for Pop-up)
}

export interface BannerConfig {
  // 0. Giao diện Web & Mascot chính (Admin đồng bộ toàn web)
  webTheme?: WebTheme;
  mainMascot?: string;
  bannerShards?: BannerShardKey[]; // Auto-populated only when total config overflows single doc limit
  bannerMetaVersion?: number; // Timestamp version for 1-read metadata cache validation

  // 1. Ảnh 2 bên ô tìm kiếm Trang chủ (Hero Home)
  heroLeftUrl?: string;
  heroLeftLinkUrl?: string;
  heroLeftItems?: BannerSlideItem[];
  heroLeftRotateMode?: BannerRotateMode;
  heroLeftRotateSeconds?: number;

  heroRightUrl?: string;
  heroRightLinkUrl?: string;
  heroRightItems?: BannerSlideItem[];
  heroRightRotateMode?: BannerRotateMode;
  heroRightRotateSeconds?: number;

  // Legacy fallback alias
  leftUrl?: string;
  leftLinkUrl?: string;
  rightUrl?: string;
  rightLinkUrl?: string;

  // 2. Banner dọc 2 bên lề (Desktop Skyscraper Side Banners - Subject & Ultrawide)
  sideLeftUrl?: string;
  sideLeftLinkUrl?: string;
  sideLeftItems?: BannerSlideItem[];
  sideLeftRotateMode?: BannerRotateMode;
  sideLeftRotateSeconds?: number;

  sideRightUrl?: string;
  sideRightLinkUrl?: string;
  sideRightItems?: BannerSlideItem[];
  sideRightRotateMode?: BannerRotateMode;
  sideRightRotateSeconds?: number;

  // 3. Banner ngang điện thoại (Mobile Horizontal Banner)
  mobileBannerUrl?: string;
  mobileBannerLinkUrl?: string;
  mobileBannerItems?: BannerSlideItem[];
  mobileBannerRotateMode?: BannerRotateMode;
  mobileBannerRotateSeconds?: number;

  // 4. Quảng cáo Pop-up
  popupEnabled?: boolean;
  popupImageUrl?: string;
  popupLinkUrl?: string;
  popupTitle?: string;
  popupItems?: BannerSlideItem[];
  popupSwitchMode?: PopupSwitchMode;
  popupTriggerType?: 'time' | 'docs' | 'entry';
  popupFrequency?: number; // Minutes for 'time', click count for 'docs', seconds for 'entry'
  updatedAt?: any;
}

export const DEFAULT_BANNER_CONFIG: BannerConfig = {
  webTheme: 'default',
  mainMascot: DEFAULT_MAIN_MASCOT,
  heroLeftUrl: '',
  heroLeftLinkUrl: '',
  heroLeftItems: [],
  heroLeftRotateMode: 'auto',
  heroLeftRotateSeconds: 5,
  heroRightUrl: '',
  heroRightLinkUrl: '',
  heroRightItems: [],
  heroRightRotateMode: 'auto',
  heroRightRotateSeconds: 5,
  leftUrl: '',
  leftLinkUrl: '',
  rightUrl: '',
  rightLinkUrl: '',
  sideLeftUrl: '',
  sideLeftLinkUrl: '',
  sideLeftItems: [],
  sideLeftRotateMode: 'auto',
  sideLeftRotateSeconds: 5,
  sideRightUrl: '',
  sideRightLinkUrl: '',
  sideRightItems: [],
  sideRightRotateMode: 'auto',
  sideRightRotateSeconds: 5,
  mobileBannerUrl: '',
  mobileBannerLinkUrl: '',
  mobileBannerItems: [],
  mobileBannerRotateMode: 'auto',
  mobileBannerRotateSeconds: 5,
  popupEnabled: false,
  popupImageUrl: '',
  popupLinkUrl: '',
  popupTitle: '',
  popupItems: [],
  popupSwitchMode: 'weighted',
  popupTriggerType: 'time',
  popupFrequency: 15,
};
