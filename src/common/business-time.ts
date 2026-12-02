export const BUSINESS_TIME_ZONE = 'Asia/Ho_Chi_Minh';
export const BUSINESS_DAY_MS = 24 * 60 * 60 * 1000;

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function getBusinessNowParts(now = new Date()): { dateToken: string; minutes: number } {
  const parts = formatter.formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  return {
    dateToken: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

export function businessDayStart(dateToken: string): Date {
  return new Date(`${dateToken}T00:00:00.000+07:00`);
}

const businessDateFormatter = new Intl.DateTimeFormat('vi-VN', {
  timeZone: BUSINESS_TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric',
});
const businessClockFormatter = new Intl.DateTimeFormat('vi-VN', {
  timeZone: BUSINESS_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function formatBusinessDate(date: Date): string {
  return businessDateFormatter.format(date);
}

export function formatBusinessDateTime(date: Date): string {
  return `${formatBusinessDate(date)} · ${businessClockFormatter.format(date)}`;
}
