export type SmsLanguage = 'he' | 'en' | 'ru';
export type SmsEvent = 'appointment_confirmation' | 'appointment_reminder' | 'appointment_updated' | 'appointment_updated_by_business' | 'appointment_cancelled' | 'waitlist_rejected';

export interface AppointmentSmsDetails {
  language: SmsLanguage;
  businessName: string;
  customerName?: string | null;
  serviceName?: string | null;
  localDate: string;
  localTime: string;
  address?: string | null;
  managementUrl?: string | null;
}

export interface SmsLength {
  encoding: 'GSM-7' | 'UCS-2';
  units: number;
  singleUnitLimit: number;
  fitsSingleUnit: boolean;
}

const GSM_BASIC = new Set(Array.from(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\u001bÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
));
const GSM_EXTENSION = new Set(Array.from("^{}\\[~]|€"));

export function measureSms(text: string): SmsLength {
  let septets = 0;
  let gsm = true;
  for (const character of Array.from(text)) {
    if (GSM_BASIC.has(character)) septets += 1;
    else if (GSM_EXTENSION.has(character)) septets += 2;
    else { gsm = false; break; }
  }
  if (gsm) {
    return { encoding: 'GSM-7', units: septets <= 160 ? 1 : Math.ceil(septets / 153), singleUnitLimit: 160, fitsSingleUnit: septets <= 160 };
  }
  const codeUnits = text.length;
  return { encoding: 'UCS-2', units: codeUnits <= 70 ? 1 : Math.ceil(codeUnits / 67), singleUnitLimit: 70, fitsSingleUnit: codeUnits <= 70 };
}

const copy: Record<SmsLanguage, Record<SmsEvent, (d: AppointmentSmsDetails) => string>> = {
  he: {
    appointment_confirmation: (d) => 'התור ב' + d.businessName + ' ל' + (d.serviceName || 'שירות') + ' נקבע ל-' + d.localDate + ' ' + d.localTime + '. לפרטים ולניהול: ' + (d.managementUrl || ''),
    appointment_reminder: (d) => 'תזכורת: התור שלך ב-' + d.localDate + ' בשעה ' + d.localTime + '.',
    appointment_updated: (d) => 'התור שלך עודכן ל-' + d.localDate + ' בשעה ' + d.localTime + '.',
    appointment_updated_by_business: (d) => 'העסק ' + d.businessName + ' עדכן את התור ל-' + d.localDate + ' ' + d.localTime + '.',
    appointment_cancelled: (d) => 'התור ב' + d.businessName + ' ל-' + d.localDate + ' ' + d.localTime + ' בוטל.',
    waitlist_rejected: (d) => 'בקשתך להצטרף לרשימת ההמתנה ב' + d.businessName + ' לא אושרה.',
  },
  en: {
    appointment_confirmation: (d) => 'Your ' + (d.serviceName || 'appointment') + ' at ' + d.businessName + ' is booked for ' + d.localDate + ' ' + d.localTime + '. Details/manage: ' + (d.managementUrl || ''),
    appointment_reminder: (d) => 'Reminder: your appointment is ' + d.localDate + ' at ' + d.localTime + '.',
    appointment_updated: (d) => 'Your appointment was updated to ' + d.localDate + ' at ' + d.localTime + '.',
    appointment_updated_by_business: (d) => d.businessName + ' updated your appointment to ' + d.localDate + ' ' + d.localTime + '.',
    appointment_cancelled: (d) => 'Your appointment at ' + d.businessName + ' on ' + d.localDate + ' ' + d.localTime + ' was cancelled.',
    waitlist_rejected: (d) => 'Your waitlist request at ' + d.businessName + ' was not approved.',
  },
  ru: {
    appointment_confirmation: (d) => 'Вы записаны в ' + d.businessName + ' на ' + (d.serviceName || 'услугу') + ': ' + d.localDate + ' ' + d.localTime + '. Подробнее и управление: ' + (d.managementUrl || ''),
    appointment_reminder: (d) => 'Напоминание: запись ' + d.localDate + ' в ' + d.localTime + '.',
    appointment_updated: (d) => 'Ваша запись изменена: ' + d.localDate + ', ' + d.localTime + '.',
    appointment_updated_by_business: (d) => d.businessName + ' изменила вашу запись: ' + d.localDate + ' ' + d.localTime + '.',
    appointment_cancelled: (d) => 'Запись на ' + d.localDate + ', ' + d.localTime + ' отменена.',
    waitlist_rejected: (d) => 'Ваша заявка в список ожидания в ' + d.businessName + ' не была одобрена.',
  },
};

/**
 * Builds the complete transactional message and reports its SMS segment count.
 * Multi-segment messages remain valid; monthly quota governs future delivery.
 */
export function buildAppointmentSms(event: SmsEvent, details: AppointmentSmsDetails): {
  text: string;
  length: SmsLength;
  omitted: string[];
} {
  const text = copy[details.language][event](details);
  return { text, length: measureSms(text), omitted: [] };
}

/**
 * WhatsApp uses the same event/language content model but does not use SMS
 * segment accounting. This is preview-only content: production delivery must
 * use the approved Meta message-template rules for the selected conversation.
 */
export function buildAppointmentWhatsApp(event: SmsEvent, details: AppointmentSmsDetails): { text: string } {
  return { text: copy[details.language][event](details) };
}
