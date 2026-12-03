export type SmsLanguage = 'he' | 'en' | 'ru';
export type SmsEvent = 'appointment_confirmation' | 'appointment_reminder' | 'appointment_updated' | 'appointment_updated_by_business' | 'appointment_cancelled';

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
    appointment_confirmation: (d) => 'שלום' + (d.customerName ? ' ' + d.customerName : '') + ',\n\nפרטי התור שקבעת\nנקבע לך תור בעסק ' + d.businessName + ', לשירות ' + (d.serviceName || 'שירות') + ', ביום ' + d.localDate + ' בשעה ' + d.localTime + '.\n\nלצפייה בפרטי התור 👇\n' + (d.managementUrl || ''),
    appointment_reminder: (d) => 'תזכורת: התור שלך ב-' + d.localDate + ' בשעה ' + d.localTime + '.',
    appointment_updated: (d) => 'התור שלך עודכן ל-' + d.localDate + ' בשעה ' + d.localTime + '.',
    appointment_updated_by_business: (d) => 'העסק ' + d.businessName + ' עדכן את מועד התור שלך ל-' + d.localDate + ' בשעה ' + d.localTime + '.',
    appointment_cancelled: (d) => 'התור שלך ל-' + d.localDate + ' בשעה ' + d.localTime + ' בוטל.',
  },
  en: {
    appointment_confirmation: (d) => 'Hello' + (d.customerName ? ' ' + d.customerName : '') + ',\n\nYour appointment details\nYour appointment at ' + d.businessName + ', for the service ' + (d.serviceName || 'a service') + ', is booked for ' + d.localDate + ' at ' + d.localTime + '.\n\nView your appointment 👇\n' + (d.managementUrl || ''),
    appointment_reminder: (d) => 'Reminder: your appointment is ' + d.localDate + ' at ' + d.localTime + '.',
    appointment_updated: (d) => 'Your appointment was updated to ' + d.localDate + ' at ' + d.localTime + '.',
    appointment_updated_by_business: (d) => d.businessName + ' has updated your appointment to ' + d.localDate + ' at ' + d.localTime + '.',
    appointment_cancelled: (d) => 'Your appointment on ' + d.localDate + ' at ' + d.localTime + ' was cancelled.',
  },
  ru: {
    appointment_confirmation: (d) => 'Здравствуйте' + (d.customerName ? ', ' + d.customerName : '') + '!\n\nИнформация о записи\nВы записаны в бизнес ' + d.businessName + '. Услуга: ' + (d.serviceName || 'услуга') + '. Дата: ' + d.localDate + ', время: ' + d.localTime + '.\n\nПосмотреть запись 👇\n' + (d.managementUrl || ''),
    appointment_reminder: (d) => 'Напоминание: запись ' + d.localDate + ' в ' + d.localTime + '.',
    appointment_updated: (d) => 'Ваша запись изменена: ' + d.localDate + ', ' + d.localTime + '.',
    appointment_updated_by_business: (d) => d.businessName + ' изменила время вашей записи: ' + d.localDate + ', ' + d.localTime + '.',
    appointment_cancelled: (d) => 'Запись на ' + d.localDate + ', ' + d.localTime + ' отменена.',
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
