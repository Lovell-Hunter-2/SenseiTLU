import React, { useMemo } from 'react';
import { useBannerConfig } from '../hooks/useBannerConfig';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { getBannerItems, useBannerRotation } from '../utils/bannerRotation';

interface SideBannerColumnProps {
  side: 'left' | 'right';
  className?: string;
  stickyTop?: string; // e.g. "top-20" or "top-24"
  minWidthQuery?: string; // e.g. "(min-width: 1800px)" or "(min-width: 1280px)"
}

export function SideBannerColumn({
  side,
  className = '',
  stickyTop = 'top-20',
  minWidthQuery = '(min-width: 1280px)',
}: SideBannerColumnProps) {
  const isViewportEligible = useMediaQuery(minWidthQuery);
  const config = useBannerConfig();

  const items = useMemo(
    () => getBannerItems(config, side === 'left' ? 'sideLeft' : 'sideRight'),
    [config, side]
  );

  const rotateMode =
    side === 'left'
      ? config.sideLeftRotateMode || 'auto'
      : config.sideRightRotateMode || 'auto';
  const rotateSeconds =
    side === 'left'
      ? config.sideLeftRotateSeconds || 5
      : config.sideRightRotateSeconds || 5;

  const { activeItem, activeIndex, visitedIndices, totalCount, setActiveIndex, setIsPaused } =
    useBannerRotation(items, rotateMode, rotateSeconds);

  // Never mount or download side banner images on viewports where the column is hidden
  if (!isViewportEligible || !activeItem?.imageUrl) return null;

  const content = (
    <div className="relative group w-full rounded-2xl overflow-hidden border border-slate-200/40 dark:border-slate-800/80 shadow-2xl bg-slate-900/20 backdrop-blur-xs transition-all duration-300 hover:shadow-blue-500/10 hover:border-slate-700/80">
      {items.map((item, idx) => {
        const isActive = idx === activeIndex;
        if (!isActive && !visitedIndices.has(idx)) return null;
        return (
          <img
            key={item.id || idx}
            src={item.imageUrl}
            alt={`Banner ${side === 'left' ? 'Trái' : 'Phải'}`}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className={
              isActive
                ? 'relative z-[1] w-full h-auto max-h-[86vh] object-contain object-top transition-all duration-500 group-hover:scale-[1.015] opacity-100'
                : 'absolute inset-0 z-0 w-full h-full object-contain object-top opacity-0 pointer-events-none transition-opacity duration-500'
            }
          />
        );
      })}
      {totalCount > 1 && (
        <div
          className="absolute bottom-2 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1 px-2 py-1 rounded-full bg-slate-950/70 backdrop-blur-xs border border-white/10"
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
              aria-label={`Chuyển sang ảnh ${idx + 1}`}
              className={`h-1.5 rounded-full transition-all cursor-pointer ${
                idx === activeIndex ? 'w-4 bg-blue-400' : 'w-1.5 bg-white/40 hover:bg-white/70'
              }`}
            />
          ))}
        </div>
      )}
    </div>
  );

  return (
    <aside className={`shrink-0 select-none ${className}`}>
      <div
        className={`sticky ${stickyTop} self-start transition-all`}
        onMouseEnter={() => setIsPaused(true)}
        onMouseLeave={() => setIsPaused(false)}
      >
        {activeItem.linkUrl ? (
          <a
            href={activeItem.linkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="block cursor-pointer transition-transform hover:scale-[1.01] active:scale-[0.99]"
            title="Xem liên kết quảng cáo"
          >
            {content}
          </a>
        ) : (
          content
        )}
      </div>
    </aside>
  );
}

export default SideBannerColumn;
