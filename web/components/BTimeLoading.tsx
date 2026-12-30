'use client';

import { useEffect, useState } from 'react';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';

export default function BTimeLoading({ active = true, label }: { active?: boolean; label?: string }) {
  const { t } = usePlatformLanguage();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!active) { setVisible(false); return; }
    const timeout = window.setTimeout(() => setVisible(true), 220);
    return () => window.clearTimeout(timeout);
  }, [active]);
  if (!active || !visible) return null;
  return (
    <div className="btime-loading-overlay" role="status" aria-live="polite" aria-label={label ?? t('loading')}>
      <div className="btime-loading-mark">
        <svg viewBox="0 0 512 512" aria-hidden="true">
          <rect width="512" height="512" rx="112" fill="#17324d"/>
          <circle cx="256" cy="256" r="166" fill="none" stroke="#ffffff" strokeWidth="28"/>
          <g className="btime-loading-clock-hand">
            <path d="M256 118v138l96 58" fill="none" stroke="#72d6c3" strokeWidth="30" strokeLinecap="round" strokeLinejoin="round"/>
          </g>
          <path d="M190 182h66c42 0 65 19 65 51 0 23-12 39-33 47 29 7 45 26 45 55 0 39-28 61-76 61h-67V182zm49 41v39h22c14 0 21-7 21-20 0-12-8-19-22-19h-21zm0 78v54h26c17 0 26-9 26-27 0-18-9-27-27-27h-25z" fill="#ffffff"/>
        </svg>
      </div>
      <span className="btime-loading-wordmark">BTime</span>
    </div>
  );
}
