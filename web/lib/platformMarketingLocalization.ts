export type PlatformMarketingLanguage = 'he' | 'en' | 'ru';

export type PlatformMarketingTranslation = {
  heroEyebrow?: string;
  heroTitle?: string;
  heroDescription?: string;
  announcements?: Array<{ title?: string; body?: string }>;
  demoBusinessTitle?: string;
  demoBusinessDescription?: string;
};

export type PlatformMarketingContent = {
  defaultLanguage?: PlatformMarketingLanguage;
  heroEyebrow: string;
  heroTitle: string;
  heroDescription: string;
  announcementEnabled: boolean;
  announcementTitle: string;
  announcementBody: string;
  announcements: Array<{ title: string; body: string }>;
  heroImageUrl: string | null;
  heroImageUrls?: string[];
  screenshotUrls: string[];
  demoBusinessEnabled: boolean;
  demoBusinessSlug: string | null;
  demoBusinessTitle: string;
  demoBusinessDescription: string;
  translations?: Partial<Record<PlatformMarketingLanguage, PlatformMarketingTranslation>>;
};

export function resolvePlatformMarketingContent(content: PlatformMarketingContent, language: PlatformMarketingLanguage) {
  const sourceAnnouncements = content.announcementEnabled
    ? (content.announcements?.length ? content.announcements : content.announcementBody
      ? [{ title: content.announcementTitle, body: content.announcementBody }] : [])
    : [];
  const requestedTranslation = content.translations?.[language];
  const defaultTranslation = content.translations?.[content.defaultLanguage ?? 'he'];
  const localizedValue = (requested: string | undefined, fallback: string | undefined, source: string) =>
    requested?.trim() || fallback?.trim() || source;

  const announcements = sourceAnnouncements.map((item, index) => ({
    title: localizedValue(
      requestedTranslation?.announcements?.[index]?.title,
      defaultTranslation?.announcements?.[index]?.title,
      item.title,
    ),
    body: localizedValue(
      requestedTranslation?.announcements?.[index]?.body,
      defaultTranslation?.announcements?.[index]?.body,
      item.body,
    ),
  }));

  const localizedContent = {
    ...content,
    heroEyebrow: localizedValue(requestedTranslation?.heroEyebrow, defaultTranslation?.heroEyebrow, content.heroEyebrow),
    heroTitle: localizedValue(requestedTranslation?.heroTitle, defaultTranslation?.heroTitle, content.heroTitle),
    heroDescription: localizedValue(requestedTranslation?.heroDescription, defaultTranslation?.heroDescription, content.heroDescription),
    demoBusinessTitle: localizedValue(requestedTranslation?.demoBusinessTitle, defaultTranslation?.demoBusinessTitle, content.demoBusinessTitle),
    demoBusinessDescription: localizedValue(requestedTranslation?.demoBusinessDescription, defaultTranslation?.demoBusinessDescription, content.demoBusinessDescription),
  };

  return { announcements, localizedContent };
}
