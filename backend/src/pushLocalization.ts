export type PushLanguage = 'he' | 'en' | 'ru';
export type LocalizablePushEvent =
  | 'seller.appointment_created'
  | 'seller.waitlist_created'
  | 'seller.appointment_cancelled_by_customer'
  | 'customer.waitlist_scheduled'
  | 'customer.appointment_updated'
  | 'customer.appointment_cancelled';

const MESSAGES: Record<LocalizablePushEvent, Record<PushLanguage, string>> = {
  'seller.appointment_created': {
    he: 'נקבע תור חדש',
    en: 'A new appointment was booked',
    ru: 'Записана новая встреча',
  },
  'seller.waitlist_created': {
    he: 'לקוח הצטרף לרשימת המתנה',
    en: 'A customer joined the waitlist',
    ru: 'Клиент добавлен в список ожидания',
  },
  'seller.appointment_cancelled_by_customer': {
    he: 'לקוח ביטל תור',
    en: 'A customer cancelled an appointment',
    ru: 'Клиент отменил запись',
  },
  'customer.waitlist_scheduled': {
    he: 'יש עדכון לגבי רשימת ההמתנה שלך',
    en: 'There is an update to your waitlist request',
    ru: 'Есть обновление по вашему запросу в списке ожидания',
  },
  'customer.appointment_updated': {
    he: 'התור שלך עודכן',
    en: 'Your appointment was updated',
    ru: 'Ваша запись обновлена',
  },
  'customer.appointment_cancelled': {
    he: 'התור שלך בוטל',
    en: 'Your appointment was cancelled',
    ru: 'Ваша запись отменена',
  },
};

const isPushLanguage = (value: unknown): value is PushLanguage =>
  value === 'he' || value === 'en' || value === 'ru';

export function resolvePushNotification(
  eventType: string,
  language: unknown,
  fallback: { title?: unknown; body?: unknown; url?: unknown },
): { title: string; body: string; url: string } {
  const selectedLanguage = isPushLanguage(language) ? language : 'he';
  const message = Object.prototype.hasOwnProperty.call(MESSAGES, eventType)
    ? MESSAGES[eventType as LocalizablePushEvent][selectedLanguage]
    : null;
  return {
    title: typeof fallback.title === 'string' && fallback.title.trim() ? fallback.title.trim() : 'BTime',
    body: message ?? (typeof fallback.body === 'string' ? fallback.body : ''),
    url: typeof fallback.url === 'string' && fallback.url.startsWith('/') ? fallback.url : '/',
  };
}
