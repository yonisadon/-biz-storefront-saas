'use client';

import { useEffect, useRef, useState } from 'react';
import { translateStorefront, type StorefrontMessageKey } from '@/lib/storefrontI18n';

type Prefs = {
  fontScale: 0 | 1 | 2 | 3;
  contrast: boolean;
  dark: boolean;
  links: boolean;
  spacing: boolean;
  readableFont: boolean;
  focus: boolean;
  reduceMotion: boolean;
};
const KEY = 'a11y-prefs';
const OFF: Prefs = {
  fontScale: 0,
  contrast: false,
  dark: false,
  links: false,
  spacing: false,
  readableFont: false,
  focus: false,
  reduceMotion: false,
};

function normalizePrefs(value: unknown): Prefs {
  if (!value || typeof value !== 'object') return OFF;
  const candidate = value as Record<string, unknown>;
  const scale = Number(candidate.fontScale);
  return {
    // Keep the previous one-step "large" preference when upgrading stored settings.
    fontScale: ([0, 1, 2, 3].includes(scale) ? scale : candidate.large === true ? 1 : 0) as Prefs['fontScale'],
    contrast: candidate.contrast === true,
    dark: candidate.dark === true,
    links: candidate.links === true,
    spacing: candidate.spacing === true,
    readableFont: candidate.readableFont === true,
    focus: candidate.focus === true,
    reduceMotion: candidate.reduceMotion === true,
  };
}

function apply(p: Prefs) {
  const c = document.documentElement.classList;
  c.toggle('a11y-font-1', p.fontScale === 1);
  c.toggle('a11y-font-2', p.fontScale === 2);
  c.toggle('a11y-font-3', p.fontScale === 3);
  c.toggle('a11y-contrast', p.contrast);
  c.toggle('a11y-dark', p.dark);
  c.toggle('a11y-links', p.links);
  c.toggle('a11y-spacing', p.spacing);
  c.toggle('a11y-readable-font', p.readableFont);
  c.toggle('a11y-focus', p.focus);
  c.toggle('a11y-reduce-motion', p.reduceMotion);
}

export default function AccessibilityToolbar({ statementHref, translate }: { statementHref?: string; translate?: (key: StorefrontMessageKey) => string }) {
  const t = translate ?? ((key: StorefrontMessageKey) => translateStorefront('he', key));
  const [open, setOpen] = useState(false);
  const [p, setP] = useState<Prefs>(OFF);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(KEY);
      if (stored) {
        const value = normalizePrefs(JSON.parse(stored));
        setP(value);
        apply(value);
      }
    } catch { /* storage unavailable or invalid data */ }
  }, []);

  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const update = (next: Prefs) => {
    setP(next);
    apply(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* preferences still apply for this page */ }
  };

  const toggle = (key: Exclude<keyof Prefs, 'fontScale'>, label: string) => (
    <button
      key={key}
      type="button"
      aria-pressed={p[key]}
      onClick={() => update({ ...p, [key]: !p[key] })}
      className={`min-h-11 w-full rounded-lg border px-3 py-2 text-start text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 ${p[key] ? 'border-primary bg-primary text-primary-fg' : 'border-ink/25 bg-surface text-ink'}`}
    >
      {label}: {p[key] ? t('a11yActive') : t('a11yInactive')}
    </button>
  );

  return (
    <div data-open={open ? 'true' : 'false'} className="storefront-accessibility-toolbar fixed bottom-24 end-0 z-50 sm:bottom-auto sm:end-0 sm:top-24">
      <button
        ref={triggerRef}
        type="button"
        data-accessibility-toolbar-trigger="true"
        aria-label={t('a11yOpen')}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls="a11y-panel"
        onClick={() => setOpen((value) => !value)}
        className={`flex h-12 min-h-12 min-w-0 items-center justify-center rounded-s-full rounded-e-none border border-e-0 border-ink/20 bg-surface p-1.5 text-ink shadow-md ring-1 ring-black/5 transition-[width] duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 ${open ? 'w-11' : 'w-7 hover:w-11 focus-visible:w-11'}`}
        style={{ color: 'var(--brand-primary)' }}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className="h-5 w-5 shrink-0">
          <circle cx="8" cy="8" r="7.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <g fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="7.1" cy="3.5" r="1.15" fill="currentColor" stroke="none" />
            <path d="M7 5.5l.7 4h3.4l1.5 2.7 1.2-.6M7.5 7.4h3M5.8 7.1a3.4 3.4 0 1 0 4.3 4.5" />
          </g>
        </svg>
      </button>
      {open && (
        <section
          id="a11y-panel"
          role="dialog"
          aria-modal="false"
          aria-labelledby="a11y-title"
          className="absolute bottom-14 end-0 flex max-h-[min(78dvh,38rem)] w-[min(20rem,calc(100vw-1.5rem))] min-w-0 flex-col overflow-hidden rounded-xl border border-ink/20 bg-surface text-ink shadow-xl sm:bottom-auto sm:top-14"
        >
          <div className="sticky top-0 z-10 flex shrink-0 items-center justify-between gap-2 border-b border-ink/10 bg-surface px-3 py-3">
            <h2 id="a11y-title" className="text-base font-bold">{t('a11yTitle')}</h2>
            <button ref={closeRef} type="button" onClick={() => { setOpen(false); triggerRef.current?.focus(); }} className="min-h-11 min-w-11 rounded-lg border border-ink/25 bg-surface px-3 text-sm font-semibold" >{t('a11yClose')}</button>
          </div>
          <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-3">
            <div className="space-y-2">
              <p className="text-sm font-semibold">{t('a11yTextSize')}</p>
              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                <button type="button" className="min-h-11 rounded-lg border border-ink/25 px-3 text-sm" onClick={() => update({ ...p, fontScale: Math.max(0, p.fontScale - 1) as Prefs['fontScale'] })} disabled={p.fontScale === 0} aria-label={`${t('a11yDecrease')} ${t('a11yFontMinus')}`}>{t('a11yFontMinus')}</button>
                <span className="min-w-16 text-center text-sm" aria-live="polite">{[t('a11yNormal'), t('a11yLarge'), t('a11yLarger'), t('a11yLargest')][p.fontScale]}</span>
                <button type="button" className="min-h-11 rounded-lg border border-ink/25 px-3 text-sm" onClick={() => update({ ...p, fontScale: Math.min(3, p.fontScale + 1) as Prefs['fontScale'] })} disabled={p.fontScale === 3} aria-label={`${t('a11yIncrease')} ${t('a11yFontPlus')}`}>{t('a11yFontPlus')}</button>
              </div>
            </div>
            <div className="space-y-2">
              {toggle('dark', t('a11yDark'))}
              {toggle('contrast', t('a11yContrast'))}
              {toggle('links', t('a11yLinks'))}
              {toggle('spacing', t('a11ySpacing'))}
              {toggle('readableFont', t('a11yFont'))}
              {toggle('focus', t('a11yFocus'))}
              {toggle('reduceMotion', t('a11yMotion'))}
            </div>
            <button type="button" onClick={() => update(OFF)} className="min-h-11 w-full rounded-lg border border-ink/25 px-3 py-2 text-start text-sm font-semibold">{t('a11yReset')}</button>
            {statementHref && <a href={statementHref} className="block min-h-11 px-1 pt-1 text-sm underline underline-offset-4">{t('a11yLegal')}</a>}
            <p className="text-xs leading-5 text-ink/70">{t('a11yDisclaimer')}</p>
          </div>
        </section>
      )}
    </div>
  );
}
