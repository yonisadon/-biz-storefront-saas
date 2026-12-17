'use client';

import { useState, type FormEvent } from 'react';
import { useStorefrontLanguage } from '@/components/StorefrontLanguageProvider';

type Review = { id: string; rating: number; display_name: string | null; body: string; created_at: string };
type ReviewSummary = { count: number; average_rating: number; items: Review[] };

export default function StorefrontReviews({ apiBase, initial }: { apiBase: string; initial: ReviewSummary }) {
  const { language } = useStorefrontLanguage();
  const copy = language === 'he' ? {
    title: 'חוות דעת של לקוחות', add: 'כתיבת חוות דעת', first: 'כתיבת חוות הדעת הראשונה',
    rating: 'דירוג', name: 'שם לתצוגה (לא חובה)', body: 'מה תרצו לשתף? (עד 500 תווים)',
    submit: 'שליחת חוות דעת', cancel: 'ביטול', sending: 'שולחים…', anonymous: 'לקוח/ה',
    report: 'דיווח', reported: 'הדיווח התקבל', reportFailed: 'לא ניתן לשלוח דיווח כרגע.',
    sent: 'תודה! חוות הדעת נשלחה ומופיעה בעמוד.', failed: 'לא הצלחנו לשלוח. נסו שוב.',
    count: 'חוות דעת', stars: 'כוכבים', reportConfirm: 'לדווח על חוות הדעת הזו?',
  } : language === 'ru' ? {
    title: 'Отзывы клиентов', add: 'Оставить отзыв', first: 'Оставить первый отзыв',
    rating: 'Оценка', name: 'Имя для отображения (необязательно)', body: 'Ваш отзыв (до 500 символов)',
    submit: 'Отправить отзыв', cancel: 'Отмена', sending: 'Отправка…', anonymous: 'Клиент',
    report: 'Пожаловаться', reported: 'Жалоба отправлена', reportFailed: 'Не удалось отправить жалобу.',
    sent: 'Спасибо! Отзыв отправлен и опубликован.', failed: 'Не удалось отправить отзыв. Попробуйте снова.',
    count: 'отзывов', stars: 'звёзд', reportConfirm: 'Пожаловаться на этот отзыв?',
  } : {
    title: 'Customer reviews', add: 'Write a review', first: 'Write the first review',
    rating: 'Rating', name: 'Display name (optional)', body: 'Your review (up to 500 characters)',
    submit: 'Submit review', cancel: 'Cancel', sending: 'Submitting…', anonymous: 'Customer',
    report: 'Report', reported: 'Report received', reportFailed: 'Could not submit the report.',
    sent: 'Thank you! Your review has been published.', failed: 'Could not submit the review. Please try again.',
    count: 'reviews', stars: 'stars', reportConfirm: 'Report this review?',
  };
  const [items, setItems] = useState(initial.items);
  const [count, setCount] = useState(initial.count);
  const [average, setAverage] = useState(initial.average_rating);
  const [formOpen, setFormOpen] = useState(false);
  const [rating, setRating] = useState(5);
  const [displayName, setDisplayName] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [reported, setReported] = useState<string[]>([]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      const response = await fetch(apiBase + '/reviews', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rating, display_name: displayName, body }),
        cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.review) throw new Error('review_submit_failed');
      const review = data.review as Review;
      setAverage((average * count + review.rating) / (count + 1));
      setCount(count + 1);
      setItems(current => [review, ...current].slice(0, 10));
      setDisplayName(''); setBody(''); setRating(5); setFormOpen(false);
      setMessage(copy.sent);
    } catch {
      setMessage(copy.failed);
    } finally { setBusy(false); }
  }

  async function report(reviewId: string) {
    if (!window.confirm(copy.reportConfirm)) return;
    try {
      const response = await fetch(apiBase + '/reviews/' + reviewId + '/report', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'inappropriate' }), cache: 'no-store',
      });
      if (!response.ok) throw new Error('review_report_failed');
      setReported(current => [...current, reviewId]);
    } catch {
      setMessage(copy.reportFailed);
    }
  }

  return (
    <section className="mt-5 rounded-[1.5rem] border border-ink/10 bg-white p-4 sm:p-6" aria-labelledby="customer-reviews-title">
      {count > 0 ? <>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="customer-reviews-title" className="text-xl font-bold">{copy.title}</h2>
            <p className="mt-1 text-sm text-ink/65" aria-label={average.toFixed(1) + ' ' + copy.stars}>
              <span className="text-amber-500" aria-hidden="true">{'★'.repeat(Math.round(average))}{'☆'.repeat(5 - Math.round(average))}</span>
              {' '}{average.toFixed(1)} · {count} {copy.count}
            </p>
          </div>
          <button type="button" onClick={() => setFormOpen(value => !value)} className="min-h-10 rounded-full border border-primary/30 px-4 py-2 text-sm font-semibold text-primary">{copy.add}</button>
        </div>
        <div className="mt-4 divide-y divide-ink/10">
          {items.map(review => <article key={review.id} className="py-4 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">{review.display_name?.trim() || copy.anonymous}</p>
              <span className="text-xs text-ink/55">{new Date(review.created_at).toLocaleDateString(language === 'he' ? 'he-IL' : language === 'ru' ? 'ru-RU' : 'en-US')}</span>
            </div>
            <p className="mt-1 text-sm text-amber-500" aria-label={review.rating + ' ' + copy.stars}>{'★'.repeat(review.rating)}{'☆'.repeat(5 - review.rating)}</p>
            {review.body && <p dir="auto" className="mt-2 whitespace-pre-wrap text-sm leading-6 text-ink/80">{review.body}</p>}
            <div className="mt-2 text-end"><button type="button" disabled={reported.includes(review.id)} onClick={() => void report(review.id)} className="text-xs text-ink/50 underline underline-offset-2 disabled:no-underline">{reported.includes(review.id) ? copy.reported : copy.report}</button></div>
          </article>)}
        </div>
      </> : <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-ink/70">{copy.title}</span>
        <button type="button" onClick={() => setFormOpen(value => !value)} className="min-h-10 rounded-full border border-primary/30 px-4 py-2 text-sm font-semibold text-primary">{copy.first}</button>
      </div>}
      {formOpen && <form onSubmit={submit} className="mt-4 grid gap-3 rounded-xl bg-surface p-4">
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">{copy.rating}</legend>
          <div className="flex gap-1" role="group" aria-label={copy.rating}>
            {[1,2,3,4,5].map(value => <button key={value} type="button" aria-pressed={rating === value} aria-label={value + ' ' + copy.stars} onClick={() => setRating(value)} className={'min-h-10 min-w-10 rounded-lg text-xl ' + (value <= rating ? 'text-amber-500' : 'text-ink/25')}>★</button>)}
          </div>
        </fieldset>
        <label className="grid gap-1 text-sm">{copy.name}<input value={displayName} onChange={event => setDisplayName(event.target.value)} maxLength={80} className="min-h-10 rounded-lg border border-ink/15 bg-white px-3" /></label>
        <label className="grid gap-1 text-sm">{copy.body}<textarea value={body} onChange={event => setBody(event.target.value)} maxLength={500} rows={4} className="rounded-lg border border-ink/15 bg-white p-3" /></label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className="min-h-10 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-fg disabled:opacity-50">{busy ? copy.sending : copy.submit}</button>
          <button type="button" onClick={() => setFormOpen(false)} disabled={busy} className="min-h-10 rounded-full border border-ink/20 px-4 py-2 text-sm">{copy.cancel}</button>
        </div>
      </form>}
      {message && <p role="status" className="mt-3 text-sm text-ink/70">{message}</p>}
    </section>
  );
}
