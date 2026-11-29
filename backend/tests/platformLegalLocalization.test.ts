import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolvePublishedPlatformLegalDocuments } from '../src/platformLegalLocalization';

const legal = {
  defaultLanguage: 'en' as const,
  version: { he: 'he-v1', en: 'en-v2', ru: '' },
  published: { he: true, en: true, ru: false },
  documents: {
    terms_of_use: {
      he: { title: 'תנאי שימוש', body: 'תוכן בעברית' },
      en: { title: 'Terms of use', body: 'English terms' },
    },
    privacy_policy: {
      he: { title: 'פרטיות', body: 'תוכן בעברית' },
      en: { title: 'Privacy policy', body: 'English privacy' },
    },
    accessibility_statement: {
      he: { title: 'נגישות', body: 'תוכן בעברית' },
      en: { title: 'Accessibility', body: 'English accessibility' },
    },
  },
};

test('uses the requested language when all documents are published', () => {
  const result = resolvePublishedPlatformLegalDocuments(legal, 'he');
  assert.equal(result.available, true);
  assert.equal(result.language, 'he');
  assert.equal(result.version, 'he-v1');
});

test('serves a published English set while Russian remains a draft', () => {
  const result = resolvePublishedPlatformLegalDocuments(legal, 'en');
  assert.equal(result.available, true);
  assert.equal(result.language, 'en');
  assert.equal(result.version, 'en-v2');
  assert.equal(result.documents?.privacy_policy.body, 'English privacy');
});

test('uses the administrator-selected default when the requested language is unavailable', () => {
  const result = resolvePublishedPlatformLegalDocuments(legal, 'ru');
  assert.equal(result.available, true);
  assert.equal(result.language, 'en');
  assert.equal(result.version, 'en-v2');
  assert.equal(result.documents?.terms_of_use.body, 'English terms');
});

test('falls back to Hebrew when the selected default is not published but Hebrew is', () => {
  const result = resolvePublishedPlatformLegalDocuments({
    ...legal,
    defaultLanguage: 'ru',
    published: { he: true, en: false, ru: false },
  }, 'en');
  assert.equal(result.available, true);
  assert.equal(result.language, 'he');
});

test('never returns a partially completed legal-language set', () => {
  const result = resolvePublishedPlatformLegalDocuments({
    ...legal,
    published: { he: false, en: true, ru: false },
    documents: {
      ...legal.documents,
      privacy_policy: { ...legal.documents.privacy_policy, en: { title: '', body: '' } },
    },
  }, 'en');
  assert.equal(result.available, false);
  assert.equal(result.documents, null);
});

test('returns unavailable rather than inventing legal content when nothing is published', () => {
  const result = resolvePublishedPlatformLegalDocuments({
    ...legal,
    published: { he: false, en: false, ru: false },
  }, 'ru');
  assert.equal(result.available, false);
  assert.equal(result.language, null);
});
