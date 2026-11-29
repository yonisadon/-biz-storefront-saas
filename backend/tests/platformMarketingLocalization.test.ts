import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolvePlatformMarketingContent, type PlatformMarketingContent } from '../../web/lib/platformMarketingLocalization';

function marketingContent(overrides: Partial<PlatformMarketingContent> = {}): PlatformMarketingContent {
  return {
    defaultLanguage: 'ru',
    heroEyebrow: 'מקור בעברית',
    heroTitle: 'כותרת מקורית בעברית',
    heroDescription: 'תיאור מקורי בעברית שאורכו מספק.',
    announcementEnabled: true,
    announcementTitle: 'עדכון בעברית',
    announcementBody: 'תוכן עדכון בעברית',
    announcements: [{ title: 'עדכון בעברית', body: 'תוכן עדכון בעברית' }],
    heroImageUrl: null,
    screenshotUrls: [],
    demoBusinessEnabled: true,
    demoBusinessSlug: 'demo-business',
    demoBusinessTitle: 'עסק לדוגמה',
    demoBusinessDescription: 'תיאור העסק בעברית',
    translations: {
      he: {
        heroEyebrow: 'מקור בעברית',
        heroTitle: 'כותרת מקורית בעברית',
        heroDescription: 'תיאור מקורי בעברית שאורכו מספק.',
        announcements: [{ title: 'עדכון בעברית', body: 'תוכן עדכון בעברית' }],
        demoBusinessTitle: 'עסק לדוגמה',
        demoBusinessDescription: 'תיאור העסק בעברית',
      },
      en: {
        heroEyebrow: 'Your business',
        heroTitle: 'Your business in one place',
        heroDescription: '',
        announcements: [{ title: 'News', body: '' }],
        demoBusinessTitle: '',
        demoBusinessDescription: '',
      },
      ru: {
        heroEyebrow: 'Ваш бизнес',
        heroTitle: 'Всё для вашего бизнеса',
        heroDescription: 'Сайт и инструменты для управления бизнесом.',
        announcements: [{ title: 'Новости', body: 'Новое обновление BTime' }],
        demoBusinessTitle: 'Пример бизнеса',
        demoBusinessDescription: 'Посмотрите пример сайта бизнеса.',
      },
    },
    ...overrides,
  };
}

test('uses a requested translation where present and the selected default for missing fields', () => {
  const result = resolvePlatformMarketingContent(marketingContent(), 'en');
  assert.equal(result.localizedContent.heroTitle, 'Your business in one place');
  assert.equal(result.localizedContent.heroDescription, 'Сайт и инструменты для управления бизнесом.');
  assert.equal(result.localizedContent.demoBusinessTitle, 'Пример бизнеса');
  assert.deepEqual(result.announcements, [{ title: 'News', body: 'Новое обновление BTime' }]);
});

test('uses the administrator-selected default language when the visitor language has no translation', () => {
  const result = resolvePlatformMarketingContent(marketingContent(), 'ru');
  assert.equal(result.localizedContent.heroTitle, 'Всё для вашего бизнеса');
  assert.equal(result.localizedContent.demoBusinessDescription, 'Посмотрите пример сайта бизнеса.');
});

test('keeps legacy Hebrew content as the default when no translations are stored', () => {
  const legacy = marketingContent({
    defaultLanguage: undefined,
    translations: undefined,
    heroTitle: 'Legacy Hebrew title',
    heroDescription: 'Legacy Hebrew description',
  });
  const result = resolvePlatformMarketingContent(legacy, 'en');
  assert.equal(result.localizedContent.heroTitle, 'Legacy Hebrew title');
  assert.equal(result.localizedContent.heroDescription, 'Legacy Hebrew description');
});

test('does not show announcements when the administrator disabled them', () => {
  const result = resolvePlatformMarketingContent(marketingContent({ announcementEnabled: false }), 'en');
  assert.deepEqual(result.announcements, []);
});
