import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAppointmentSms, buildAppointmentWhatsApp, measureSms } from '../src/smsTemplates';

test('SMS length uses one segment for standard GSM-7 and UCS-2 limits', () => {
  assert.equal(measureSms('a'.repeat(160)).fitsSingleUnit, true);
  assert.equal(measureSms('a'.repeat(161)).fitsSingleUnit, false);
  assert.equal(measureSms('א'.repeat(70)).fitsSingleUnit, true);
  assert.equal(measureSms('א'.repeat(71)).fitsSingleUnit, false);
});

test('Hebrew confirmation is concise while preserving business, service, date, time and management link', () => {
  const result = buildAppointmentSms('appointment_confirmation', {
    language: 'he',
    businessName: 'שם עסק ארוך במיוחד',
    serviceName: 'שירות ארוך במיוחד',
    customerName: 'דנה',
    localDate: 'יום רביעי, 02/12',
    localTime: '16:00',
    address: 'רחוב ארוך 123, עיר בישראל',
    managementUrl: 'https://btime.co.il/t/noy-nails/abcdefghijklmnop',
  });
  assert.match(result.text, /https:\/\/btime\.co\.il\/t\/noy-nails\/abcdefghijklmnop/);
  assert.match(result.text, /שם עסק ארוך במיוחד/);
  assert.match(result.text, /שירות ארוך במיוחד/);
  assert.match(result.text, /יום רביעי/);
  assert.ok(result.length.units <= 2, 'shortened Hebrew confirmation should target no more than two simulated SMS segments for this fixture');
  assert.deepEqual(result.omitted, []);
});

test('WhatsApp preview uses the same localized event model without SMS segment metadata', () => {
  const confirmation = buildAppointmentWhatsApp('appointment_confirmation', {
    language: 'he', businessName: 'עסק', serviceName: 'שירות',
    localDate: '02/12', localTime: '16:00',
    managementUrl: 'https://btime.co.il/t/demo/abcdefghijklmnop',
  });
  assert.match(confirmation.text, /https:\/\/btime\.co\.il\/t\/demo\/abcdefghijklmnop/);

  const cancellation = buildAppointmentWhatsApp('appointment_cancelled', {
    language: 'he', businessName: 'עסק', localDate: '02/12', localTime: '16:00',
    managementUrl: 'https://btime.co.il/t/demo/abcdefghijklmnop',
  });
  assert.doesNotMatch(cancellation.text, /https:\/\//);
});


test('confirmation uses a generic greeting when the customer name is not available', () => {
  const result = buildAppointmentSms('appointment_confirmation', {
    language: 'he', businessName: 'עסק לדוגמה', serviceName: 'שירות',
    localDate: 'יום רביעי, 02/12', localTime: '16:00',
  });
  assert.ok(result.text.startsWith('שלום,'));
  assert.doesNotMatch(result.text, /undefined|null/);
});


test('business-initiated appointment updates are clearly attributed to the business', () => {
  const details = { language: 'he' as const, businessName: 'עסק לדוגמה', localDate: '04/12/2026', localTime: '17:30' };
  const result = buildAppointmentSms('appointment_updated_by_business', details);
  assert.match(result.text, /העסק עסק לדוגמה עדכן את התור/);
  assert.match(result.text, /04\/12\/2026 17:30/);
  assert.equal(result.length.units, 1, 'business update notification should be compact enough for one Hebrew segment in this fixture');
});
