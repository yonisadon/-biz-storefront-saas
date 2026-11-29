import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolvePlatformMessageTranslation } from '../src/platformMessageLocalization';

const translations = {
  he: { title: 'עדכון', body: 'תוכן בעברית' },
  en: { title: 'Update', body: 'English content' },
  ru: { title: '', body: '' },
};

test('uses the owner preferred language when a complete translation exists', () => {
  assert.deepEqual(resolvePlatformMessageTranslation({
    preferredLanguage: 'en',
    sourceLanguage: 'he',
    translations,
    fallbackTitle: 'עדכון',
    fallbackBody: 'תוכן בעברית',
  }), { language: 'en', title: 'Update', body: 'English content' });
});

test('falls back to the administrator-selected default language when a translation is incomplete', () => {
  assert.deepEqual(resolvePlatformMessageTranslation({
    preferredLanguage: 'ru',
    sourceLanguage: 'en',
    translations,
    fallbackTitle: 'Update',
    fallbackBody: 'English content',
  }), { language: 'en', title: 'Update', body: 'English content' });
});

test('uses the legacy source title and body when no translations were supplied', () => {
  assert.deepEqual(resolvePlatformMessageTranslation({
    preferredLanguage: 'ru',
    sourceLanguage: 'ru',
    fallbackTitle: 'Исходный текст',
    fallbackBody: 'Сообщение',
  }), { language: 'ru', title: 'Исходный текст', body: 'Сообщение' });
});

test('does not trust unsupported language values', () => {
  assert.deepEqual(resolvePlatformMessageTranslation({
    preferredLanguage: 'fr',
    sourceLanguage: 'en',
    translations,
    fallbackTitle: 'Fallback',
    fallbackBody: 'Fallback body',
  }), { language: 'en', title: 'Update', body: 'English content' });
});
