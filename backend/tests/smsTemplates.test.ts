import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAppointmentSms, measureSms } from '../src/smsTemplates';

test('SMS length uses one segment for standard GSM-7 and UCS-2 limits', () => {
  assert.equal(measureSms('a'.repeat(160)).fitsSingleUnit, true);
  assert.equal(measureSms('a'.repeat(161)).fitsSingleUnit, false);
  assert.equal(measureSms('א'.repeat(70)).fitsSingleUnit, true);
  assert.equal(measureSms('א'.repeat(71)).fitsSingleUnit, false);
});

test('confirmation keeps the management link and trims optional details to one unit', () => {
  const result = buildAppointmentSms('appointment_confirmation', {
    language: 'he',
    businessName: 'שם עסק ארוך במיוחד',
    serviceName: 'שירות ארוך במיוחד',
    localDate: '02/12',
    localTime: '16:00',
    address: 'רחוב ארוך 123, עיר בישראל',
    managementUrl: 'https://btime.co.il/t/noy-nails/abcdefghijklmnop',
  });
  assert.equal(result.length.fitsSingleUnit, true);
  assert.match(result.text, /https:\/\/btime\.co\.il\/t\/noy-nails\/abcdefghijklmnop/);
  assert.ok(result.omitted.includes('address'));
});
