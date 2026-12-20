'use client';

import { useCallback, useEffect, useState } from 'react';
import { mcallWithTimeout } from '@/lib/manageApi';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';

type ReviewResponse = { available?: boolean; reviews: Review[] };
type Review = {
  id: string; rating: number; display_name: string | null; body: string;
  is_hidden: boolean; created_at: string;
};

export default function ReviewsPanel({ token }: { token: string }) {
  const { language } = usePlatformLanguage();
  const he = language === 'he';
  const ru = language === 'ru';
  const [reviews, setReviews] = useState<Review[]>([]);
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await mcallWithTimeout<ReviewResponse>(token, 'reviews');
      setAvailable(result.available !== false);
      setReviews(result.reviews ?? []);
    } catch {
      setError(he ? 'לא ניתן לטעון את חוות הדעת.' : ru ? 'Не удалось загрузить отзывы.' : 'Could not load reviews.');
    } finally { setLoading(false); }
  }, [token, he, ru]);

  useEffect(() => { void load(); }, [load]);

  async function setHidden(review: Review, is_hidden: boolean) {
    setBusyId(review.id); setError('');
    try {
      await mcallWithTimeout(token, 'reviews/' + review.id, {
        method: 'PATCH', body: JSON.stringify({ is_hidden }),
      });
      setReviews(current => current.map(item => item.id === review.id ? { ...item, is_hidden } : item));
    } catch {
      setError(he ? 'לא ניתן לעדכן את חוות הדעת.' : ru ? 'Не удалось обновить отзыв.' : 'Could not update the review.');
    } finally { setBusyId(null); }
  }

  async function deleteAll() {\n    if (!window.confirm(he ? 'למחוק לצמיתות את כל חוות הדעת של העסק?' : ru ? 'Безвозвратно удалить все отзывы бизнеса?' : 'Permanently delete all business reviews?')) return;\n    setBusyId('all'); setError('');\n    try {\n      await mcallWithTimeout(token, 'reviews', { method: 'DELETE' });\n      setReviews([]);\n    } catch {\n      setError(he ? 'לא ניתן למחוק את כל חוות הדעת.' : ru ? 'Не удалось удалить все отзывы.' : 'Could not delete all reviews.');\n    } finally { setBusyId(null); }\n  }\n\n  async function deleteReview(review: Review) {
    if (!window.confirm(he ? 'למחוק את חוות הדעת לצמיתות?' : ru ? 'Удалить отзыв безвозвратно?' : 'Permanently delete this review?')) return;
    setBusyId(review.id); setError('');
    try {
      await mcallWithTimeout(token, 'reviews/' + review.id, { method: 'DELETE' });
      setReviews(current => current.filter(item => item.id !== review.id));
    } catch {
      setError(he ? 'לא ניתן למחוק את חוות הדעת.' : ru ? 'Не удалось удалить отзыв.' : 'Could not delete the review.');
    } finally { setBusyId(null); }
  }

  return <section className="rounded-2xl border border-ink/10 bg-white p-4 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-xl font-bold">{he ? 'חוות דעת לקוחות' : ru ? 'Отзывы клиентов' : 'Customer reviews'}</h2>
        <p className="mt-1 text-sm text-ink/60">{he ? 'אפשר להסתיר חוות דעת ולהחזיר אותן לפרסום. הסתרה אינה מוחקת את הרשומה.' : ru ? 'Отзывы можно скрывать и возвращать. Скрытие не удаляет запись.' : 'Hide reviews and restore them later. Hiding does not delete the record.'}</p></div>
      <div className="flex flex-wrap items-center gap-2">\n        {reviews.length > 0 && <button type="button" onClick={() => void deleteAll()} disabled={loading || busyId === 'all'} className="rounded-full border border-red-200 px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-50">{busyId === 'all' ? (he ? 'מוחק…' : ru ? 'Удаление…' : 'Deleting…') : (he ? 'מחיקת כל הביקורות' : ru ? 'Удалить все отзывы' : 'Delete all reviews')}</button>}\n        <button type="button" onClick={() => void load()} disabled={loading} className="rounded-full border border-ink/20 px-3 py-2 text-sm">{he ? 'רענון' : ru ? 'Обновить' : 'Refresh'}</button>\n      </div>
    </div>
    {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    {!loading && !available ? <p className="mt-4 text-sm text-ink/60">{he ? 'תכונת הביקורות תופעל לאחר עדכון מסד הנתונים.' : ru ? 'Отзывы станут доступны после обновления базы данных.' : 'Reviews will be available after the tenant database migration.'}</p>
      : loading ? <p className="mt-4 text-sm text-ink/60">{he ? 'טוען…' : ru ? 'Загрузка…' : 'Loading…'}</p>
      : !reviews.length ? <p className="mt-4 text-sm text-ink/60">{he ? 'עדיין לא התקבלו חוות דעת.' : ru ? 'Отзывов пока нет.' : 'No reviews yet.'}</p>
      : <div className="mt-4 divide-y divide-ink/10">
        {reviews.map(review => <article key={review.id} className="py-4 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><p className="font-semibold">{review.display_name?.trim() || (he ? 'לקוח/ה' : ru ? 'Клиент' : 'Customer')}</p>
              <p className="text-sm text-amber-500" aria-label={review.rating + ' / 5'}>{'★'.repeat(review.rating)}{'☆'.repeat(5-review.rating)}</p></div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className={review.is_hidden ? 'text-amber-800' : 'text-emerald-800'}>{review.is_hidden ? (he ? 'מוסתרת' : ru ? 'Скрыт' : 'Hidden') : (he ? 'מוצגת' : ru ? 'Опубликован' : 'Public')}</span>
              {review.report_count > 0 && <span className="rounded-full bg-amber-50 px-2 py-1 text-amber-900">{review.report_count} {he ? 'דיווחים' : ru ? 'жалоб' : 'reports'}</span>}
            </div>
          </div>
          {review.body && <p dir="auto" className="mt-2 whitespace-pre-wrap text-sm leading-6 text-ink/80">{review.body}</p>}
          <p className="mt-2 text-xs text-ink/50">{new Date(review.created_at).toLocaleString(he ? 'he-IL' : ru ? 'ru-RU' : 'en-US')}</p>
          <button type="button" disabled={busyId === review.id} onClick={() => void setHidden(review, !review.is_hidden)} className="mt-3 min-h-9 rounded-full border border-ink/20 px-3 py-1.5 text-xs font-semibold disabled:opacity-50">
            {busyId === review.id ? (he ? 'שומר…' : ru ? 'Сохранение…' : 'Saving…') : review.is_hidden ? (he ? 'החזרה לפרסום' : ru ? 'Вернуть публикацию' : 'Restore') : (he ? 'הסתרת חוות הדעת' : ru ? 'Скрыть отзыв' : 'Hide review')}
          </button>
          <button type="button" disabled={busyId === review.id} onClick={() => void deleteReview(review)} className="ms-2 mt-3 min-h-9 rounded-full border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 disabled:opacity-50">{he ? 'מחיקה' : ru ? 'Удалить' : 'Delete'}</button>
        </article>)}
      </div>}
  </section>;
}
