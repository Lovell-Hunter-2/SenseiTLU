import React from 'react';
import { useBannerConfig } from '../hooks/useBannerConfig';
import { useMediaQuery } from '../hooks/useMediaQuery';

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

  // Dedicated side skyscraper banner url and link
  const url = side === 'left' ? config.sideLeftUrl : config.sideRightUrl;
  const linkUrl = side === 'left' ? config.sideLeftLinkUrl : config.sideRightLinkUrl;

  // Never mount or download side banner images on viewports where the column is hidden
  if (!isViewportEligible || !url) return null;

  const content = (
    <div className="relative group w-full rounded-2xl overflow-hidden border border-slate-200/40 dark:border-slate-800/80 shadow-2xl bg-slate-900/20 backdrop-blur-xs transition-all duration-300 hover:shadow-blue-500/10 hover:border-slate-700/80">
      <img
        src={url}
        alt={`Banner ${side === 'left' ? 'Trái' : 'Phải'}`}
        loading="lazy"
        decoding="async"
        className="w-full h-auto max-h-[86vh] object-contain object-top transition-transform duration-500 group-hover:scale-[1.015]"
        referrerPolicy="no-referrer"
      />
    </div>
  );

  return (
    <aside className={`shrink-0 select-none ${className}`}>
      <div className={`sticky ${stickyTop} self-start transition-all`}>
        {linkUrl ? (
          <a
            href={linkUrl}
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
