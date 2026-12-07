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
    localDate: '02/12',
    localTime: '16:00',
    address: 'רחוב ארוך 123, עיר בישראל',
    managementUrl: 'https://btime.co.il/t/noy-nails/abcdefghijklmnop',
  });
  assert.match(result.text, /https:\/\/btime\.co\.il\/t\/noy-nails\/abcdefghijklmnop/);
  assert.match(result.text, /שם עסק ארוך במיוחד/);
  assert.match(result.text, /שירות ארוך במיוחד/);
  assert.match(result.text, /02\/12/);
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


test('confirmation does not waste SMS characters on an unnecessary greeting', () => {
  const result = buildAppointmentSms('appointment_confirmation', {
    language: 'he', businessName: 'עסק לדוגמה', serviceName: 'שירות',
    localDate: 'יום רביעי, 02/12', localTime: '16:00',
  });
  assert.ok(result.text.startsWith('התור ב'));
  assert.doesNotMatch(result.text, /undefined|null/);
});


test('business-initiated appointment updates are clearly attributed to the business', () => {
  const details = { language: 'he' as const, businessName: 'עסק לדוגמה', localDate: '04/12/2026', localTime: '17:30' };
  const result = buildAppointmentSms('appointment_updated_by_business', details);
  assert.match(result.text, /העסק עסק לדוגמה עדכן את התור/);
  assert.match(result.text, /04\/12\/2026 17:30/);
  assert.equal(result.length.units, 1, 'business update notification should be compact enough for one Hebrew segment in this fixture');
});


test('all operational event templates exist in Hebrew, English and Russian for SMS and WhatsApp', () => {
  const events = [
    'appointment_confirmation',
    'appointment_reminder',
    'appointment_updated',
    'appointment_updated_by_business',
    'appointment_cancelled',
    'waitlist_rejected',
  ] as const;
  const languages = ['he', 'en', 'ru'] as const;

  for (const language of languages) {
    for (const event of events) {
      const details = {
        language,
        businessName: 'BTime Demo',
        serviceName: 'Consultation',
        localDate: '06/12/2026',
        localTime: '16:30',
        managementUrl: 'https://btime.example/t/demo/secure-token',
      };
      const sms = buildAppointmentSms(event, details);
      const whatsapp = buildAppointmentWhatsApp(event, details);
      assert.ok(sms.text.trim().length > 0, language + '/' + event + ' SMS template must not be empty');
      assert.ok(sms.length.units >= 1, language + '/' + event + ' SMS must have a measured quota unit');
      assert.equal(whatsapp.text, sms.text, language + '/' + event + ' WhatsApp preview must reuse localized event copy');
      assert.doesNotMatch(sms.text, /undefined|null/);
      if (event === 'appointment_confirmation') {
        assert.match(sms.text, /secure-token/);
      }
      if (event === 'appointment_updated_by_business') {
        assert.match(sms.text, /BTime Demo/);
      }
      if (event === 'waitlist_rejected') {
        assert.match(sms.text, /BTime Demo/);
        assert.doesNotMatch(sms.text, /secure-token/, 'waitlist rejection must not expose an appointment management link');
      }
    }
  }
});
