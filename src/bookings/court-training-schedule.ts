import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  BUSINESS_DAY_MS,
  businessDayStart,
  getBusinessNowParts,
} from '../common/business-time';

type TimeRange = { timeStart: string; timeEnd: string };
type CourtTrainingRange = TimeRange & { courtId: number; className: string };
type CourtScope =
  | { courtId: number; branchId?: never }
  | { courtId?: never; branchId: number };
type WeeklyRange = TimeRange & { weekdays: number[] };
type TrainingRange = WeeklyRange | (TimeRange & { date: Date });
type TrainingScope = {
  courtId: number | null;
  coachId?: string | null;
  classId?: number;
  trialLessonId?: number;
};
type ReservationDates = Date | { gte: Date; lt?: Date };
type ScheduleEntry = TimeRange & {
  kind: 'training' | 'fixed' | 'booking' | 'hold';
  label: string;
  resource: 'court' | 'coach' | 'both';
};
type DatedEntry = ScheduleEntry & { date: string };

function minutes(time: string) {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

export function overlaps(first: TimeRange, second: TimeRange) {
  return (
    minutes(first.timeStart) < minutes(second.timeEnd) &&
    minutes(second.timeStart) < minutes(first.timeEnd)
  );
}

export function trainingOverlapsHour(range: TimeRange, hour: string) {
  const start = minutes(hour);
  return (
    minutes(range.timeStart) < start + 60 && start < minutes(range.timeEnd)
  );
}

export function assertTrainingTime(range: TimeRange) {
  const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (
    !validTime.test(range.timeStart) ||
    !validTime.test(range.timeEnd) ||
    minutes(range.timeStart) >= minutes(range.timeEnd)
  ) {
    throw new BadRequestException(
      'Giờ kết thúc buổi học phải sau giờ bắt đầu và đúng định dạng HH:mm',
    );
  }
}

export async function lockCourts(
  tx: Prisma.TransactionClient,
  courtIds: number[],
) {
  // Booking and training transactions take the same locks before checking availability.
  await tx.$queryRaw`SELECT id FROM courts WHERE id IN (${Prisma.join(courtIds)}) ORDER BY id FOR NO KEY UPDATE`;
}

export async function lockTrainingResources(
  tx: Prisma.TransactionClient,
  scope: TrainingScope,
) {
  if (scope.coachId) {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${scope.coachId}::uuid FOR NO KEY UPDATE`;
  }
  if (scope.courtId) await lockCourts(tx, [scope.courtId]);
}

function meetsOn(weekdays: Prisma.JsonValue, day: number) {
  return (
    Array.isArray(weekdays) &&
    weekdays.some((weekday) => Number(weekday) === day)
  );
}

export async function getCourtTrainingRanges(
  db: Prisma.TransactionClient,
  date: Date,
  scope: CourtScope,
): Promise<CourtTrainingRange[]> {
  const court = {
    is: scope.courtId ? { id: scope.courtId } : { branchId: scope.branchId },
  };
  const today = new Date(getBusinessNowParts().dateToken);
  const [classes, sessions, trials] = await Promise.all([
    date >= today
      ? db.trainingClass.findMany({
          where: { isActive: true, court },
          select: {
            courtId: true,
            name: true,
            weekdays: true,
            timeStart: true,
            timeEnd: true,
          },
        })
      : [],
    db.classSession.findMany({
      where: {
        sessionDate: date,
        status: { not: 'cancelled' },
        court,
      },
      select: {
        courtId: true,
        class: { select: { name: true } },
        timeStart: true,
        timeEnd: true,
      },
    }),
    db.trainingTrialLesson.findMany({
      where: {
        isPublished: true,
        deletedAt: null,
        court,
        startsAt: trialStartDates(date),
      },
      select: { courtId: true, title: true, startsAt: true, endsAt: true },
    }),
  ]);

  return [
    ...classes.flatMap(({ courtId, name, weekdays, timeStart, timeEnd }) =>
      courtId !== null && meetsOn(weekdays, date.getUTCDay())
        ? [{ courtId, className: name, timeStart, timeEnd }]
        : [],
    ),
    ...sessions.flatMap(({ courtId, class: cls, timeStart, timeEnd }) =>
      courtId !== null
        ? [{ courtId, className: cls.name, timeStart, timeEnd }]
        : [],
    ),
    ...trials.flatMap(({ courtId, title, startsAt, endsAt }) => {
      if (courtId === null) return [];
      const { timeStart, timeEnd } = getTrialScheduleRange(startsAt, endsAt);
      return [{ courtId, className: title, timeStart, timeEnd }];
    }),
  ];
}

export function trainingConflicts(
  ranges: CourtTrainingRange[],
  hours: string[],
  requestedRange?: TimeRange,
) {
  return ranges.flatMap((range) => {
    if (requestedRange) {
      return overlaps(range, requestedRange)
        ? [
            {
              time: range.timeStart,
              status: 'training' as const,
              bookedBy: 'Lịch học',
            },
          ]
        : [];
    }
    return hours
      .filter((hour) => trainingOverlapsHour(range, hour))
      .map((time) => ({
        time,
        status: 'training' as const,
        bookedBy: 'Lịch học',
      }));
  });
}

function dateToken(date: Date) {
  return date.toISOString().slice(0, 10);
}

function trialStartDates(dates: ReservationDates) {
  if (!(dates instanceof Date)) {
    return {
      gte: businessDayStart(dateToken(dates.gte)),
      lt: dates.lt ? businessDayStart(dateToken(dates.lt)) : undefined,
    };
  }
  const start = businessDayStart(dateToken(dates));
  return { gte: start, lt: new Date(start.getTime() + BUSINESS_DAY_MS) };
}

function clockTime(total: number) {
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function getTrialScheduleRange(startsAt: Date, endsAt: Date) {
  const start = getBusinessNowParts(startsAt);
  const end = getBusinessNowParts(endsAt);
  return {
    date: new Date(start.dateToken),
    timeStart: clockTime(start.minutes),
    timeEnd: clockTime(end.minutes),
    sameDay: start.dateToken === end.dateToken,
  };
}

function nextHour(time: string) {
  return clockTime(minutes(time) + 60);
}

export async function getCourtReservations(
  db: Prisma.TransactionClient,
  courtId: number,
  dates: ReservationDates,
  excludedBookingId?: string,
): Promise<DatedEntry[]> {
  const [bookings, standaloneSlots, occurrences] = await Promise.all([
    db.booking.findMany({
      where: {
        id: excludedBookingId ? { not: excludedBookingId } : undefined,
        courtId,
        bookingDate: dates,
        status: { not: 'cancelled' },
      },
      select: {
        bookingDate: true,
        timeStart: true,
        timeEnd: true,
        fixedScheduleId: true,
        fixedOccurrenceId: true,
        status: true,
        slots: { select: { time: true } },
      },
    }),
    db.courtSlot.findMany({
      where: {
        courtId,
        slotDate: dates,
        bookingId: null,
        status: { in: ['hold', 'booked'] },
      },
      select: { slotDate: true, time: true, status: true },
    }),
    db.fixedScheduleOccurrence.findMany({
      where: {
        courtId,
        occurrenceDate: dates,
        status: { in: ['scheduled', 'rescheduled', 'completed'] },
        booking: { is: null },
        fixedSchedule: { status: { not: 'cancelled' } },
      },
      select: { occurrenceDate: true, timeStart: true, timeEnd: true },
    }),
  ]);

  return [
    ...bookings.map(
      ({
        bookingDate,
        timeStart,
        timeEnd,
        fixedScheduleId,
        fixedOccurrenceId,
        status,
        slots,
      }): DatedEntry => {
        const fixed = Boolean(fixedScheduleId || fixedOccurrenceId);
        return {
          date: dateToken(bookingDate),
          timeStart,
          timeEnd:
            timeEnd ??
            nextHour(
              (slots ?? []).reduce(
                (last, slot) => (slot.time > last ? slot.time : last),
                timeStart,
              ),
            ),
          kind: fixed ? 'fixed' : status === 'pending' ? 'hold' : 'booking',
          label: fixed
            ? 'Lịch cố định'
            : status === 'pending'
              ? 'Đặt sân lẻ đang giữ chỗ'
              : 'Đặt sân lẻ',
          resource: 'court',
        };
      },
    ),
    ...standaloneSlots.map(
      ({ slotDate, time, status }): DatedEntry => ({
        date: dateToken(slotDate),
        timeStart: time,
        timeEnd: nextHour(time),
        kind: status === 'hold' ? 'hold' : 'booking',
        label: status === 'hold' ? 'Sân đang giữ chỗ' : 'Sân đã đặt',
        resource: 'court',
      }),
    ),
    ...occurrences.map(
      ({ occurrenceDate, timeStart, timeEnd }): DatedEntry => ({
        date: dateToken(occurrenceDate),
        timeStart,
        timeEnd,
        kind: 'fixed',
        label: 'Lịch cố định',
        resource: 'court',
      }),
    ),
  ];
}

async function readTrainingSchedule(
  db: Prisma.TransactionClient,
  scope: TrainingScope,
  range: TrainingRange,
  dates: ReservationDates,
) {
  const { courtId, coachId, classId, trialLessonId } = scope;
  const classScope: Prisma.TrainingClassWhereInput[] = [];
  const sessionScope: Prisma.ClassSessionWhereInput[] = [];
  if (courtId !== null) {
    classScope.push({ courtId });
    sessionScope.push({ courtId });
  }
  if (coachId) {
    classScope.push({ coachId });
    sessionScope.push({ class: { coachId } });
  }
  const [reservations, classes, sessions, trials] = await Promise.all([
    courtId === null ? [] : getCourtReservations(db, courtId, dates),
    db.trainingClass.findMany({
      where: {
        isActive: true,
        id: classId === undefined ? undefined : { not: classId },
        OR: classScope,
      },
      select: {
        name: true,
        weekdays: true,
        timeStart: true,
        timeEnd: true,
        courtId: true,
        coachId: true,
        court: { select: { name: true } },
      },
    }),
    db.classSession.findMany({
      where: {
        sessionDate: dates,
        status: { not: 'cancelled' },
        OR: sessionScope,
      },
      select: {
        classId: true,
        sessionDate: true,
        timeStart: true,
        timeEnd: true,
        courtId: true,
        court: { select: { name: true } },
        class: { select: { name: true, coachId: true } },
      },
    }),
    db.trainingTrialLesson.findMany({
      where: {
        id: trialLessonId === undefined ? undefined : { not: trialLessonId },
        isPublished: true,
        deletedAt: null,
        startsAt: trialStartDates(dates),
        OR: [
          ...(courtId === null ? [] : [{ courtId }]),
          ...(coachId ? [{ coachId }] : []),
        ],
      },
      select: {
        title: true,
        startsAt: true,
        endsAt: true,
        courtId: true,
        coachId: true,
        court: { select: { name: true } },
      },
    }),
  ]);

  function lesson(
    name: string,
    time: TimeRange,
    entryCourt: number | null,
    entryCoach: string | null,
    courtName?: string,
  ): ScheduleEntry {
    const sameCourt = courtId !== null && courtId === entryCourt;
    return {
      timeStart: time.timeStart,
      timeEnd: time.timeEnd,
      kind: 'training',
      resource: sameCourt
        ? coachId && coachId === entryCoach
          ? 'both'
          : 'court'
        : 'coach',
      label: !sameCourt && courtName ? `${name} · ${courtName}` : name,
    };
  }

  const recurring = classes.flatMap((cls) =>
    Array.from({ length: 7 }, (_, day) => day)
      .filter((day) => meetsOn(cls.weekdays, day))
      .map((weekday) => ({
        ...lesson(cls.name, cls, cls.courtId, cls.coachId, cls.court?.name),
        weekday,
      })),
  );
  const dated = [
    ...reservations,
    ...sessions.flatMap((session) => {
      // Attendance for the same weekly class represents that occurrence of the recurring slot.
      if (
        'weekdays' in range &&
        classId !== undefined &&
        session.classId === classId &&
        session.courtId === courtId &&
        range.weekdays.includes(session.sessionDate.getUTCDay()) &&
        session.timeStart === range.timeStart &&
        session.timeEnd === range.timeEnd
      )
        return [];
      return [
        {
          ...lesson(
            session.class.name,
            session,
            session.courtId,
            session.class.coachId,
            session.court?.name,
          ),
          date: dateToken(session.sessionDate),
        },
      ];
    }),
    ...trials.map((trial) => {
      const trialRange = getTrialScheduleRange(trial.startsAt, trial.endsAt);
      return {
        ...lesson(
          `Học thử · ${trial.title}`,
          trialRange,
          trial.courtId,
          trial.coachId,
          trial.court?.name,
        ),
        date: dateToken(trialRange.date),
      };
    }),
  ];
  return { recurring, dated };
}

function compareEntries(a: DatedEntry, b: DatedEntry) {
  return a.date.localeCompare(b.date) || a.timeStart.localeCompare(b.timeStart);
}

function uniqueEntries(entries: DatedEntry[]) {
  return Array.from(
    new Map(entries.map((entry) => [JSON.stringify(entry), entry])).values(),
  ).sort(compareEntries);
}

function occurrencesInWeek(
  recurring: Awaited<ReturnType<typeof readTrainingSchedule>>['recurring'],
  weekStart: Date,
) {
  return recurring.map(
    ({ weekday, ...entry }): DatedEntry => ({
      ...entry,
      date: dateToken(
        new Date(
          weekStart.getTime() +
            ((weekday - weekStart.getUTCDay() + 7) % 7) * BUSINESS_DAY_MS,
        ),
      ),
    }),
  );
}

function findTrainingConflicts(
  schedule: Awaited<ReturnType<typeof readTrainingSchedule>>,
  range: TrainingRange,
  now: ReturnType<typeof getBusinessNowParts>,
) {
  if ('date' in range) {
    const recurring =
      dateToken(range.date) >= now.dateToken
        ? occurrencesInWeek(schedule.recurring, range.date)
        : [];
    return uniqueEntries(
      [...recurring, ...schedule.dated].filter(
        (entry) =>
          entry.date === dateToken(range.date) && overlaps(entry, range),
      ),
    );
  }

  const firstDay = new Date(now.dateToken);
  const dated = schedule.dated.filter(
    (entry) =>
      (entry.date > now.dateToken ||
        (entry.date === now.dateToken &&
          Math.min(minutes(range.timeEnd), minutes(entry.timeEnd)) >
            now.minutes)) &&
      range.weekdays.includes(new Date(entry.date).getUTCDay()) &&
      overlaps(entry, range),
  );
  const recurring = occurrencesInWeek(
    schedule.recurring.filter(
      (entry) =>
        range.weekdays.includes(entry.weekday) && overlaps(entry, range),
    ),
    firstDay,
  ).map((entry) =>
    entry.date === now.dateToken &&
    Math.min(minutes(entry.timeEnd), minutes(range.timeEnd)) <= now.minutes
      ? {
          ...entry,
          date: dateToken(new Date(firstDay.getTime() + 7 * BUSINESS_DAY_MS)),
        }
      : entry,
  );
  return uniqueEntries([...recurring, ...dated]);
}

export async function getTrainingSchedulePreview(
  db: Prisma.TransactionClient,
  scope: TrainingScope,
  range: TrainingRange,
  weekStart: Date,
) {
  const now = getBusinessNowParts();
  const today = new Date(now.dateToken);
  const weekEnd = new Date(weekStart.getTime() + 7 * BUSINESS_DAY_MS);
  const dates = 'date' in range
    ? {
        gte: new Date(Math.min(weekStart.getTime(), range.date.getTime())),
        lt: new Date(Math.max(weekEnd.getTime(), range.date.getTime() + BUSINESS_DAY_MS)),
      }
    : { gte: weekStart < today ? weekStart : today };
  const schedule = await readTrainingSchedule(db, scope, range, dates);
  const entries = uniqueEntries([
    ...occurrencesInWeek(schedule.recurring, weekStart).filter(
      (entry) => entry.date >= now.dateToken,
    ),
    ...schedule.dated.filter(
      (entry) => entry.date >= dateToken(weekStart) && entry.date < dateToken(weekEnd),
    ),
  ]);
  const conflicts = findTrainingConflicts(schedule, range, now);
  return {
    entries,
    conflicts: conflicts.slice(0, 5),
    conflictCount: conflicts.length,
  };
}

export async function assertTrainingScheduleAvailable(
  tx: Prisma.TransactionClient,
  scope: TrainingScope,
  range: TrainingRange,
) {
  const now = getBusinessNowParts();
  const schedule = await readTrainingSchedule(
    tx,
    scope,
    range,
    'date' in range ? range.date : { gte: new Date(now.dateToken) },
  );
  const [conflict] = findTrainingConflicts(schedule, range, now);
  if (!conflict) return;

  const resource = conflict.resource === 'coach' ? 'Huấn luyện viên' : 'Sân';
  const [year, month, day] = conflict.date.split('-');
  throw new ConflictException(
    `${resource} bị trùng với ${conflict.label} (${conflict.timeStart}–${conflict.timeEnd}, ngày ${day}/${month}/${year})`,
  );
}
