import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolvePushNotification } from '../src/pushLocalization';

const fallback = { title: 'BTime', body: 'legacy body', url: '/biz/example' };

test('localizes seller appointment notifications by the device language', () => {
  assert.deepEqual(resolvePushNotification('seller.appointment_created', 'en', fallback), {
    title: 'BTime', body: 'A new appointment was booked', url: '/biz/example',
  });
});

test('localizes customer notifications by the consent language for that target', () => {
  assert.equal(resolvePushNotification('customer.appointment_cancelled', 'ru', fallback).body, 'Ваша запись отменена');
  assert.equal(resolvePushNotification('customer.waitlist_scheduled', 'he', fallback).body, 'יש עדכון לגבי רשימת ההמתנה שלך');
});

test('uses Hebrew for an unsupported or missing language', () => {
  assert.equal(resolvePushNotification('seller.waitlist_created', 'fr', fallback).body, 'לקוח הצטרף לרשימת המתנה');
  assert.equal(resolvePushNotification('seller.waitlist_created', null, fallback).body, 'לקוח הצטרף לרשימת המתנה');
});

test('preserves legacy payload text for an unknown event type and keeps the URL same-origin relative', () => {
  assert.deepEqual(resolvePushNotification('unknown.event', 'en', {
    title: 'Legacy title', body: 'Legacy body', url: 'https://example.com',
  }), { title: 'Legacy title', body: 'Legacy body', url: '/' });
});
