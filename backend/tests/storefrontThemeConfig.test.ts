import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig } from '../src/configValidator';

const colors = {
  primary: '#76539B',
  secondary: '#E8DDF2',
  accent: '#A78BC4',
  background: '#FCFAFE',
  text: '#30263A',
};

const baseConfig = {
  version: 1,
  order_flow: { whatsapp_enabled: true, site_inquiry_enabled: false },
};

test('legacy tenant config remains valid without storefront theme fields', () => {
  assert.equal(validateConfig(baseConfig), null);
});

test('all supported storefront themes, item layouts and hero gallery layouts validate', () => {
  const themes = ['soft', 'flat', 'editorial', 'creative'] as const;
  const layouts = ['cards', 'gallery', 'list', 'grid', 'carousel', 'luxury_catalog'] as const;
  const galleryLayouts = ['slider', 'thumbnails'] as const;
  for (const storefront_theme of themes) {
    for (const product_layout of layouts) {
      for (const service_layout of layouts) {
        for (const hero_gallery_layout of galleryLayouts) {
          const errors = validateConfig({
            ...baseConfig,
            branding: { colors, storefront_theme, product_layout, service_layout, hero_gallery_layout },
          });
          assert.equal(errors, null, errors?.join('; '));
        }
      }
    }
  }
});

test('unsupported storefront theme, item layout and gallery values are rejected', () => {
  const invalidTheme = validateConfig({
    ...baseConfig,
    branding: { colors, storefront_theme: 'neon' },
  });
  assert.ok(invalidTheme?.some((error) => error.includes('storefront_theme')));

  const invalidGalleryLayout = validateConfig({
    ...baseConfig,
    branding: { colors, hero_gallery_layout: 'masonry' },
  });
  assert.ok(invalidGalleryLayout?.some((error) => error.includes('hero_gallery_layout')));

  const invalidLayout = validateConfig({
    ...baseConfig,
    branding: { colors, product_layout: 'masonry' },
  });
  assert.ok(invalidLayout?.some((error) => error.includes('product_layout')));
});

test('theme settings cannot bypass strict branding schema validation', () => {
  const errors = validateConfig({
    ...baseConfig,
    branding: { colors, storefront_theme: 'soft', unknown_setting: true },
  });
  assert.ok(errors && errors.length > 0);
});


test('business title color accepts brand and black while legacy config remains valid', () => {
  for (const business_title_color of ['brand', 'black'] as const) {
    const errors = validateConfig({
      ...baseConfig,
      branding: { colors, business_title_color },
    });
    assert.equal(errors, null, errors?.join('; '));
  }
});

test('unsupported business title color is rejected', () => {
  const errors = validateConfig({
    ...baseConfig,
    branding: { colors, business_title_color: 'red' },
  });
  assert.ok(errors?.some((error) => error.includes('business_title_color')));
});

test('legacy storefront profile values remain harmless config data', () => {
  for (const legacyProfile of ['default', 'nails', 'hair_salon', 'jewelry', 'other']) {
    assert.equal(validateConfig({ ...baseConfig, storefront_profile: legacyProfile }), null);
  }
  assert.equal(validateConfig(baseConfig), null);
});


test('customer review visibility accepts an explicit business preference and legacy defaults', () => {
  assert.equal(validateConfig({ ...baseConfig, reviews: { enabled: true } }), null);
  assert.equal(validateConfig({ ...baseConfig, reviews: { enabled: false } }), null);
  assert.equal(validateConfig(baseConfig), null);
});

test('customer review visibility rejects non-boolean values and unknown review settings', () => {
  const invalidValue = validateConfig({ ...baseConfig, reviews: { enabled: 'no' } });
  assert.ok(invalidValue?.some((error) => error.includes('/reviews/enabled')));

  const unknownSetting = validateConfig({ ...baseConfig, reviews: { enabled: true, moderation: true } });
  assert.ok(unknownSetting?.some((error) => error.includes('/reviews')));
});
