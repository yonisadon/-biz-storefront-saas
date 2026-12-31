'use client';

import { useCallback, useEffect, useState } from 'react';
import { mcallWithTimeout, mupload, uploadErrorText } from '@/lib/manageApi';
import { ACCEPT, prepareImage } from '@/lib/prepareImage';
import type { MGalleryImage, ManageBusiness } from '@/lib/types';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';
import BTimeFeedbackToast from '@/components/BTimeFeedbackToast';

const MAX = 7;
const btn = 'rounded-full bg-white px-3 py-1.5 text-sm ring-1 ring-gray-300 disabled:opacity-40';

export default function GalleryPanel({ token }: { token: string }) {
  const { t, language } = usePlatformLanguage();
  const [items, setItems] = useState<MGalleryImage[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [heroId, setHeroId] = useState<string | null>(null);
  const [iconId, setIconId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [images, biz] = await Promise.all([
        mcallWithTimeout<MGalleryImage[]>(token, 'gallery'),
        mcallWithTimeout<ManageBusiness>(token, 'business'),
      ]);
      setItems(images);
      setHeroId(biz.config?.branding?.hero_gallery_image_id ?? null);
      setIconId(biz.config?.branding?.icon_gallery_image_id ?? null);
    } catch { setMsg(t('galleryLoadFailed')); }
  }, [token, t]);
  useEffect(() => { load(); }, [load]);

  const remaining = MAX - (items?.length ?? 0);

  async function onFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;
    const batch = files.slice(0, Math.max(0, remaining));
    const notes: string[] = [];
    if (files.length > batch.length) notes.push(`${files.length - batch.length} ${t('filesNotUploaded')} ${MAX} ${t('galleryLimit')}`);

    for (let i = 0; i < batch.length; i++) {
      setProgress(`${t('uploading')} ${i + 1} ${t('of')} ${batch.length}…`);
      try {
        const blob = await prepareImage(batch[i]);
        const item = await mupload<MGalleryImage>(token, 'gallery', blob, batch[i].name);
        setItems((cur) => [...(cur ?? []), item]);
        if (i === 0 && (items ?? []).length === 0 && !heroId) {
          await setHero(item);
        }
      } catch (err) {
        notes.push(`${batch[i].name}: ${uploadErrorText(err)}`);
      }
    }
    setProgress(null);
    setMsg(notes.length ? notes.join('\n') : null);
  }

  async function move(i: number, dir: -1 | 1) {
    if (!items) return;
    const j = i + dir;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j], next[i]];
    setItems(next);
    try {
      await mcallWithTimeout(token, 'gallery/order', { method: 'PUT', body: JSON.stringify({ ids: next.map((x) => x.id) }) });
    } catch { setMsg(t('orderUpdateFailed')); load(); }
  }

  async function remove(img: MGalleryImage) {
    if (!confirm(t('deleteImageConfirm'))) return;
    try {
      await mcallWithTimeout(token, `gallery/${img.id}`, { method: 'DELETE' });
      const nextItems = (items ?? []).filter((x) => x.id !== img.id);
      setItems(nextItems);

      const heroDeleted = heroId === img.id;
      const iconDeleted = iconId === img.id;
      if (heroDeleted || iconDeleted) {
        const nextHeroId = heroDeleted ? nextItems[0]?.id ?? null : heroId;
        const nextIconId = iconDeleted ? null : iconId;
        setHeroId(nextHeroId);
        setIconId(nextIconId);
        try {
          const biz = await mcallWithTimeout<ManageBusiness>(token, 'business');
          const branding = { ...(biz.config?.branding ?? {}) };
          if (heroDeleted) {
            if (nextHeroId) branding.hero_gallery_image_id = nextHeroId;
            else delete branding.hero_gallery_image_id;
          }
          if (iconDeleted) delete branding.icon_gallery_image_id;
          await mcallWithTimeout<ManageBusiness>(token, 'business', {
            method: 'PATCH',
            body: JSON.stringify({ config: { branding } }),
          });
        } catch {
          // The gallery deletion succeeded, but the selected-image preference could not be saved.
          setMsg(t('saveFailed'));
        }
      }
    } catch { setMsg(t('deleteFailed')); }
  }

  async function setHero(img: MGalleryImage) {
    try {
      const biz = await mcallWithTimeout<ManageBusiness>(token, 'business');
      await mcallWithTimeout<ManageBusiness>(token, 'business', { method: 'PATCH', body: JSON.stringify({ config: { branding: { ...(biz.config?.branding ?? {}), hero_gallery_image_id: img.id } } }) });
      setHeroId(img.id);
      setMsg(t('heroImageSaved'));
    } catch { setMsg(t('saveFailed')); }
  }

  async function setIcon(img: MGalleryImage) {
    try {
      const biz = await mcallWithTimeout<ManageBusiness>(token, 'business');
      await mcallWithTimeout<ManageBusiness>(token, 'business', { method: 'PATCH', body: JSON.stringify({ config: { branding: { ...(biz.config?.branding ?? {}), icon_gallery_image_id: img.id } } }) });
      setIconId(img.id);
      setMsg(t('pwaIconSaved'));
    } catch { setMsg(t('saveFailed')); }
  }

  async function saveAlt(img: MGalleryImage, value: string) {
    const v = value.trim();
    if (v === (img.alt_text ?? '')) return;
    try {
      await mcallWithTimeout(token, `gallery/${img.id}`, { method: 'PATCH', body: JSON.stringify({ alt_text: v || null }) });
      setItems((cur) => cur?.map((x) => (x.id === img.id ? { ...x, alt_text: v || null } : x)) ?? null);
    } catch { setMsg(t('saveFailed')); }
  }

  return (
    <section aria-label={t('galleryTitle')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">{t('galleryTitle')} <span className="text-sm font-normal text-gray-500">({items?.length ?? 0}/{MAX})</span></h2>
        <label className={`rounded-full px-4 py-2 text-sm font-semibold text-white ${remaining > 0 && !progress ? 'cursor-pointer bg-gray-900' : 'bg-gray-400'}`}>
          + {t('uploadImages')}
          <input type="file" accept={ACCEPT} multiple className="sr-only" disabled={remaining <= 0 || !!progress} onChange={onFiles} />
        </label>
      </div>
      <p className="mt-1 text-xs text-gray-500">{MAX} {t('galleryLimit')}</p>

      {progress && <p role="status" className="mt-3 text-sm text-gray-600">{progress}</p>}
      {msg && <BTimeFeedbackToast message={msg} variant="error" dismissLabel={language === 'he' ? 'סגירת הודעה' : language === 'ru' ? 'Закрыть сообщение' : 'Dismiss message'} onDismiss={() => setMsg(null)} />}
      {items === null && !msg && <p className="mt-4 text-sm text-gray-500">{t('loading')}</p>}
      {items?.length === 0 && (
        <p className="mt-4 rounded-xl border border-dashed border-gray-300 bg-white p-6 text-center text-sm text-gray-500">{t('noGallery')}</p>
      )}

      <ul className="mt-3 grid gap-3 sm:grid-cols-2">
        {items?.map((img, i) => (
          <li key={img.id} className="overflow-hidden rounded-xl border border-gray-200 bg-white">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={img.url} alt={img.alt_text ?? ''} loading="lazy" decoding="async" className="aspect-[4/3] w-full object-cover" />
            <div className="space-y-2 p-3">
              <label className="block text-xs font-medium text-gray-600">{t('altText')}
                <input defaultValue={img.alt_text ?? ''} maxLength={200}
                  onBlur={(e) => saveAlt(img, e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-2 py-1.5 text-sm" />
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm text-gray-500">#{i + 1}{heroId === img.id ? " · " + t("mainImage") : ""}{iconId === img.id ? " · " + t("pwaIcon") : ""}</span>
                <button type="button" className={btn} onClick={() => setHero(img)} disabled={heroId === img.id}>{t('setHero')}</button>
                <button type="button" className={btn} onClick={() => setIcon(img)} disabled={iconId === img.id}>{t('setAppIcon')}</button>
                <button type="button" className={btn} onClick={() => move(i, -1)} disabled={i === 0}>{t('moveUp')}</button>
                <button type="button" className={btn} onClick={() => move(i, 1)} disabled={i === items.length - 1}>{t('moveDown')}</button>
                <button type="button" className={`${btn} text-red-700`} onClick={() => remove(img)}>{t('delete')}</button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}