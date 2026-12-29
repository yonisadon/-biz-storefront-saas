'use client';

import BTimeFeedbackToast from '@/components/BTimeFeedbackToast';

import { useState } from 'react';
import { toLocalPhone } from '@/lib/format';
import { ApiError, mcallWithTimeout } from '@/lib/manageApi';
import type { ManageBusiness } from '@/lib/types';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';
import { BRAND_PALETTES } from '@/lib/palettes';

type StorefrontLanguage = 'he' | 'en' | 'ru';
function defaultWhatsAppIntro(language: StorefrontLanguage): string {
  return language === 'he' ? 'שלום, אשמח לקבל פרטים נוספים לגבי המוצרים או השירותים הבאים:'
    : language === 'ru' ? 'Здравствуйте, я хотел(а) бы получить дополнительную информацию о следующих товарах или услугах:'
    : 'Hello, I would like more information about the following products or services:';
}
function legacyWhatsAppIntro(flow: Record<string, unknown>): string {
  const legacy = typeof flow.whatsapp_message_template === 'string' ? flow.whatsapp_message_template : '';
  return legacy.split('{items}')[0]
    .replace(/\\n/g, '\n')
    .replace(/\{(?:customer_name|customer_phone|estimated_total|message)\}/g, '')
    .trim();
}
function initialWhatsAppIntro(flow: Record<string, unknown>, language: StorefrontLanguage): string {
  const configured = typeof flow.whatsapp_intro === 'string' ? flow.whatsapp_intro.trim() : '';
  return configured || legacyWhatsAppIntro(flow) || defaultWhatsAppIntro(language);
}
function hasCustomWhatsAppIntro(flow: Record<string, unknown>): boolean {
  return (typeof flow.whatsapp_intro === 'string' && Boolean(flow.whatsapp_intro.trim()))
    || Boolean(legacyWhatsAppIntro(flow));
}

function saveError(err: unknown, t: (key: import('@/lib/platformI18n').PlatformMessageKey) => string): string {
  if (err instanceof ApiError) {
    const msgs: string[] = (err.body?.issues ?? []).map((i) => i.message);
    if (msgs.includes('invalid_il_phone')) return t('invalidPhone');
    if (err.body?.error === 'constraint_violation')
      return t('constraintViolation');
    if (err.body?.error === 'invalid_config' || err.body?.error === 'invalid_contact_options') {
      // Backend schema details are technical (and often English); keep the UI message localized.
      return t('invalidConfig');
    }
  }
  return t('businessSaveFailed');
}

export default function BusinessPanel({ token, biz, onSaved }: {
  token: string; biz: ManageBusiness; onSaved: (b: ManageBusiness) => void;
}) {
  const { t, language } = usePlatformLanguage();
  const flow = biz.config.order_flow ?? {};
  const businessStorefrontLanguage: StorefrontLanguage = biz.config.storefront_language === 'en' || biz.config.storefront_language === 'ru' ? biz.config.storefront_language : 'he';
  const customWhatsAppIntro = hasCustomWhatsAppIntro(flow);
  const [whatsappIntroEdited, setWhatsAppIntroEdited] = useState(false);
  const contact = biz.config.contact_options ?? { products: { whatsapp_enabled: flow.whatsapp_enabled === true, crm_enabled: biz.config.crm_enabled !== false }, services: { calendar_enabled: false, whatsapp_enabled: flow.whatsapp_enabled === true, crm_enabled: biz.config.crm_enabled !== false } };
  const [f, setF] = useState({
    name: biz.name,
    storefrontLanguage: (biz.config.storefront_language === 'en' || biz.config.storefront_language === 'ru' ? biz.config.storefront_language : 'he') as 'he' | 'en' | 'ru',
    phone: toLocalPhone(biz.phone),
    whatsapp: toLocalPhone(biz.whatsapp_number),
    email: biz.email ?? '',
    about: biz.about_text ?? '',
    instagram: biz.config.social_links?.instagram ?? '',
    facebook: biz.config.social_links?.facebook ?? '',
    city: biz.config.business_profile?.city ?? '',
    streetAddress: biz.config.business_profile?.street_address ?? '',
    showAddress: biz.config.business_profile?.show_address === true,
    productWa: contact.products.whatsapp_enabled === true,
    productCrm: contact.products.crm_enabled === true,
    serviceCalendar: contact.services.calendar_enabled === true,
    serviceWhatsappMode: (contact.services.whatsapp_enabled === true
      ? (contact.services.crm_enabled === true ? 'crm' : 'without_crm')
      : 'off') as 'off' | 'crm' | 'without_crm',
    whatsappIntro: initialWhatsAppIntro(flow, businessStorefrontLanguage),
    announcementEnabled: biz.config.business_announcement?.enabled === true,
    announcementMessage: typeof biz.config.business_announcement?.message === 'string' ? biz.config.business_announcement.message : '',
    reviewsEnabled: biz.config.reviews?.enabled !== false,
  });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));

  async function save(e: React.FormEvent) {
    e.preventDefault(); setMsg(null);
    if (!f.name.trim()) return setMsg({ ok: false, text: t('businessRequired') });
    if (!f.productWa && !f.productCrm) return setMsg({ ok: false, text: t('productsContactRequired') });
    if (!f.serviceCalendar && f.serviceWhatsappMode === 'off') return setMsg({ ok: false, text: t('servicesContactRequired') });
    if ((f.productWa || f.serviceWhatsappMode !== 'off') && !f.whatsapp.trim()) return setMsg({ ok: false, text: t('whatsappNumberRequired') });

    setSaving(true);
    try {
      // Read the latest config before saving so settings changed in another panel (e.g. hero image) are preserved.
      const latest = await mcallWithTimeout<ManageBusiness>(token, 'business');
      const latestFlow = latest.config.order_flow ?? flow;
      const saved = await mcallWithTimeout<Partial<ManageBusiness>>(token, 'business', {
        method: 'PATCH',
        body: JSON.stringify({
          name: f.name.trim(),
          phone: f.phone.trim() || null,
          whatsapp_number: f.whatsapp.trim() || null,
          email: f.email.trim() || null,
          about_text: f.about.trim() || null,
          config: {
            crm_enabled: f.productCrm || f.serviceWhatsappMode === 'crm',
            storefront_language: f.storefrontLanguage,
            contact_options: {
              products: { whatsapp_enabled: f.productWa, crm_enabled: f.productCrm },
              services: { calendar_enabled: f.serviceCalendar, whatsapp_enabled: f.serviceWhatsappMode !== 'off', crm_enabled: f.serviceWhatsappMode === 'crm' },
            },
            order_flow: {
              ...latestFlow,
              whatsapp_enabled: f.productWa || f.serviceWhatsappMode !== 'off',
              site_inquiry_enabled: f.productCrm,
              whatsapp_intro: customWhatsAppIntro || whatsappIntroEdited ? f.whatsappIntro.trim() : '',
            },
            branding: {
              ...(latest.config.branding ?? {}),
              // Older businesses may have an empty branding object. Keep existing colors;
              // initialize only the missing palette with the same natural default used by the picker.
              colors: latest.config.branding?.colors ?? BRAND_PALETTES.natural.colors,
            },
            social_links: { instagram: f.instagram.trim(), facebook: f.facebook.trim() },
            business_profile: {
              city: f.city.trim(),
              street_address: f.streetAddress.trim(),
              show_address: f.showAddress,
            },
            business_announcement: {
              enabled: f.announcementEnabled,
              message: f.announcementMessage.trim(),
            },
            reviews: {
              enabled: f.reviewsEnabled,
            },
          },
        }),
      });
      onSaved({ ...biz, ...saved });
      setMsg({ ok: true, text: t('businessSaved') });
    } catch (err) {
      setMsg({ ok: false, text: saveError(err, t) });
    } finally {
      setSaving(false);
    }
  }

  const input = 'mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2';

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <form onSubmit={save} className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-lg font-bold">{t('businessDetailsTitle')}</h2>

        <label className="block text-sm font-medium">{t('businessName')}
          <input className={input} value={f.name} onChange={(e) => set('name', e.target.value)} />
        </label>
        <label className="block text-sm font-medium">{t('businessPhone')}
          <input className={input} dir="ltr" inputMode="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} />
        </label>
        <label className="block text-sm font-medium">{t('businessWhatsappLabel')}
          <input className={input} dir="ltr" inputMode="tel" value={f.whatsapp} onChange={(e) => set('whatsapp', e.target.value)} />
        </label>
        <label className="block text-sm font-medium">{t('businessEmail')}
          <input className={input} dir="ltr" type="email" value={f.email} onChange={(e) => set('email', e.target.value)} />
        </label>
        <label className="block text-sm font-medium">{t('instagramOptional')}
          <input className={input} dir="ltr" type="url" placeholder="https://www.instagram.com/your-business" value={f.instagram} onChange={(e) => set('instagram', e.target.value)} />
        </label>
        <label className="block text-sm font-medium">{t('facebookOptional')}
          <input className={input} dir="ltr" type="url" placeholder="https://www.facebook.com/your-business" value={f.facebook} onChange={(e) => set('facebook', e.target.value)} />
        </label>
        <fieldset className="space-y-3 rounded-xl border border-gray-200 p-3">
          <legend className="px-1 text-sm font-semibold">{t('businessAddress')}</legend>
          <label className="block text-sm font-medium">{t('city')}
            <input className={input} maxLength={120} value={f.city} onChange={(e) => set('city', e.target.value)} />
          </label>
          <label className="block text-sm font-medium">{t('streetAndNumber')}
            <input className={input} maxLength={250} value={f.streetAddress} onChange={(e) => set('streetAddress', e.target.value)} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.showAddress} onChange={(e) => set('showAddress', e.target.checked)} />
            {t('showAddress')}
          </label>
          <p className="text-xs text-gray-500">{t('addressHiddenNote')}</p>
        </fieldset>
        <fieldset className="space-y-2 rounded-xl border border-gray-200 p-3">
          <legend className="px-1 text-sm font-semibold">{t('storefrontLanguageTitle')}</legend>
          <label className="block text-sm font-medium">{t('storefrontLanguageLabel')}
            <select className={input} value={f.storefrontLanguage} onChange={(e) => { const next = e.target.value as StorefrontLanguage; set('storefrontLanguage', next); if (!customWhatsAppIntro && !whatsappIntroEdited) set('whatsappIntro', defaultWhatsAppIntro(next)); }}>
              <option value="he">עברית</option>
              <option value="en">English</option>
              <option value="ru">Русский</option>
            </select>
          </label>
          <p className="text-xs leading-5 text-gray-500">{t('storefrontLanguageHint')}</p>
        </fieldset>

        <label className="block text-sm font-medium">{t('businessDescription')}
          <textarea className={input} rows={4} maxLength={5000} placeholder={t('businessDescriptionPlaceholder')} value={f.about} onChange={(e) => set('about', e.target.value)} />
          <span className="mt-1 block text-xs font-normal text-gray-500">{t('businessDescriptionHint')}</span>
        </label>

        <fieldset className="space-y-3 rounded-xl border border-gray-200 p-3">
          <legend className="px-1 text-sm font-semibold">{t('reviewsVisibilityTitle')}</legend>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={f.reviewsEnabled} onChange={(e) => set('reviewsEnabled', e.target.checked)} />
            <span><strong>{t('showReviewsOnSite')}</strong><span className="block text-xs leading-5 text-gray-500">{t('reviewsVisibilityHint')}</span></span>
          </label>
        </fieldset>

        <fieldset className="space-y-3 rounded-xl border border-gray-200 p-3">
          <legend className="px-1 text-sm font-semibold">{t('announcementTitle')}</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.announcementEnabled} onChange={(e) => set('announcementEnabled', e.target.checked)} />
            {t('showAnnouncement')}
          </label>
          <label className="block text-sm font-medium">{t('announcementContent')}
            <textarea className={input} rows={3} maxLength={500} placeholder={t('announcementPlaceholder')} value={f.announcementMessage} onChange={(e) => set('announcementMessage', e.target.value)} />
            <span className="mt-1 block text-xs font-normal leading-5 text-gray-500">{t('announcementHint')}</span>
          </label>
        </fieldset>

        {(f.productWa || f.serviceWhatsappMode !== 'off') && (
          <label className="block text-sm font-medium">{t('whatsappTemplate')}
            <textarea className={input} rows={2} maxLength={1000} value={f.whatsappIntro}
              onChange={(e) => { setWhatsAppIntroEdited(true); set('whatsappIntro', e.target.value); }} />
            <span className="mt-1 block text-xs font-normal leading-5 text-gray-500">{t('whatsappTemplateHint')}</span>
          </label>
        )}

        <fieldset className="space-y-3 rounded-xl border border-gray-200 p-3">
          <legend className="px-1 text-sm font-semibold">{t('productSettings')}</legend>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={f.productWa} onChange={(e) => set('productWa', e.target.checked)} />
            <span><strong>{t('whatsappContact')}</strong><span className="block text-xs leading-5 text-gray-500">{t('whatsappProductHint')}</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={f.productCrm} onChange={(e) => set('productCrm', e.target.checked)} />
            <span><strong>{t('crmProducts')}</strong><span className="block text-xs leading-5 text-gray-500">{t('crmProductsHint')}</span></span>
          </label>
          <p className="text-xs text-gray-500">{t('atLeastOneOption')}</p>
        </fieldset>

        <fieldset className="space-y-3 rounded-xl border border-gray-200 p-3">
          <legend className="px-1 text-sm font-semibold">{t('serviceSettings')}</legend>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={f.serviceCalendar} onChange={(e) => set('serviceCalendar', e.target.checked)} />
            <span><strong>{t('calendarWaitlist')}</strong><span className="block text-xs leading-5 text-gray-500">{t('calendarWaitlistHint')}</span></span>
          </label>
          <fieldset className="space-y-2 rounded-lg border border-gray-100 p-3">
            <legend className="px-1 text-sm font-semibold">{t('serviceWhatsappModeTitle')}</legend>
            {([
              ['off', t('serviceWhatsappDisabled')],
              ['crm', t('serviceWhatsappWithCrm')],
              ['without_crm', t('serviceWhatsappWithoutCrm')],
            ] as const).map(([value, label]) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="service-whatsapp-mode"
                  value={value}
                  checked={f.serviceWhatsappMode === value}
                  onChange={() => set('serviceWhatsappMode', value)}
                />
                {label}
              </label>
            ))}
            <p className="text-xs leading-5 text-gray-500">{t('serviceWhatsappModeHint')}</p>
          </fieldset>
          <p className="text-xs text-gray-500">{t('serviceContactHint')}</p>
        </fieldset>

        {msg && <BTimeFeedbackToast message={msg.text} variant={msg.ok ? 'success' : 'error'} dismissLabel={language === 'he' ? 'סגירת הודעה' : language === 'ru' ? 'Закрыть сообщение' : 'Dismiss message'} onDismiss={() => setMsg(null)} />}
        <button type="submit" disabled={saving}
          className="seller-sticky-save rounded-full bg-gray-900 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
          {saving ? t('saving') : t('save')}
        </button>
      </form>

      <div className="space-y-6">
        {/* סעיף השעות הישן הוסר לחלוטין מכיוון שמנוהל כעת בטאב ייעודי */}

        <section className="rounded-xl border border-gray-200 bg-white p-4">
          <h2 className="text-lg font-bold">{t('businessLinks')}</h2>
          <ul className="mt-2 space-y-1 text-sm">
            <li>{t('businessSlugLabel')}: <span dir="ltr">/biz/{biz.slug}</span></li>
          </ul>
        </section>
      </div>
    </div>
  );
}
