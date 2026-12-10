import StorefrontItemImage from '@/components/StorefrontItemImage';
import { useStorefrontDirection, useStorefrontLocale, useStorefrontTranslation } from '@/components/StorefrontLanguageProvider';
import type { StorefrontMessageKey } from '@/lib/storefrontI18n';
import { ils } from '@/lib/format';
import type { Product } from '@/lib/types';

type Action =
  | { type: 'catalog'; quantity: number; canOrder: boolean; canRemove: boolean; onQuantityChange: (quantity: number) => void }
  | { type: 'whatsapp'; href?: string };

type Props = {
  product: Product;
  quoteLabel: string;
  action: Action;
  itemId?: string;
  focusableTarget?: boolean;
};

function QuantityStepper({ quantity, onChange, label, canRemove, t }: { quantity: number; onChange: (quantity: number) => void; label: string; canRemove: boolean; t: (key: StorefrontMessageKey) => string }) {
  const buttonClass = 'h-8 w-8 rounded-full border-0 text-base leading-none flex items-center justify-center text-primary transition hover:bg-primary/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40';
  return (
    <div className="flex h-11 min-h-11 shrink-0 items-center gap-1" role="group" aria-label={label}>
      <button type="button" disabled={quantity <= 1 && !canRemove} className={buttonClass} aria-label={t('reduceQuantity')} onClick={() => onChange(quantity - 1)}>−</button>
      <span className="w-6 text-center text-sm font-semibold tabular-nums" aria-live="polite">{quantity}</span>
      <button type="button" className={buttonClass} aria-label={t('increaseQuantity')} onClick={() => onChange(quantity + 1)}>+</button>
    </div>
  );
}

/** Shared product/service presentation. Actions stay owned by the calling flow. */
export default function StorefrontCatalogItem({ product, quoteLabel, action, itemId, focusableTarget = false }: Props) {
  const t = useStorefrontTranslation();
  const locale = useStorefrontLocale();
  const direction = useStorefrontDirection();
  const catalogAction = action.type === 'catalog' ? action : null;
  const canSelect = Boolean(catalogAction?.canOrder);
  const hasImage = Boolean(product.image || product.additional_images?.length);
  const descriptionText = product.description?.trim() ?? '';
  const normalizedDescription = descriptionText.replace(/\s+/g, ' ').toLocaleLowerCase();
  const normalizedName = product.name.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  // Some legacy catalog entries repeat the item name in the description field.
  // Do not show that as a second copy of the title.
  const hasDescription = Boolean(descriptionText && normalizedDescription !== normalizedName);
  const visibleDetails = Array.isArray(product.details)
    ? product.details.filter((detail) => detail.label?.trim() || detail.value?.trim())
    : [];
  const hasDetails = visibleDetails.length > 0;
  const serviceLabel = `${t('serviceDuration')} · ${product.appointment_duration_minutes} ${t('minutes')}`;
  const price = product.price_agorot === null ? quoteLabel : ils(product.price_agorot, locale);

  // Tapping the card toggles this item. The action controls themselves keep their own behavior.
  const toggleCardSelection = () => {
    if (!catalogAction || !catalogAction.canOrder) return;
    catalogAction.onQuantityChange(catalogAction.quantity > 0 ? 0 : 1);
  };

  const selectionControl = catalogAction && canSelect ? (
    catalogAction.quantity > 0 ? (
      <QuantityStepper quantity={catalogAction.quantity} label={`${t('itemQuantity')}: ${product.name}`} canRemove={catalogAction.canRemove} onChange={catalogAction.onQuantityChange} t={t} />
    ) : (
      <button type="button" onClick={() => catalogAction.onQuantityChange(1)}
        className="storefront-card-action inline-flex h-11 min-h-11 shrink-0 items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-sm font-semibold text-ink/85 transition hover:bg-primary/5">
        <span>{product.kind === 'service' ? t('selectService') : t('selectProduct')}</span>
        <span aria-hidden="true" className="text-base leading-none">{direction === 'rtl' ? '←' : '→'}</span>
      </button>
    )
  ) : null;

  const whatsappControl = action.type === 'whatsapp' && action.href ? (
    <a href={action.href} target="_blank" rel="noopener noreferrer" className="storefront-card-action inline-flex h-11 min-h-11 shrink-0 items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 text-sm font-semibold text-ink/85 transition hover:bg-primary/5">
      <span>{t('itemWhatsAppDetails')}</span><span aria-hidden="true" className="text-base leading-none">{direction === 'rtl' ? '←' : '→'}</span>
    </a>
  ) : null;

  const descriptionDisclosure = hasDescription ? (
    <details className="storefront-item-accordion text-sm">
      <summary className="storefront-item-accordion-summary cursor-pointer py-1 font-semibold text-primary">
        {t('generalDescription')}
      </summary>
      <p dir="auto" className="mt-1 whitespace-pre-line text-sm leading-6 text-ink/75">{descriptionText}</p>
    </details>
  ) : null;

  const additionalDetailsDisclosure = hasDetails ? (
    <details className="storefront-item-accordion text-sm">
      <summary className="storefront-item-accordion-summary cursor-pointer py-1 font-semibold text-primary">
        {t('moreDetails')}
      </summary>
      <dl className="mt-1">
        {visibleDetails.map((detail, index) => (
          <div key={index} className="flex min-w-0 items-start gap-2 py-1.5">
            <dt dir="auto" className="w-2/5 shrink-0 break-words text-ink/60">{detail.label}</dt>
            <dd dir="auto" className="min-w-0 flex-1 break-words font-medium">{detail.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  ) : null;

  // Keep a single compact entry point when both kinds of information exist.
  // The two disclosures inside it remain independently expandable.
  const detailAccordions = hasDescription && hasDetails ? (
    <details className="storefront-item-accordion text-sm">
      <summary className="storefront-item-accordion-summary cursor-pointer py-1 font-semibold text-primary">
        {t('moreDetails')} / {t('generalDescription')}
      </summary>
      <div className="mt-1 flex min-w-0 flex-col gap-1">
        {descriptionDisclosure}
        {additionalDetailsDisclosure}
      </div>
    </details>
  ) : descriptionDisclosure ?? additionalDetailsDisclosure;

  return (
    <li
      id={itemId}
      role={canSelect ? 'group' : undefined}
      aria-label={canSelect ? `${product.name} – ${product.kind === 'service' ? t('selectService') : t('selectProduct')}` : undefined}
      tabIndex={canSelect ? 0 : focusableTarget ? -1 : undefined}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest('button, a, input, select, textarea, summary, details, [role="button"], [contenteditable="true"]')) return;
        toggleCardSelection();
      }}
      onKeyDown={(event) => {
        if (!canSelect || event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        toggleCardSelection();
      }}
      data-has-image={hasImage ? 'true' : 'false'}
      data-selected={catalogAction && catalogAction.quantity > 0 ? 'true' : 'false'}
      className={`storefront-card flex flex-col overflow-hidden rounded-2xl border bg-white ${canSelect ? 'cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary' : ''} ${focusableTarget ? 'scroll-mt-24 target:ring-4 target:ring-primary/40' : ''}`}
    >
      {hasImage && <StorefrontItemImage product={product} />}
      <div className={`flex min-w-0 flex-col ${hasImage ? 'gap-2 p-3 sm:p-4' : 'gap-2 p-3 sm:p-3.5'}`}>
        {hasImage ? (
          <>
            <div className="flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-1">
              <h3 dir="auto" className="min-w-0 max-w-full flex-[0_1_auto] break-words [writing-mode:horizontal-tb] text-[.96rem] font-semibold leading-6">{product.name}</h3>
              <span dir="auto" className="storefront-card-price shrink-0 text-[.94rem] font-extrabold">{price}</span>
              {product.kind === 'service' && <span className="min-w-0 max-w-full shrink rounded-full bg-secondary/30 px-2 py-0.5 text-xs">{serviceLabel}</span>}
            </div>
            <div className="flex min-h-11 min-w-0 items-center justify-end gap-2">
              <div className="flex min-h-11 min-w-0 shrink-0 items-center">{selectionControl}{whatsappControl}</div>
            </div>
          </>
        ) : (
          <>
          <div className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-x-1.5 gap-y-1">
            <div className="flex min-w-0 max-w-full flex-[1_1_9rem] flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
              <h3 dir="auto" className="min-w-0 max-w-full flex-[0_1_auto] break-words [writing-mode:horizontal-tb] text-[.94rem] font-semibold leading-5">{product.name}</h3>
              <span dir="auto" className="storefront-card-price shrink-0 text-sm font-extrabold">{price}</span>
              {product.kind === 'service' && <span className="hidden min-w-0 shrink rounded-full bg-secondary/30 px-1.5 py-0.5 text-[.68rem] sm:inline">{serviceLabel}</span>}
            </div>
            <div className="ms-auto flex min-h-11 shrink-0 items-center">{selectionControl}{whatsappControl}</div>
          </div>
          {product.kind === 'service' && <span dir="auto" className="text-[.7rem] leading-4 text-ink/55 sm:hidden">{serviceLabel}</span>}
          </>
        )}
        {(hasDescription || hasDetails) && <div className="flex min-w-0 flex-col gap-0.5">{detailAccordions}</div>}
      </div>
    </li>
  );
}
