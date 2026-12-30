'use client';

import { useEffect, useRef } from 'react';

type Props = {
  message: string;
  variant: 'error' | 'success';
  dismissLabel: string;
  onDismiss: () => void;
};

export default function BTimeFeedbackToast({ message, variant, dismissLabel, onDismiss }: Props) {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [message, variant]);
  if (!message) return null;
  const isError = variant === 'error';
  return (
    <div
      className={`btime-feedback-toast ${isError ? 'btime-feedback-error' : 'btime-feedback-success'}`}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      aria-atomic="true"
    >
      <span className="btime-feedback-symbol" aria-hidden="true">{isError ? '!' : '✓'}</span>
      <p className="min-w-0 flex-1 whitespace-pre-line">{message}</p>
      <button type="button" onClick={() => { previousFocusRef.current?.focus(); onDismiss(); }} aria-label={dismissLabel} className="btime-feedback-close">×</button>
    </div>
  );
}
