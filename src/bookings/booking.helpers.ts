/**
 * Shared utilities cho module bookings.
 *
 * CHANGES:
 * - validateFixedScheduleInput: đổi từ check daysDiff → check số occurrences thực tế
 * - getTodayVN(): helper tính "hôm nay" theo múi giờ VN (UTC+7) tránh reject ngày hôm nay
 */

import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FixedScheduleCycle } from './dto/booking.dto';
import { getBusinessNowParts } from '../common/business-time';
import { getCourtReservations, getCourtTrainingRanges, overlaps, trainingConflicts, trainingOverlapsHour } from './court-training-schedule';

export { BUSINESS_TIME_ZONE, getBusinessNowParts } from '../common/business-time';

// ═══════════════════════════════════════════════════════════════
// TYPE EXPORTS
// ═══════════════════════════════════════════════════════════════

export type DbClient = Prisma.TransactionClient | PrismaService;
export const COURT_OPEN_HOUR = 6;
export const COURT_CLOSE_HOUR = 22;

export interface ConflictSlot {
  time: string;
  status: string;
  bookedBy: string | null;
}

export interface SuggestedReplacement {
  courtId: number;
  courtName: string;
  courtType: string;
  timeStart: string;
  timeEnd: string;
}

export interface PreviewOccurrence {
  courtId: number;
  courtName: string;
  amount: number;
  date: string;
  dayLabel: string;
  timeStart: string;
  timeEnd: string;
  hasConflict: boolean;
  conflicts: ConflictSlot[];
  suggestedReplacement: SuggestedReplacement | null;
}

export type FixedScheduleBookingModeValue = 'occurrence_count' | 'date_range';

export interface FixedScheduleRuleInput {
  courtId?: number;
  dayOfWeek?: number;
  dayOfMonth?: number;
  timeStart: string;
  timeEnd: string;
  repeat?: boolean;
  specificDate?: string;
  repeatWeeks?: number;
  repeatUntil?: string;
}

export interface GeneratedFixedOccurrence {
  courtId?: number;
  date: Date;
  dateKey: string;
  dayLabel: string;
  timeStart: string;
  timeEnd: string;
  hours: string[];
  ruleIndex: number;
}

export interface FixedSchedulePlan {
  bookingMode: FixedScheduleBookingModeValue;
  requestedOccurrenceCount?: number;
  startDate: Date;
  endDate: Date;
  rules: FixedScheduleRuleInput[];
  occurrences: GeneratedFixedOccurrence[];
  primaryTimeStart: string;
  primaryTimeEnd: string;
}

// ═══════════════════════════════════════════════════════════════
// DATE HELPERS
// ═══════════════════════════════════════════════════════════════

/**
 * Chuẩn hóa date về 00:00:00 UTC.
 */
export function normalizeDate(value: string | Date): Date {
  const d = typeof value === 'string' ? new Date(value) : new Date(value);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/**
 * FIX: Tính "hôm nay" theo giờ Việt Nam (UTC+7).
 * Tránh trường hợp server UTC reject ngày hôm nay khi user đặt buổi sáng.
 *
 * Ví dụ: 7:00 sáng VN = 0:00 UTC (cùng ngày) → không bị lệch.
 * Ví dụ: 23:00 đêm VN = 16:00 UTC (cùng ngày) → vẫn đúng.
 */
export function getTodayVN(): Date {
  return normalizeDate(getBusinessNowParts().dateToken);
}

/**
 * Format Date → "YYYY-MM-DD"
 */
export function formatDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Label tiếng Việt cho ngày trong tuần.
 */
export function dayLabel(date: Date): string {
  const labels = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  return labels[date.getUTCDay()];
}

/**
 * Cộng N ngày vào date (immutable).
 */
export function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

export function addMonthsClamped(date: Date, months: number): Date {
  const result = new Date(date);
  const originalDay = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(originalDay, lastDay));
  return result;
}

// ═══════════════════════════════════════════════════════════════
// TIME SLOT HELPERS
// ═══════════════════════════════════════════════════════════════

/**
 * Sinh danh sách slot 1 tiếng từ timeStart đến timeEnd.
 * Ví dụ: ("19:00", "21:00") → ["19:00", "20:00"]
 */
export function buildHourSlots(timeStart: string, timeEnd: string): string[] {
  const [sh] = timeStart.split(':').map(Number);
  const [eh] = timeEnd.split(':').map(Number);

  if (eh <= sh) {
    throw new BadRequestException('Giờ kết thúc phải sau giờ bắt đầu');
  }

  const slots: string[] = [];
  for (let h = sh; h < eh; h++) {
    slots.push(`${String(h).padStart(2, '0')}:00`);
  }
  return slots;
}

export function isSlotStartInPast(
  slotDate: Date,
  time: string,
  now: Date = new Date(),
): boolean {
  const slotDateToken = formatDate(slotDate);
  const current = getBusinessNowParts(now);
  if (slotDateToken < current.dateToken) return true;
  if (slotDateToken > current.dateToken) return false;

  const [hour, minute = 0] = time.split(':').map(Number);
  return hour * 60 + minute <= current.minutes;
}

export function assertSlotNotPast(date: Date, time: string): void {
  if (isSlotStartInPast(date, time)) {
    throw new BadRequestException('Khung giờ đã qua, vui lòng chọn khung giờ khác');
  }
}

// ═══════════════════════════════════════════════════════════════
// OCCURRENCE GENERATION
// ═══════════════════════════════════════════════════════════════

function lastDayOfMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function normalizeFixedScheduleRules(input: {
  startDate: string;
  cycle: FixedScheduleCycle;
  rules?: FixedScheduleRuleInput[];
  timeStart?: string;
  timeEnd?: string;
}): FixedScheduleRuleInput[] {
  const start = normalizeDate(input.startDate);
  const rawRules =
    input.rules && input.rules.length > 0
      ? input.rules
      : [
          {
            dayOfWeek: start.getUTCDay(),
            dayOfMonth: start.getUTCDate(),
            timeStart: input.timeStart,
            timeEnd: input.timeEnd,
          },
        ];

  const seen = new Set<string>();

  return rawRules.map((rule, index) => {
    if (!rule.timeStart || !rule.timeEnd) {
      throw new BadRequestException(
        `Rule #${index + 1} thiếu giờ bắt đầu hoặc giờ kết thúc.`,
      );
    }

    buildHourSlots(rule.timeStart, rule.timeEnd);
    const isOneTimeRule = rule.repeat === false || Boolean(rule.specificDate);

    const normalizedRule: FixedScheduleRuleInput = {
      ...(rule.courtId != null && { courtId: rule.courtId }),
      timeStart: rule.timeStart,
      timeEnd: rule.timeEnd,
      repeat: !isOneTimeRule,
    };

    if (input.cycle === FixedScheduleCycle.WEEKLY || isOneTimeRule) {
      const defaultWeeks = isOneTimeRule ? 1 : 4;
      const minWeeks = isOneTimeRule ? 1 : 4;
      const repeatWeeks =
        rule.repeatWeeks === undefined ? defaultWeeks : Number(rule.repeatWeeks);
      if (
        !Number.isInteger(repeatWeeks) ||
        repeatWeeks < minWeeks ||
        repeatWeeks > 52
      ) {
        throw new BadRequestException(
          `Rule #${index + 1} có số tuần lặp không hợp lệ.`,
        );
      }
      normalizedRule.repeatWeeks = repeatWeeks;
      normalizedRule.repeatUntil = rule.repeatUntil;
    }

    if (isOneTimeRule) {
      if (!rule.specificDate) {
        throw new BadRequestException(
          `Rule #${index + 1} thiếu ngày cụ thể cho lịch 1 lần.`,
        );
      }
      const specificDate = normalizeDate(rule.specificDate);
      normalizedRule.specificDate = formatDate(specificDate);
      normalizedRule.dayOfWeek = specificDate.getUTCDay();
      normalizedRule.dayOfMonth = specificDate.getUTCDate();
    } else if (input.cycle === FixedScheduleCycle.WEEKLY) {
      const dayOfWeek =
        rule.dayOfWeek !== undefined
          ? Number(rule.dayOfWeek)
          : start.getUTCDay();
      if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) {
        throw new BadRequestException(
          `Rule #${index + 1} có ngày trong tuần không hợp lệ.`,
        );
      }
      normalizedRule.dayOfWeek = dayOfWeek;
    } else if (input.cycle === FixedScheduleCycle.MONTHLY) {
      const dayOfMonth =
        rule.dayOfMonth !== undefined
          ? Number(rule.dayOfMonth)
          : start.getUTCDate();
      if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
        throw new BadRequestException(
          `Rule #${index + 1} có ngày trong tháng không hợp lệ.`,
        );
      }
      normalizedRule.dayOfMonth = dayOfMonth;
    }

    const identity =
      isOneTimeRule
        ? `o:${normalizedRule.specificDate}:${normalizedRule.timeStart}:${normalizedRule.timeEnd}`
        : input.cycle === FixedScheduleCycle.WEEKLY
        ? `w:${normalizedRule.dayOfWeek}:${normalizedRule.timeStart}:${normalizedRule.timeEnd}`
        : input.cycle === FixedScheduleCycle.MONTHLY
          ? `m:${normalizedRule.dayOfMonth}:${normalizedRule.timeStart}:${normalizedRule.timeEnd}`
          : `d:${normalizedRule.timeStart}:${normalizedRule.timeEnd}`;

    if (seen.has(identity)) {
      throw new BadRequestException(
        `Rule #${index + 1} bị trùng ngày và khung giờ.`,
      );
    }
    seen.add(identity);

    return normalizedRule;
  });
}

function generateDailyOccurrences(
  start: Date,
  end: Date,
  rules: FixedScheduleRuleInput[],
): GeneratedFixedOccurrence[] {
  const occurrences: GeneratedFixedOccurrence[] = [];

  for (
    let cursor = new Date(start);
    cursor <= end;
    cursor = addDays(cursor, 1)
  ) {
    rules.forEach((rule, ruleIndex) => {
      const date = new Date(cursor);
      occurrences.push({
        courtId: rule.courtId,
        date,
        dateKey: formatDate(date),
        dayLabel: dayLabel(date),
        timeStart: rule.timeStart,
        timeEnd: rule.timeEnd,
        hours: buildHourSlots(rule.timeStart, rule.timeEnd),
        ruleIndex,
      });
    });
  }

  return occurrences;
}

function generateWeeklyOccurrences(
  start: Date,
  end: Date,
  rules: FixedScheduleRuleInput[],
): GeneratedFixedOccurrence[] {
  const occurrences: GeneratedFixedOccurrence[] = [];

  for (
    let cursor = new Date(start);
    cursor <= end;
    cursor = addDays(cursor, 1)
  ) {
    rules.forEach((rule, ruleIndex) => {
      if (cursor.getUTCDay() !== rule.dayOfWeek) return;
      const date = new Date(cursor);
      occurrences.push({
        courtId: rule.courtId,
        date,
        dateKey: formatDate(date),
        dayLabel: dayLabel(date),
        timeStart: rule.timeStart,
        timeEnd: rule.timeEnd,
        hours: buildHourSlots(rule.timeStart, rule.timeEnd),
        ruleIndex,
      });
    });
  }

  return occurrences;
}

function generateMonthlyOccurrences(
  start: Date,
  end: Date,
  rules: FixedScheduleRuleInput[],
): GeneratedFixedOccurrence[] {
  const occurrences: GeneratedFixedOccurrence[] = [];
  const cursor = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1),
  );

  while (cursor <= end) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth();
    const lastDay = lastDayOfMonth(year, month);

    rules.forEach((rule, ruleIndex) => {
      const day = Math.min(rule.dayOfMonth ?? start.getUTCDate(), lastDay);
      const date = new Date(Date.UTC(year, month, day));
      if (date < start || date > end) return;
      occurrences.push({
        courtId: rule.courtId,
        date,
        dateKey: formatDate(date),
        dayLabel: dayLabel(date),
        timeStart: rule.timeStart,
        timeEnd: rule.timeEnd,
        hours: buildHourSlots(rule.timeStart, rule.timeEnd),
        ruleIndex,
      });
    });

    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }

  return occurrences;
}

function generateOneTimeOccurrences(
  start: Date,
  end: Date,
  rules: FixedScheduleRuleInput[],
): GeneratedFixedOccurrence[] {
  const occurrences: GeneratedFixedOccurrence[] = [];

  rules.forEach((rule, ruleIndex) => {
    if (!rule.specificDate) return;
    const firstDate = normalizeDate(rule.specificDate);
    if (firstDate < start) {
      throw new BadRequestException(
        `Rule #${ruleIndex + 1} có ngày cụ thể trước ngày bắt đầu.`,
      );
    }
    const repeatWeeks = rule.repeatWeeks ?? 1;

    for (
      let cursor = new Date(firstDate), seen = 0;
      cursor <= end && seen < repeatWeeks;
      cursor = addDays(cursor, 7)
    ) {
      occurrences.push({
        courtId: rule.courtId,
        date: new Date(cursor),
        dateKey: formatDate(cursor),
        dayLabel: dayLabel(cursor),
        timeStart: rule.timeStart,
        timeEnd: rule.timeEnd,
        hours: buildHourSlots(rule.timeStart, rule.timeEnd),
        ruleIndex,
      });
      seen += 1;
    }
  });

  return occurrences;
}

export function resolveFixedSchedulePlan(input: {
  startDate: string;
  endDate?: string;
  cycle: FixedScheduleCycle;
  bookingMode?: FixedScheduleBookingModeValue;
  occurrenceCount?: number;
  rules?: FixedScheduleRuleInput[];
  timeStart?: string;
  timeEnd?: string;
}): FixedSchedulePlan {
  const start = normalizeDate(input.startDate);
  const today = getTodayVN();

  if (start < today) {
    throw new BadRequestException('Ngày bắt đầu phải từ hôm nay trở đi');
  }

  const rules = normalizeFixedScheduleRules(input);
  const repeatingRules = rules.filter((rule) => rule.repeat !== false);
  const oneTimeRules = rules.filter((rule) => rule.repeat === false);
  const bookingMode: FixedScheduleBookingModeValue =
    input.bookingMode ??
    (input.occurrenceCount ? 'occurrence_count' : 'date_range');

  let end: Date;
  let requestedOccurrenceCount: number | undefined;

  if (bookingMode === 'occurrence_count') {
    requestedOccurrenceCount = Number(input.occurrenceCount);
    if (
      !Number.isInteger(requestedOccurrenceCount) ||
      requestedOccurrenceCount < 1 ||
      requestedOccurrenceCount > 1000
    ) {
      throw new BadRequestException('Số buổi phải nằm trong khoảng 1 - 1000.');
    }

    end =
      input.cycle === FixedScheduleCycle.WEEKLY
        ? addDays(start, 7 * 104)
        : input.cycle === FixedScheduleCycle.MONTHLY
          ? addMonthsClamped(start, 60)
          : addDays(start, 104);
  } else {
    if (!input.endDate) {
      throw new BadRequestException('Vui lòng chọn ngày kết thúc.');
    }
    end = normalizeDate(input.endDate);
    if (end <= start) {
      throw new BadRequestException('Ngày kết thúc phải sau ngày bắt đầu');
    }
  }

  let repeatingOccurrences =
    input.cycle === FixedScheduleCycle.WEEKLY
      ? generateWeeklyOccurrences(start, end, repeatingRules)
      : input.cycle === FixedScheduleCycle.MONTHLY
        ? generateMonthlyOccurrences(start, end, repeatingRules)
        : generateDailyOccurrences(start, end, repeatingRules);

  const oneTimeOccurrences = generateOneTimeOccurrences(
    start,
    end,
    oneTimeRules,
  );

  if (bookingMode === 'occurrence_count') {
    if (input.cycle === FixedScheduleCycle.WEEKLY) {
      const seenByRule = new Map<number, number>();
      repeatingOccurrences = repeatingOccurrences.filter((occurrence) => {
        const rule = repeatingRules[occurrence.ruleIndex];
        const limit = rule?.repeatWeeks ?? requestedOccurrenceCount ?? 52;
        const seen = seenByRule.get(occurrence.ruleIndex) ?? 0;
        if (seen >= limit) return false;
        seenByRule.set(occurrence.ruleIndex, seen + 1);
        return true;
      });
    } else {
      const repeatingTarget = Math.max(
        (requestedOccurrenceCount ?? 0) - oneTimeOccurrences.length,
        0,
      );
      if (repeatingOccurrences.length < repeatingTarget) {
        throw new BadRequestException(
          `KhÃ´ng thá»ƒ sinh Ä‘á»§ ${requestedOccurrenceCount} buá»•i tá»« cáº¥u hÃ¬nh Ä‘Ã£ chá»n.`,
        );
      }
      repeatingOccurrences = repeatingOccurrences.slice(0, repeatingTarget);
    }
  }

  let occurrences = [...repeatingOccurrences, ...oneTimeOccurrences];

  occurrences.sort(
    (a, b) =>
      a.date.getTime() - b.date.getTime() ||
      a.timeStart.localeCompare(b.timeStart),
  );

  const occurrencesByDate = new Map<string, GeneratedFixedOccurrence[]>();
  for (const occurrence of occurrences) {
    const sameDateOccurrences = occurrencesByDate.get(occurrence.dateKey) ?? [];
    const duplicated = sameDateOccurrences.find((item) =>
      item.hours.some((hour) => occurrence.hours.includes(hour)),
    );
    if (duplicated) {
      throw new BadRequestException(
        `Buổi ${occurrence.dateKey} ${occurrence.timeStart}-${occurrence.timeEnd} bị trùng với ${duplicated.timeStart}-${duplicated.timeEnd}.`,
      );
    }
    sameDateOccurrences.push(occurrence);
    occurrencesByDate.set(occurrence.dateKey, sameDateOccurrences);
  }

  if (bookingMode === 'occurrence_count') {
    if (occurrences.length < requestedOccurrenceCount!) {
      throw new BadRequestException(
        `Không thể sinh đủ ${requestedOccurrenceCount} buổi từ cấu hình đã chọn.`,
      );
    }
    end = occurrences[occurrences.length - 1].date;
  }

  const minimum = repeatingRules.length > 0 && oneTimeRules.length === 0
    ? input.cycle === FixedScheduleCycle.WEEKLY
      ? 4
      : 2
    : 1;
  if (occurrences.length < minimum) {
    throw new BadRequestException(
      `Gói ${
        input.cycle === FixedScheduleCycle.WEEKLY
          ? 'theo tuần'
          : input.cycle === FixedScheduleCycle.MONTHLY
            ? 'theo tháng'
            : 'theo ngày'
      } tối thiểu ${minimum} buổi. Hiện tại chỉ có ${occurrences.length} buổi.`,
    );
  }

  return {
    bookingMode,
    requestedOccurrenceCount,
    startDate: start,
    endDate: end,
    rules,
    occurrences,
    primaryTimeStart: rules[0].timeStart,
    primaryTimeEnd: rules[0].timeEnd,
  };
}

// ═══════════════════════════════════════════════════════════════
// VALIDATION
// ═══════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════
// CODE GENERATORS
// ═══════════════════════════════════════════════════════════════

/**
 * Sinh invoice code: {PREFIX}-YYYYMMDD-XXXX
 */
export const DOCUMENT_CODE_PATTERN = /^(MB|BK|FS|OD|SO)-\d{8}-\d{4}$/i;

export function invoiceCode(prefix: string, seq?: number, date: Date = new Date()): string {
  const cleanPrefix = String(prefix || '').trim().toUpperCase();
  if (!/^(MB|BK|FS|OD|SO)$/.test(cleanPrefix)) {
    throw new BadRequestException('Prefix mã chứng từ không hợp lệ');
  }

  const datePart = formatDate(date).replace(/-/g, '');
  const numericSeq = typeof seq === 'number'
    ? seq
    : Math.floor(Math.random() * 10000);
  const seqPart = String(Math.max(0, numericSeq) % 10000).padStart(4, '0');
  return `${cleanPrefix}-${datePart}-${seqPart}`;
}

export function fallbackDocumentCode(
  prefix: string,
  source: { id?: string | null; createdAt?: Date | string | null },
): string {
  const date = source.createdAt ? new Date(source.createdAt) : new Date();
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const normalized = String(source.id || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  let seq = 0;
  for (const ch of normalized) {
    seq = (seq * 31 + ch.charCodeAt(0)) % 10000;
  }
  return invoiceCode(prefix, seq, safeDate);
}

export async function nextInvoiceCode(
  client: DbClient,
  prefix: 'MB' | 'BK' | 'FS' | 'OD' | 'SO',
  date: Date = new Date(),
): Promise<string> {
  const datePart = formatDate(date).replace(/-/g, '');
  const codePrefix = `${prefix}-${datePart}-`;
  const latest = await client.invoice.findFirst({
    where: { code: { startsWith: codePrefix } },
    select: { code: true },
    orderBy: { code: 'desc' },
  });

  const parsedLatestSeq = latest?.code ? Number.parseInt(latest.code.slice(-4), 10) : 0;
  const latestSeq = Number.isFinite(parsedLatestSeq) ? parsedLatestSeq : 0;
  for (let seq = latestSeq + 1; seq <= 9999; seq++) {
    const code = invoiceCode(prefix, seq, date);
    const existing = await client.invoice.findFirst({
      where: { code },
      select: { id: true },
    });
    if (!existing) return code;
  }

  throw new BadRequestException(`Đã hết dải mã ${prefix} trong ngày ${datePart}`);
}

// ═══════════════════════════════════════════════════════════════
// DB-DEPENDENT HELPER
// ═══════════════════════════════════════════════════════════════

/**
 * Check slot conflict cho 1 court ở 1 ngày + danh sách giờ.
 */
export async function checkSlotConflict(
  client: DbClient,
  courtId: number,
  date: Date,
  hours: string[],
  requestedRange?: { timeStart: string; timeEnd: string },
  excludedBookingId?: string,
): Promise<ConflictSlot[]> {
  const [reserved, training, reservations] = await Promise.all([
    client.courtSlot.findMany({
      where: {
        courtId,
        slotDate: date,
        time: { in: hours },
        status: { in: ['booked', 'hold'] },
        OR: [
          { bookingId: null },
          { booking: { is: { id: excludedBookingId ? { not: excludedBookingId } : undefined, status: { not: 'cancelled' } } } },
        ],
      },
      select: { time: true, status: true, bookedBy: true },
    }),
    getCourtTrainingRanges(client, date, { courtId }),
    getCourtReservations(client, courtId, date, excludedBookingId),
  ]);
  const reservedTimes = new Set(reserved.map((slot) => slot.time));
  const exactConflicts = reservations.flatMap((entry) => {
    if (requestedRange && !overlaps(entry, requestedRange)) return [];
    const times = hours.filter((time) => trainingOverlapsHour(entry, time));
    if (times.some((time) => reservedTimes.has(time))) return [];
    if (times.length === 0 && !requestedRange) return [];
    return [{ time: times[0] ?? entry.timeStart, status: entry.kind === 'hold' ? 'hold' : 'booked', bookedBy: entry.label }];
  });
  return [...reserved, ...exactConflicts, ...trainingConflicts(training, hours, requestedRange)];
}

export const HOLD_EXPIRES_MINUTES = 5;

export async function expireStaleBookingHolds(
  client: DbClient,
  now: Date = new Date(),
): Promise<number> {
  const expiresBefore = new Date(now.getTime() - HOLD_EXPIRES_MINUTES * 60 * 1000);
  const where: any = {
    status: 'hold',
    createdAt: { lt: expiresBefore },
    booking: {
      is: {
        status: 'pending',
        fixedScheduleId: null,
        fixedOccurrenceId: null,
      },
    },
  };

  const staleSlots = await client.courtSlot.findMany({
    where,
    select: { bookingId: true },
  }) || [];
  const staleUnpaidBookings = await client.booking.findMany({
    where: {
      status: 'pending',
      createdAt: { lt: expiresBefore },
      fixedScheduleId: null,
      fixedOccurrenceId: null,
      invoices: { some: { status: 'unpaid' } },
    },
    select: { id: true },
  }) || [];
  const bookingIds = Array.from(
    new Set([
      ...(staleSlots.map((slot) => slot.bookingId).filter(Boolean) as string[]),
      ...staleUnpaidBookings.map((booking) => booking.id),
    ]),
  );

  if (bookingIds.length === 0) return 0;

  const deletedSlots = await client.courtSlot.deleteMany({
    where: {
      OR: [
        where,
        { bookingId: { in: bookingIds }, status: 'hold' },
      ],
    },
  });

  await client.booking.updateMany({
    where: {
      id: { in: bookingIds },
      status: 'pending',
      fixedScheduleId: null,
      fixedOccurrenceId: null,
    },
    data: { status: 'cancelled' },
  });

  await client.invoice.updateMany({
    where: {
      bookingId: { in: bookingIds },
      status: 'unpaid',
    },
    data: { status: 'cancelled' },
  });

  return deletedSlots.count;
}
