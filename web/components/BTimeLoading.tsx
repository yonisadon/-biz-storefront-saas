'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';

export default function BTimeLoading({ active = true }: { active?: boolean }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!active) { setVisible(false); return; }
    const timeout = window.setTimeout(() => setVisible(true), 220);
    return () => window.clearTimeout(timeout);
  }, [active]);
  if (!active || !visible) return null;
  return (
    <div className="btime-loading-overlay" role="status" aria-live="polite" aria-label="BTime loading">
      <div className="btime-loading-mark">
        <Image src="/btime-icon.svg" alt="" width={88} height={88} priority />
        <span className="btime-loading-hand" />
      </div>
      <span className="btime-loading-wordmark">BTime</span>
    </div>
  );
}
