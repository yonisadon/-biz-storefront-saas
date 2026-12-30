import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveInitialPlatformLanguage } from '../../web/lib/platformLanguagePreference';

test('uses the administrator-selected platform default when the visitor has no choice', () => {
  assert.equal(resolveInitialPlatformLanguage({ defaultLanguage: 'en' }), 'en');
  assert.equal(resolveInitialPlatformLanguage({ defaultLanguage: 'ru' }), 'ru');
});

test('an explicit browser language choice takes precedence over the platform default', () => {
  assert.equal(resolveInitialPlatformLanguage({ explicitLanguage: 'he', defaultLanguage: 'en' }), 'he');
  assert.equal(resolveInitialPlatformLanguage({ explicitLanguage: 'ru', defaultLanguage: 'en' }), 'ru');
});

test('preserves legacy English and Russian browser choices', () => {
  assert.equal(resolveInitialPlatformLanguage({ legacyLanguage: 'en', defaultLanguage: 'ru' }), 'en');
  assert.equal(resolveInitialPlatformLanguage({ legacyLanguage: 'ru', defaultLanguage: 'en' }), 'ru');
});

test('does not treat legacy auto-saved Hebrew as an explicit choice', () => {
  assert.equal(resolveInitialPlatformLanguage({ legacyLanguage: 'he', defaultLanguage: 'en' }), 'en');
});

test('falls back safely to Hebrew for an invalid or missing platform default', () => {
  assert.equal(resolveInitialPlatformLanguage({ defaultLanguage: 'fr' }), 'he');
  assert.equal(resolveInitialPlatformLanguage({}), 'he');
});
