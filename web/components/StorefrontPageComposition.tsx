'use client';

import type { ReactNode } from 'react';
import { useStorefrontTranslation } from '@/components/StorefrontLanguageProvider';
import { StorefrontPushManagementFooter, StorefrontPushManagementProvider } from '@/components/StorefrontPushManagement';

type Props = {
  hasGallery: boolean;
  identity: ReactNode;
  gallery: ReactNode;
  services: ReactNode;
  catalog: ReactNode;
  contact: ReactNode;
  reviews: ReactNode;
  footer: ReactNode;
  customerManagement?: boolean;
};

/** One shared storefront composition for every business category. */
export default function StorefrontPageComposition({ hasGallery, identity, gallery, services, catalog, contact, reviews, footer, customerManagement = false }: Props) {
  const t = useStorefrontTranslation();
  return (
    <StorefrontPushManagementProvider>
    <main id="storefront-main" tabIndex={-1} className="mx-auto max-w-6xl px-3 pb-28 pt-2 sm:px-6 sm:pb-10 sm:pt-4">
      {customerManagement ? (
        <div className="storefront-universal-content">{services}</div>
      ) : (
        <>
          <div className="storefront-universal-intro-layout" data-has-gallery={hasGallery ? "true" : "false"}>
            <section className="storefront-universal-hero" data-has-gallery={hasGallery ? "true" : "false"} aria-label={t('pushFooterAria')}>
              <div className="storefront-universal-hero-copy">{identity}</div>
            </section>
            {hasGallery && <div className="storefront-universal-hero-media storefront-gallery-after-identity">{gallery}</div>}
          </div>
          <div className="storefront-universal-content">{services}</div>
        </>
      )}
      {!customerManagement && <div className="storefront-universal-content">
        {catalog}
      </div>}
      {contact}
      {reviews}
      {footer}
      <StorefrontPushManagementFooter />
    </main>
    </StorefrontPushManagementProvider>
  );
}
