import React, { useMemo } from 'react';
import { ExternalLink } from 'lucide-react';
import { useBannerConfig } from '../hooks/useBannerConfig';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { getBannerItems, useBannerRotation } from '../utils/bannerRotation';

interface MobileHorizontalBannerProps {
  className?: string;
}

export default function MobileHorizontalBanner({ className = '' }: MobileHorizontalBannerProps) {
  const isMobileViewport = useMediaQuery('(max-width: 767.98px)');
  const config = useBannerConfig();

  const items = useMemo(() => getBannerItems(config, 'mobileBanner'), [config]);
  const { activeItem, activeIndex, visitedIndices, totalCount, setActiveIndex, setIsPaused } =
    useBannerRotation(
      items,
      config.mobileBannerRotateMode || 'auto',
      config.mobileBannerRotateSeconds || 5
    );

  // Never mount or download mobile-only banner image on desktop screens
  if (!isMobileViewport || !activeItem?.imageUrl) return null;

  const content = (
    <div
      className="relative w-full rounded-2xl overflow-hidden border border-slate-200/80 dark:border-slate-800/80 bg-slate-900/50 shadow-md group"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
    >
      <div className="absolute top-2 left-2 z-10 px-2 py-0.5 rounded-md bg-slate-950/80 backdrop-blur-xs text-[10px] font-bold uppercase tracking-wider text-amber-400 border border-amber-500/20">
        Tài trợ
      </div>
      <div className="relative w-full flex items-center justify-center bg-slate-950 overflow-hidden">
        {items.map((item, idx) => {
          const isActive = idx === activeIndex;
          if (!isActive && !visitedIndices.has(idx)) return null;
          return (
            <img
              key={item.id || idx}
              src={item.imageUrl}
              alt="Quảng cáo"
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className={
                isActive
                  ? 'relative z-[1] w-full h-auto max-h-32 object-cover object-center transition-all duration-300 group-hover:scale-[1.01] opacity-100'
                  : 'absolute inset-0 z-0 w-full h-full object-cover object-center opacity-0 pointer-events-none transition-opacity duration-300'
              }
            />
          );
        })}
      </div>
      {totalCount > 1 && (
        <div
          className="absolute bottom-2 left-2 z-10 flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-slate-950/75 border border-white/10"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {items.map((item, idx) => (
            <button
              key={item.id || idx}
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setActiveIndex(idx);
              }}
              aria-label={`Chuyển sang banner ${idx + 1}`}
              className={`h-1.5 rounded-full transition-all cursor-pointer ${
                idx === activeIndex ? 'w-3.5 bg-amber-400' : 'w-1.5 bg-white/40'
              }`}
            />
          ))}
        </div>
      )}
      {activeItem.linkUrl && (
        <div className="absolute bottom-2 right-2 z-10 px-2 py-1 rounded-lg bg-slate-900/90 text-[10px] font-semibold text-blue-400 border border-slate-700 flex items-center gap-1 shadow-sm">
          <span>Xem chi tiết</span>
          <ExternalLink className="w-2.5 h-2.5" />
        </div>
      )}
    </div>
  );

  if (activeItem.linkUrl) {
    return (
      <div className={`md:hidden w-full my-3 px-1 ${className}`}>
        <a
          href={activeItem.linkUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="block active:scale-[0.99] transition-transform"
        >
          {content}
        </a>
      </div>
    );
  }

  return <div className={`md:hidden w-full my-3 px-1 ${className}`}>{content}</div>;
}
