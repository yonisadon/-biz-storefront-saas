'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { PlatformLanguageSwitcher, usePlatformLanguage } from '@/components/PlatformLanguageProvider';

import { resolvePlatformMarketingContent, type PlatformMarketingContent } from '@/lib/platformMarketingLocalization';

type MarketingContent = PlatformMarketingContent;
type ContactDetails = { email: string | null; phone: string | null };

const DEFAULT_CONTENT: MarketingContent = {
  defaultLanguage: 'he',
  heroEyebrow: 'העסק שלך. פשוט יותר.',
  heroTitle: 'כל מה שהעסק שלך צריך, במקום אחד.',
  heroDescription: 'אתר עסקי להצגת השירותים והמוצרים שלך, יחד עם כלים פשוטים לניהול פניות ותורים.',
  announcementEnabled: false, announcementTitle: '', announcementBody: '', announcements: [],
  heroImageUrl: null, heroImageUrls: [], screenshotUrls: [], demoBusinessEnabled: false, demoBusinessSlug: null,
  demoBusinessTitle: '', demoBusinessDescription: '',
};

export default function PlatformMarketingPage() {
  const { t, language } = usePlatformLanguage();
  const [content, setContent] = useState<MarketingContent>(DEFAULT_CONTENT);
  const [marketingLoaded, setMarketingLoaded] = useState(false);
  const [contact, setContact] = useState<ContactDetails>({ email: null, phone: null });
  const [activeAnnouncementIndex, setActiveAnnouncementIndex] = useState(0);
  const [announcementPaused, setAnnouncementPaused] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [activeHeroImageIndex, setActiveHeroImageIndex] = useState(0);
  const heroCarouselRef = useRef<HTMLDivElement>(null);

  function scrollHeroTo(index: number) {
    const track = heroCarouselRef.current;
    const slide = track?.children.item(index) as HTMLElement | null;
    if (!track || !slide) return;
    setActiveHeroImageIndex(index);
    track.scrollTo({ left: slide.offsetLeft, behavior: 'smooth' });
  }

  useEffect(() => {
    if (!lightboxImage) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLightboxImage(null);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [lightboxImage]);
  const { announcements, localizedContent } = resolvePlatformMarketingContent(content, language);
  // If the public content API is unavailable, use the localized built-in copy
  // instead of leaking the Hebrew source text into an English/Russian page.
  const pageContent = marketingLoaded ? localizedContent : {
    ...localizedContent,
    heroEyebrow: t('heroEyebrow'),
    heroTitle: t('heroTitle'),
    heroDescription: t('heroDescription'),
  };

  useEffect(() => {
    setActiveAnnouncementIndex(current => Math.min(current, Math.max(0, announcements.length - 1)));
  }, [announcements.length]);

  useEffect(() => {
    if (announcements.length < 2 || announcementPaused || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => setActiveAnnouncementIndex(current => (current + 1) % announcements.length), 7000);
    return () => window.clearInterval(timer);
  }, [announcements.length, announcementPaused]);

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      fetch('/api/platform-content/marketing', { cache: 'no-store' }).then(response => response.ok ? response.json() : null),
      fetch('/api/platform-content/contact', { cache: 'no-store' }).then(response => response.ok ? response.json() : null),
    ]).then(([marketingResult, contactResult]) => {
      if (!active) return;
      const marketingData = marketingResult.status === 'fulfilled' ? marketingResult.value : null;
      const contactData = contactResult.status === 'fulfilled' ? contactResult.value : null;
      if (marketingData?.content) {
        setContent({ ...DEFAULT_CONTENT, ...marketingData.content });
        setMarketingLoaded(true);
      }
      if (contactData) setContact({ email: contactData.email ?? null, phone: contactData.phone ?? null });
    });
    return () => { active = false; };
  }, []);

  const whatsappHref = contact.phone ? 'https://wa.me/' + contact.phone.replace(/\D/g, '') : null;

  return (
    <main className="btime-marketing" dir={language === 'he' ? 'rtl' : 'ltr'}>
      <header className="bm-header">
        <div className="bm-header-inner">
          <Link href="/" className="bm-brand" aria-label={t('homeLabel')}>
            <span className="bm-brand-mark" aria-hidden="true">B</span><span>BTime</span>
          </Link>
          <nav className="bm-nav" aria-label={t('navBenefits')}>
            <a href="#hero">{t('homeLabel')}</a><a href="#quick-points">{t('navBenefits')}</a><a href="#contact">{t('navContact')}</a>
          </nav>
          <Link href="/login" className="bm-login">{t('login')}</Link>
          <PlatformLanguageSwitcher className="bm-language-switcher" />
        </div>
      </header>

      {announcements.length > 0 && <aside className="bm-announcement" role="region" aria-label={t('announcementsLabel')}
        onMouseEnter={() => setAnnouncementPaused(true)} onMouseLeave={() => setAnnouncementPaused(false)}
        onFocus={() => setAnnouncementPaused(true)} onBlur={() => setAnnouncementPaused(false)}>
        <strong>{announcements[activeAnnouncementIndex]?.title || t('announcement')}</strong>
        <span>{announcements[activeAnnouncementIndex]?.body}</span>
        {announcements.length > 1 && <div className="bm-announcement-controls">
          <button type="button" aria-label={t('previous')} onClick={() => setActiveAnnouncementIndex(current => (current - 1 + announcements.length) % announcements.length)}>‹</button>
          <span aria-hidden="true">{activeAnnouncementIndex + 1}/{announcements.length}</span>
          <button type="button" aria-label={t('next')} onClick={() => setActiveAnnouncementIndex(current => (current + 1) % announcements.length)}>›</button>
        </div>}
      </aside>}

      <section className="bm-hero" id="hero">
        <div className="bm-hero-inner">
          <div className="bm-hero-copy">
            <p className="bm-eyebrow">{pageContent.heroEyebrow}</p>
            <h1>{pageContent.heroTitle}</h1>
            <p className="bm-hero-lead">{pageContent.heroDescription}</p>
            <div className="bm-hero-actions">
              <Link href="/register" className="bm-button">{language === 'he' ? 'פתיחת עסק' : t('openAccount')} <span aria-hidden="true">{language === 'he' ? '←' : '→'}</span></Link>
              {content.demoBusinessEnabled && content.demoBusinessSlug
                ? <Link href={'/biz/' + content.demoBusinessSlug} target="_blank" rel="noreferrer" className="bm-hero-secondary-link">{language === 'he' ? 'לצפייה באתר לדוגמה' : t('viewSite')} ↗</Link>
                : <a href="#contact" className="bm-hero-secondary-link">{language === 'he' ? 'יש לכם שאלות? דברו איתנו' : t('navContact')}</a>}
            </div>
          </div>
          <div className="bm-hero-visual">
            {(content.heroImageUrls?.length ? content.heroImageUrls : content.heroImageUrl ? [content.heroImageUrl] : []).length > 0 ? (() => {
              const heroImages = content.heroImageUrls?.length ? content.heroImageUrls : content.heroImageUrl ? [content.heroImageUrl] : [];
              const safeIndex = activeHeroImageIndex % heroImages.length;
              return <div className="bm-hero-carousel">
                <div
                  className="bm-hero-carousel-track"
                  ref={heroCarouselRef}
                  dir="ltr"
                  onScroll={event => {
                    const track = event.currentTarget;
                    const slides = Array.from(track.children) as HTMLElement[];
                    if (!slides.length) return;
                    let closestIndex = 0;
                    let closestDistance = Number.POSITIVE_INFINITY;
                    slides.forEach((slide, index) => {
                      const distance = Math.abs(slide.offsetLeft - track.scrollLeft);
                      if (distance < closestDistance) {
                        closestDistance = distance;
                        closestIndex = index;
                      }
                    });
                    setActiveHeroImageIndex(closestIndex);
                  }}
                  aria-label={t('galleryLabel')}
                >
                  {heroImages.map((image, index) => (
                    <button
                      key={image}
                      type="button"
                      className="bm-hero-carousel-slide"
                      onClick={() => setLightboxImage(image)}
                      aria-label={language === 'he' ? 'הגדלת תמונה ' + (index + 1) : String(index + 1) + ' / ' + heroImages.length}
                    >
                      <Image src={image} alt={t('heroAlt')} width={900} height={650} priority={index === 0} sizes="(max-width: 700px) 88vw, 48vw" unoptimized />
                    </button>
                  ))}
                </div>
                {heroImages.length > 1 && <>
                  <p className="bm-hero-gallery-hint">{language === 'he' ? 'החליקו או גללו כדי לראות תמונות נוספות' : 'Swipe or scroll to see more images'}</p>
                  <div className="bm-hero-carousel-controls" aria-label={t('galleryLabel')}>
                    <button type="button" onClick={() => scrollHeroTo((activeHeroImageIndex - 1 + heroImages.length) % heroImages.length)} aria-label={t('previous')}>{language === 'he' ? '›' : '‹'}</button>
                    <span className="bm-hero-counter">{activeHeroImageIndex + 1} / {heroImages.length}</span>
                    <div className="bm-hero-dots" dir="ltr">{heroImages.map((_, index) => <button key={index} type="button" className={index === activeHeroImageIndex ? 'bm-hero-dot active' : 'bm-hero-dot'} aria-label={String(index + 1) + ' / ' + heroImages.length} aria-current={index === activeHeroImageIndex ? 'true' : undefined} onClick={() => scrollHeroTo(index)} />)}</div>
                    <button type="button" onClick={() => scrollHeroTo((activeHeroImageIndex + 1) % heroImages.length)} aria-label={t('next')}>{language === 'he' ? '‹' : '›'}</button>
                  </div>
                </>}
              </div>;
            })() : <div className="bm-hero-placeholder" aria-hidden="true"><span>BTime</span><b>{t('demoSite')}</b><i /><i /><i /></div>}
          </div>
        </div>
      </section>

      <section className="bm-quick-points" id="quick-points" aria-label={t('benefits')}>
        <span>{t('ownSite')}</span><i /><span>{t('productsServices')}</span><i /><span>{t('inquiriesAppointments')}</span><i /><span>{t('mobileManagement')}</span>
      </section>

      <section className="bm-features" aria-labelledby="bm-features-title">
        <div className="bm-features-heading"><p className="bm-eyebrow">{t('benefits')}</p><h2 id="bm-features-title">{t('featuresTitle')}</h2></div>
        <div className="bm-features-grid">
          <article><span className="bm-feature-number">01</span><h3>{t('featureAppointmentsTitle')}</h3><p>{t('featureAppointmentsDescription')}</p></article>
          <article><span className="bm-feature-number">02</span><h3>{t('featureInquiriesTitle')}</h3><p>{t('featureInquiriesDescription')}</p></article>
          <article><span className="bm-feature-number">03</span><h3>{t('featureCatalogTitle')}</h3><p>{t('featureCatalogDescription')}</p></article>
          <article><span className="bm-feature-number">04</span><h3>{t('featureMobileTitle')}</h3><p>{t('featureMobileDescription')}</p></article>
        </div>
      </section>

      {content.demoBusinessEnabled && content.demoBusinessSlug && <section className="bm-demo">
        <div><p className="bm-eyebrow">{t('demoEyebrow')}</p><h2>{pageContent.demoBusinessTitle || t('demoFallback')}</h2>
          {pageContent.demoBusinessDescription && <p>{pageContent.demoBusinessDescription}</p>}</div>
        <Link href={'/biz/' + content.demoBusinessSlug} target="_blank" rel="noreferrer" className="bm-text-link">{t('viewSite')} <span aria-hidden="true">↗</span></Link>
      </section>}

      {lightboxImage && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 p-4" role="dialog" aria-modal="true" aria-label={t('galleryLabel')} onClick={() => setLightboxImage(null)}>
        <button type="button" className="absolute end-4 top-4 z-10 rounded-full bg-white px-4 py-2 text-lg font-bold text-black shadow" onClick={() => setLightboxImage(null)} aria-label="Close">×</button>
        <div className="flex max-h-[90vh] max-w-[95vw] items-center justify-center" onClick={event => event.stopPropagation()}>
          <Image src={lightboxImage} alt={t('galleryLabel')} width={1800} height={1400} className="max-h-[88vh] w-auto max-w-[95vw] object-contain" unoptimized />
        </div>
      </div>}

      <footer className="bm-footer" id="contact">
        <div className="bm-footer-brand"><Link href="/" className="bm-brand"><span className="bm-brand-mark" aria-hidden="true">B</span><span>BTime</span></Link>
          <p>{t('footerText')}</p></div>
        <div className="bm-contact-links">
          {whatsappHref && <a href={whatsappHref} target="_blank" rel="noreferrer" className="bm-contact-link">WhatsApp</a>}
          {contact.email && <a href={'mailto:' + contact.email} className="bm-contact-link">{t('sendEmail')}</a>}
          <Link href="/platform-legal?returnTo=%2F" className="bm-contact-legal">{t('legal')}</Link>
        </div>
      </footer>
    </main>
  );
}
