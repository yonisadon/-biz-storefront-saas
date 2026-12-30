'use client';

import { usePathname } from 'next/navigation';
import AccessibilityToolbar from '@/components/AccessibilityToolbar';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';

const ACCESSIBILITY_LABELS = {
  he: {
    a11yActive: 'פעיל', a11yInactive: 'לא פעיל', a11yOpen: 'פתיחת תפריט נגישות',
    a11yTitle: 'כלי נגישות', a11yCloseLabel: 'סגירת תפריט נגישות', a11yClose: 'סגירה',
    a11yTextSize: 'גודל טקסט', a11yDecrease: 'הקטנת טקסט', a11yFontMinus: 'א−',
    a11yNormal: 'רגיל', a11yLarge: 'גדול', a11yLarger: 'גדול יותר', a11yLargest: 'הגדול ביותר',
    a11yIncrease: 'הגדלת טקסט', a11yFontPlus: 'א+', a11yDark: 'תצוגה כהה', a11yContrast: 'ניגודיות גבוהה',
    a11yLinks: 'הדגשת קישורים', a11ySpacing: 'הגדלת רווח בין שורות', a11yFont: 'גופן קריא',
    a11yFocus: 'הדגשת מיקוד מקלדת', a11yMotion: 'הפחתת תנועה', a11yReset: 'איפוס הגדרות נגישות',
    a11yLegal: 'הצהרת נגישות', a11yDisclaimer: 'כלי הנגישות מסייעים להתאמת התצוגה. הם אינם מחליפים התאמות נגישות באתר עצמו.',
  },
  en: {
    a11yActive: 'On', a11yInactive: 'Off', a11yOpen: 'Open accessibility menu',
    a11yTitle: 'Accessibility tools', a11yCloseLabel: 'Close accessibility menu', a11yClose: 'Close',
    a11yTextSize: 'Text size', a11yDecrease: 'Decrease text size', a11yFontMinus: 'A−',
    a11yNormal: 'Normal', a11yLarge: 'Large', a11yLarger: 'Larger', a11yLargest: 'Largest',
    a11yIncrease: 'Increase text size', a11yFontPlus: 'A+', a11yDark: 'Dark appearance', a11yContrast: 'High contrast',
    a11yLinks: 'Highlight links', a11ySpacing: 'Increase line spacing', a11yFont: 'Readable font',
    a11yFocus: 'Highlight keyboard focus', a11yMotion: 'Reduce motion', a11yReset: 'Reset accessibility settings',
    a11yLegal: 'Accessibility statement', a11yDisclaimer: 'These tools help adjust the display. They do not replace accessibility improvements to the website itself.',
  },
  ru: {
    a11yActive: 'Включено', a11yInactive: 'Выключено', a11yOpen: 'Открыть меню специальных возможностей',
    a11yTitle: 'Настройки доступности', a11yCloseLabel: 'Закрыть меню специальных возможностей', a11yClose: 'Закрыть',
    a11yTextSize: 'Размер текста', a11yDecrease: 'Уменьшить текст', a11yFontMinus: 'А−',
    a11yNormal: 'Обычный', a11yLarge: 'Крупный', a11yLarger: 'Ещё крупнее', a11yLargest: 'Максимальный',
    a11yIncrease: 'Увеличить текст', a11yFontPlus: 'А+', a11yDark: 'Тёмный режим', a11yContrast: 'Высокая контрастность',
    a11yLinks: 'Выделять ссылки', a11ySpacing: 'Увеличить межстрочный интервал', a11yFont: 'Удобный для чтения шрифт',
    a11yFocus: 'Выделять фокус клавиатуры', a11yMotion: 'Уменьшить анимацию', a11yReset: 'Сбросить настройки доступности',
    a11yLegal: 'Заявление о доступности', a11yDisclaimer: 'Эти инструменты помогают настроить отображение. Они не заменяют меры доступности самого сайта.',
  },
} as const;

export default function GlobalAccessibilityToolbar({ isStorefrontHost = false }: { isStorefrontHost?: boolean }) {
  const pathname = usePathname();
  const { language } = usePlatformLanguage();
  // Customer storefronts render their tenant-themed toolbar inside the storefront root.
  // All platform, business-workspace and legal routes use this global toolbar.
  if (isStorefrontHost || pathname.startsWith('/biz/')) return null;
  const returnTo = pathname && !pathname.startsWith('/platform-legal')
    ? `?returnTo=${encodeURIComponent(pathname)}`
    : '';
  return (
    <AccessibilityToolbar
      statementHref={`/platform-legal${returnTo}#accessibility_statement`}
      translate={(key) => ACCESSIBILITY_LABELS[language][key as keyof typeof ACCESSIBILITY_LABELS.he]}
    />
  );
}
