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

export interface BannerConfig {
  // 0. Giao diện Web & Mascot chính (Admin đồng bộ toàn web)
  webTheme?: WebTheme;
  mainMascot?: string;

  // 1. Ảnh 2 bên ô tìm kiếm Trang chủ (Hero Home)
  heroLeftUrl?: string;
  heroLeftLinkUrl?: string;
  heroRightUrl?: string;
  heroRightLinkUrl?: string;

  // Legacy fallback alias
  leftUrl?: string;
  leftLinkUrl?: string;
  rightUrl?: string;
  rightLinkUrl?: string;

  // 2. Banner dọc 2 bên lề (Desktop Skyscraper Side Banners - Subject & Ultrawide)
  sideLeftUrl?: string;
  sideLeftLinkUrl?: string;
  sideRightUrl?: string;
  sideRightLinkUrl?: string;

  // 3. Banner ngang điện thoại (Mobile Horizontal Banner)
  mobileBannerUrl?: string;
  mobileBannerLinkUrl?: string;

  // 4. Quảng cáo Pop-up
  popupEnabled?: boolean;
  popupImageUrl?: string;
  popupLinkUrl?: string;
  popupTitle?: string;
  popupTriggerType?: 'time' | 'docs' | 'entry';
  popupFrequency?: number; // Minutes for 'time', click count for 'docs', seconds for 'entry'
  updatedAt?: any;
}

export const DEFAULT_BANNER_CONFIG: BannerConfig = {
  webTheme: 'default',
  mainMascot: DEFAULT_MAIN_MASCOT,
  heroLeftUrl: '',
  heroLeftLinkUrl: '',
  heroRightUrl: '',
  heroRightLinkUrl: '',
  leftUrl: '',
  leftLinkUrl: '',
  rightUrl: '',
  rightLinkUrl: '',
  sideLeftUrl: '',
  sideLeftLinkUrl: '',
  sideRightUrl: '',
  sideRightLinkUrl: '',
  mobileBannerUrl: '',
  mobileBannerLinkUrl: '',
  popupEnabled: false,
  popupImageUrl: '',
  popupLinkUrl: '',
  popupTitle: '',
  popupTriggerType: 'time',
  popupFrequency: 15,
};
