import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  BUSINESS_DAY_MS,
  businessDayStart,
  getBusinessNowParts,
} from '../common/business-time';

type TimeRange = { timeStart: string; timeEnd: string };
export type WeekdayHours = TimeRange & { weekday: number; courtId?: number | null; coachIds?: string[] };
type ClassHours = TimeRange & { weekdayHours?: unknown };
type CourtTrainingRange = TimeRange & { courtId: number; className: string };
type CourtScope =
  | { courtId: number; branchId?: never }
  | { courtId?: never; branchId: number };
type WeeklyRange = TimeRange & { weekdays: number[]; weekdayHours?: WeekdayHours[] };
type TrainingRange = WeeklyRange | (TimeRange & { date: Date });
type TrainingScope = {
  branchId?: number;
  courtId: number | null;
  courtIds?: number[];
  coachId?: string | null;
  coachIds?: string[];
  classId?: number;
  excludeClassSessions?: boolean;
  excludeSessionId?: string;
  trialLessonId?: number;
};
type ReservationDates = Date | { gte: Date; lt?: Date };
type ScheduleAccount = { fullName: string; username: string };
type ScheduleOwner = { name: string; account: ScheduleAccount | null };
type ScheduleEntry = TimeRange & {
  kind: 'training' | 'trial' | 'fixed' | 'booking' | 'hold';
  label: string;
  resource: 'court' | 'coach' | 'both';
  courtName?: string;
  owner?: ScheduleOwner | null;
};
type DatedEntry = ScheduleEntry & { date: string };

const scheduleAccountSelect = { fullName: true, username: true } as const;
const bookingOwnerSelect = { customerName: true, user: { select: scheduleAccountSelect } } as const;

function scheduleOwner(name?: string | null, account?: ScheduleAccount | null): ScheduleOwner | null {
  const fullName = name?.trim() || account?.fullName;
  return fullName ? { name: fullName, account: account ?? null } : null;
}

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

function weekdaySlot(schedule: { weekdayHours?: unknown }, weekday: number) {
  return Array.isArray(schedule.weekdayHours)
    ? (schedule.weekdayHours as WeekdayHours[]).find((slot) => slot.weekday === weekday)
    : undefined;
}

export function trainingHoursOnDay(schedule: ClassHours, weekday: number): TimeRange {
  const { timeStart, timeEnd } = weekdaySlot(schedule, weekday) ?? schedule;
  return { timeStart, timeEnd };
}

export function trainingCourtOnDay(schedule: ClassHours, weekday: number) {
  return weekdaySlot(schedule, weekday)?.courtId ?? null;
}

export function trainingClassCoachIds(cls: { coachId?: string | null; classCoaches?: { coachId: string }[] }) {
  return [...new Set([...(cls.coachId ? [cls.coachId] : []), ...(cls.classCoaches ?? []).map((link) => link.coachId)])];
}

export function trainingCoachesOnDay(schedule: { weekdayHours?: unknown }, weekday: number, coachIds: string[]) {
  const assigned = weekdaySlot(schedule, weekday)?.coachIds;
  return assigned?.length ? coachIds.filter((id) => assigned.includes(id)) : coachIds;
}

export function trainingSessionWeekday(session: {
  sessionDate: Date;
  originalSessionDate?: Date | null;
  makeupForSession?: { sessionDate: Date; originalSessionDate?: Date | null } | null;
}) {
  return (session.makeupForSession?.originalSessionDate ?? session.makeupForSession?.sessionDate ??
    session.originalSessionDate ?? session.sessionDate).getUTCDay();
}

export function weekdayCourtIds(schedule: ClassHours) {
  const slots = Array.isArray(schedule.weekdayHours) ? schedule.weekdayHours as WeekdayHours[] : [];
  return [...new Set(slots.flatMap(({ courtId }) => courtId == null ? [] : [courtId]))];
}

export function assertWeeklyTrainingTime(range: WeeklyRange) {
  assertTrainingTime(range);
  const seen = new Set<number>();
  for (const hours of range.weekdayHours ?? []) {
    if (seen.has(hours.weekday) || !range.weekdays.includes(hours.weekday)) {
      throw new BadRequestException('Mỗi ngày mở lớp chỉ được cấu hình một khung giờ');
    }
    assertTrainingTime(hours);
    seen.add(hours.weekday);
  }
}

export async function lockCourts(
  tx: Prisma.TransactionClient,
  courtIds: number[],
) {
  // Booking and training transactions take the same locks before checking availability.
  await tx.$queryRaw`SELECT id FROM courts WHERE id IN (${Prisma.join(courtIds)}) ORDER BY id FOR NO KEY UPDATE`;
}

function resolveScopeCourtIds(scope: TrainingScope): number[] {
  const ids = new Set<number>();
  if (scope.courtId != null) ids.add(scope.courtId);
  for (const id of scope.courtIds ?? []) {
    if (typeof id === 'number' && Number.isInteger(id) && id > 0) ids.add(id);
  }
  return Array.from(ids).sort((a, b) => a - b);
}

function resolveScopeCoachIds(scope: TrainingScope): string[] {
  const ids = new Set<string>();
  if (scope.coachId) ids.add(scope.coachId);
  for (const id of scope.coachIds ?? []) {
    if (typeof id === 'string' && id.trim()) ids.add(id.trim());
  }
  return Array.from(ids).sort();
}

export async function lockTrainingResources(
  tx: Prisma.TransactionClient,
  scope: TrainingScope,
) {
  const coachIds = resolveScopeCoachIds(scope);
  for (const coachId of coachIds) {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${coachId}::uuid FOR NO KEY UPDATE`;
  }
  const courtIds = resolveScopeCourtIds(scope);
  if (courtIds.length > 0) await lockCourts(tx, courtIds);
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
  const ranges = await getCourtTrainingRangesForDates(db, [date], scope);
  return ranges.get(dateToken(date)) ?? [];
}

export async function getCourtTrainingRangesForDates(
  db: Prisma.TransactionClient,
  dates: Date[],
  scope: CourtScope,
): Promise<Map<string, CourtTrainingRange[]>> {
  if (dates.length === 0) return new Map();
  const [firstDate] = dates;
  const lastDate = dates[dates.length - 1];
  const oneDay = dates.length === 1;
  const dateFilter = oneDay
    ? firstDate
    : { gte: firstDate, lt: new Date(lastDate.getTime() + BUSINESS_DAY_MS) };
  const court = {
    is: scope.courtId ? { id: scope.courtId } : { branchId: scope.branchId },
  };
  const today = new Date(getBusinessNowParts().dateToken);
  const [classes, sessions, trials] = await Promise.all([
    lastDate >= today
      ? db.trainingClass.findMany({
          where: {
            isActive: true,
            OR: [
              { court }, { classCourts: { some: { court } } },
              scope.courtId
                ? { weekdayHours: { array_contains: [{ courtId: scope.courtId }] } }
                : { branchId: scope.branchId },
            ],
          },
          select: {
            courtId: true,
            branchId: true,
            classCourts: { select: { courtId: true, court: { select: { branchId: true } } } },
            name: true,
            weekdays: true,
            weekdayHours: true,
            timeStart: true,
            timeEnd: true,
            sessions: {
              where: { overridesRecurring: true, OR: [{ sessionDate: dateFilter }, { originalSessionDate: dateFilter }] },
              select: { sessionDate: true, originalSessionDate: true },
              take: oneDay ? 1 : undefined,
            },
          },
        })
      : [],
    db.classSession.findMany({
      where: {
        sessionDate: dateFilter,
        status: { not: 'cancelled' },
        court,
      },
      select: {
        sessionDate: true,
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
        startsAt: trialStartDates(dateFilter),
      },
      select: { courtId: true, title: true, startsAt: true, endsAt: true },
    }),
  ]);

  const ranges = new Map<string, CourtTrainingRange[]>(dates.map((date) => [dateToken(date), []]));
  for (const cls of classes) {
    const overrides = new Set((cls.sessions ?? []).flatMap(({ sessionDate, originalSessionDate }) =>
      oneDay ? [dateToken(firstDate)] : [dateToken(sessionDate), ...(originalSessionDate ? [dateToken(originalSessionDate)] : [])],
    ));
    const matchedCourtIds = new Set<number>();
    if (cls.courtId !== null && (!scope.courtId || cls.courtId === scope.courtId)) {
      matchedCourtIds.add(cls.courtId);
    }
    for (const link of cls.classCourts ?? []) {
      if (scope.courtId ? link.courtId === scope.courtId : link.court.branchId === scope.branchId) {
        matchedCourtIds.add(link.courtId);
      }
    }
    for (const date of dates) {
      const key = dateToken(date);
      const weekday = date.getUTCDay();
      if (date < today || overrides.has(key) || !meetsOn(cls.weekdays, weekday)) continue;
      const hours = trainingHoursOnDay(cls, weekday);
      const selectedCourt = trainingCourtOnDay(cls, weekday);
      const matchesScope = scope.courtId ? scope.courtId === selectedCourt : cls.branchId === scope.branchId;
      const dateCourtIds = selectedCourt == null ? matchedCourtIds : matchesScope ? [selectedCourt] : [];
      for (const courtId of dateCourtIds) {
        ranges.get(key)?.push({ courtId, className: cls.name, ...hours });
      }
    }
  }
  for (const { courtId, class: cls, sessionDate, timeStart, timeEnd } of sessions) {
    if (courtId === null) continue;
    const key = dateToken(oneDay ? firstDate : sessionDate);
    ranges.get(key)?.push({ courtId, className: cls.name, timeStart, timeEnd });
  }
  for (const { courtId, title, startsAt, endsAt } of trials) {
    if (courtId === null) continue;
    const { date, timeStart, timeEnd } = getTrialScheduleRange(startsAt, endsAt);
    ranges.get(dateToken(date))?.push({ courtId, className: title, timeStart, timeEnd });
  }
  return ranges;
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
  includeOwners = false,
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
        ...(includeOwners && {
          ...bookingOwnerSelect,
          court: { select: { name: true } },
          fixedSchedule: { select: bookingOwnerSelect },
          fixedOccurrence: { select: { fixedSchedule: { select: bookingOwnerSelect } } },
        }),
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
      select: {
        slotDate: true,
        time: true,
        status: true,
        ...(includeOwners && { bookedBy: true, court: { select: { name: true } } }),
      },
    }),
    db.fixedScheduleOccurrence.findMany({
      where: {
        courtId,
        occurrenceDate: dates,
        status: { in: ['scheduled', 'rescheduled', 'completed'] },
        booking: { is: null },
        fixedSchedule: { status: { not: 'cancelled' } },
      },
      select: {
        occurrenceDate: true,
        timeStart: true,
        timeEnd: true,
        ...(includeOwners && {
          court: { select: { name: true } },
          fixedSchedule: { select: bookingOwnerSelect },
        }),
      },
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
        customerName,
        user,
        court,
        fixedSchedule,
        fixedOccurrence,
      }): DatedEntry => {
        const fixed = Boolean(fixedScheduleId || fixedOccurrenceId);
        const schedule = fixedSchedule ?? fixedOccurrence?.fixedSchedule;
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
          ...(includeOwners && {
            courtName: court?.name,
            owner: scheduleOwner(customerName?.trim() || schedule?.customerName, user ?? schedule?.user),
          }),
        };
      },
    ),
    ...standaloneSlots.map(
      ({ slotDate, time, status, bookedBy, court }): DatedEntry => ({
        date: dateToken(slotDate),
        timeStart: time,
        timeEnd: nextHour(time),
        kind: status === 'hold' ? 'hold' : 'booking',
        label: status === 'hold' ? 'Sân đang giữ chỗ' : 'Sân đã đặt',
        resource: 'court',
        ...(includeOwners && {
          courtName: court?.name,
          owner: scheduleOwner(bookedBy),
        }),
      }),
    ),
    ...occurrences.map(
      ({ occurrenceDate, timeStart, timeEnd, court, fixedSchedule }): DatedEntry => ({
        date: dateToken(occurrenceDate),
        timeStart,
        timeEnd,
        kind: 'fixed',
        label: 'Lịch cố định',
        resource: 'court',
        ...(includeOwners && {
          courtName: court?.name,
          owner: scheduleOwner(fixedSchedule?.customerName, fixedSchedule?.user),
        }),
      }),
    ),
  ];
}

async function readTrainingSchedule(
  db: Prisma.TransactionClient,
  scope: TrainingScope,
  range: TrainingRange,
  dates: ReservationDates,
  includeOwners: boolean,
) {
  const { classId, trialLessonId } = scope;
  const defaultCourtIds = resolveScopeCourtIds(scope);
  const targetCourtIds = [...new Set([...defaultCourtIds, ...weekdayCourtIds(range)])];
  const targetCoachIds = resolveScopeCoachIds(scope);
  const ownOverrides = classId !== undefined && 'weekdays' in range && !scope.excludeClassSessions;
  const overrideFilter = {
    overridesRecurring: true, OR: [{ sessionDate: dates }, { originalSessionDate: dates }],
  };
  const classScope: Prisma.TrainingClassWhereInput[] = [];
  const sessionScope: Prisma.ClassSessionWhereInput[] = [];
  if (targetCourtIds.length > 0) {
    classScope.push({ courtId: { in: targetCourtIds } });
    classScope.push({ classCourts: { some: { courtId: { in: targetCourtIds } } } });
    classScope.push(...targetCourtIds.map((courtId) => ({ weekdayHours: { array_contains: [{ courtId }] } })));
    sessionScope.push({ courtId: { in: targetCourtIds } });
  }
  if (targetCoachIds.length > 0) {
    classScope.push({ coachId: { in: targetCoachIds } });
    classScope.push({ classCoaches: { some: { coachId: { in: targetCoachIds } } } });
    sessionScope.push({
      class: {
        OR: [
          { coachId: { in: targetCoachIds } },
          { classCoaches: { some: { coachId: { in: targetCoachIds } } } },
        ],
      },
    });
  }
  if (ownOverrides) sessionScope.push({ classId, overridesRecurring: true });
  const [reservationLists, classes, sessions, trials] = await Promise.all([
    Promise.all(
      targetCourtIds.map((cid) =>
        getCourtReservations(db, cid, dates, undefined, includeOwners),
      ),
    ),
    classScope.length === 0
      ? []
      : db.trainingClass.findMany({
          where: {
            isActive: true,
            ...(scope.branchId !== undefined && { branchId: scope.branchId }),
            id: classId === undefined ? undefined : { not: classId },
            OR: classScope,
          },
          select: {
            name: true,
            weekdays: true,
            weekdayHours: true,
            timeStart: true,
            timeEnd: true,
            courtId: true,
            coachId: true,
            sessions: { where: overrideFilter, select: { sessionDate: true, originalSessionDate: true } },
            ...(includeOwners && { coach: { select: scheduleAccountSelect } }),
            court: { select: { name: true } },
            classCourts: { select: { courtId: true, court: { select: { name: true } } } },
            classCoaches: {
              select: {
                coachId: true,
                ...(includeOwners && { coach: { select: scheduleAccountSelect } }),
              },
            },
          },
        }),
    sessionScope.length === 0
      ? []
      : db.classSession.findMany({
          where: {
            ...(ownOverrides
              ? {
                  AND: [
                    { OR: [{ sessionDate: dates }, { classId, overridesRecurring: true, originalSessionDate: dates }] },
                    { OR: [{ status: { not: 'cancelled' as const } }, { classId, overridesRecurring: true }] },
                    ...(scope.branchId !== undefined ? [{ class: { branchId: scope.branchId } }] : []),
                  ],
                }
              : {
                  sessionDate: dates,
                  status: { not: 'cancelled' as const },
                  ...(scope.branchId !== undefined && { class: { branchId: scope.branchId } }),
                }),
            ...(scope.excludeClassSessions && classId !== undefined && { classId: { not: classId } }),
            ...(scope.excludeSessionId && { id: { not: scope.excludeSessionId } }),
            OR: sessionScope,
          },
          select: {
            classId: true,
            sessionDate: true,
            originalSessionDate: true,
            makeupForSessionId: true,
            makeupForSession: { select: { sessionDate: true, originalSessionDate: true } },
            status: true,
            timeStart: true,
            timeEnd: true,
            courtId: true,
            overridesRecurring: true,
            court: { select: { name: true } },
            class: {
              select: {
                name: true,
                coachId: true,
                weekdayHours: true,
                ...(includeOwners && { coach: { select: scheduleAccountSelect } }),
                classCoaches: { select: { coachId: true, ...(includeOwners && { coach: { select: scheduleAccountSelect } }) } },
              },
            },
          },
        }),
    targetCourtIds.length === 0 && targetCoachIds.length === 0
      ? []
      : db.trainingTrialLesson.findMany({
          where: {
            id: trialLessonId === undefined ? undefined : { not: trialLessonId },
            isPublished: true,
            deletedAt: null,
            ...(scope.branchId !== undefined && { branchId: scope.branchId }),
            startsAt: trialStartDates(dates),
            OR: [
              ...(targetCourtIds.length === 0 ? [] : [{ courtId: { in: targetCourtIds } }]),
              ...(targetCoachIds.length === 0 ? [] : [{ coachId: { in: targetCoachIds } }]),
            ],
          },
          select: {
            title: true,
            startsAt: true,
            endsAt: true,
            courtId: true,
            coachId: true,
            ...(includeOwners && { coachName: true, coach: { select: scheduleAccountSelect } }),
            court: { select: { name: true } },
          },
        }),
  ]);
  const requestedCourts = (weekday: number) => {
    const selectedCourt = trainingCourtOnDay(range, weekday);
    return selectedCourt == null ? defaultCourtIds : [selectedCourt];
  };
  const requestedCoaches = (weekday: number) =>
    'weekdayHours' in range ? trainingCoachesOnDay(range, weekday, targetCoachIds) : targetCoachIds;
  const reservations = reservationLists.flatMap((entries, index) => entries.filter(
    (entry) => requestedCourts(new Date(entry.date).getUTCDay()).includes(targetCourtIds[index]),
  ));
  const recurringCourtIds = [...new Set(classes.flatMap(weekdayCourtIds))];
  const recurringCourts = includeOwners && recurringCourtIds.length > 0
    ? await db.court.findMany({ where: { id: { in: recurringCourtIds } }, select: { id: true, name: true } })
    : [];
  const courtNames = new Map(recurringCourts.map(({ id, name }) => [id, name]));

  function lesson(
    name: string,
    time: TimeRange,
    weekday: number,
    entryCourts: Array<number | null>,
    entryCoaches: Array<string | null>,
    courtName?: string,
    owner?: ScheduleOwner | null,
    kind: 'training' | 'trial' = 'training',
  ): ScheduleEntry | null {
    const sameCourt = entryCourts.some((cid) => cid !== null && requestedCourts(weekday).includes(cid));
    const sameCoach = entryCoaches.some((cid) => cid !== null && requestedCoaches(weekday).includes(cid));
    if (!sameCourt && !sameCoach) return null;
    return {
      timeStart: time.timeStart,
      timeEnd: time.timeEnd,
      kind,
      resource: sameCourt
        ? sameCoach
          ? 'both'
          : 'court'
        : 'coach',
      label: name,
      courtName,
      ...(includeOwners && { owner: owner ?? null }),
    };
  }

  const coachOwner = (cls: {
    coachId: string;
    coach?: ScheduleAccount;
    classCoaches?: { coachId: string; coach?: ScheduleAccount }[];
  }, assigned: string[], weekday: number) => {
    const id = requestedCoaches(weekday).find((coachId) => assigned.includes(coachId)) ?? assigned[0];
    return scheduleOwner(undefined, id === cls.coachId ? cls.coach : cls.classCoaches?.find((link) => link.coachId === id)?.coach);
  };

  const recurring = classes.flatMap((cls) => {
    const clsCourtIds = Array.from(
      new Set([
        ...(cls.courtId !== null ? [cls.courtId] : []),
        ...(cls.classCourts ?? []).map((cc) => cc.courtId),
      ]),
    );
    const clsCoachIds = trainingClassCoachIds(cls);
    const excludedDates = new Set((cls.sessions ?? []).flatMap(({ sessionDate, originalSessionDate }) =>
      originalSessionDate ? [dateToken(sessionDate), dateToken(originalSessionDate)] : [dateToken(sessionDate)],
    ));
    return Array.from({ length: 7 }, (_, day) => day)
      .filter((day) => meetsOn(cls.weekdays, day))
      .flatMap((weekday) => {
        const selectedCourt = trainingCourtOnDay(cls, weekday);
        const matchedCourt = (cls.classCourts ?? []).find((cc) => requestedCourts(weekday).includes(cc.courtId));
        const courtName = selectedCourt == null ? matchedCourt?.court?.name ?? cls.court?.name : courtNames.get(selectedCourt);
        const assignedCoaches = trainingCoachesOnDay(cls, weekday, clsCoachIds);
        const entry = lesson(
          cls.name,
          trainingHoursOnDay(cls, weekday),
          weekday,
          selectedCourt == null ? clsCourtIds : [selectedCourt],
          assignedCoaches,
          courtName,
          coachOwner(cls, assignedCoaches, weekday),
        );
        return entry ? [{ ...entry, weekday, excludedDates }] : [];
      });
  });
  const overrides = ownOverrides
    ? sessions.filter((session) => session.overridesRecurring && session.classId === classId)
    : [];
  const overrideDates = new Set(overrides.flatMap(({ sessionDate, originalSessionDate }) =>
    originalSessionDate ? [dateToken(sessionDate), dateToken(originalSessionDate)] : [dateToken(sessionDate)],
  ));
  const dated = [
    ...reservations,
    ...sessions.flatMap((session) => {
      if (session.status === 'cancelled' ||
        (ownOverrides && session.overridesRecurring && session.classId === classId)) return [];
      const weekday = session.sessionDate.getUTCDay();
      const hours = trainingHoursOnDay(range, weekday);
      // Attendance for the same weekly class represents that occurrence of the recurring slot.
      if (
        'weekdays' in range &&
        classId !== undefined &&
        session.classId === classId &&
        session.courtId !== null &&
        requestedCourts(weekday).includes(session.courtId) &&
        range.weekdays.includes(weekday) &&
        session.timeStart === hours.timeStart &&
        session.timeEnd === hours.timeEnd
      )
        return [];
      const sessionCoachIds = trainingCoachesOnDay(session.class, trainingSessionWeekday(session), trainingClassCoachIds(session.class));
      const entry = lesson(session.class.name, session, weekday, [session.courtId], sessionCoachIds,
        session.court?.name, coachOwner(session.class, sessionCoachIds, weekday));
      return entry ? [{ ...entry, date: dateToken(session.sessionDate) }] : [];
    }),
    ...trials.flatMap((trial) => {
      const trialRange = getTrialScheduleRange(trial.startsAt, trial.endsAt);
      const entry = lesson(
          trial.title,
          trialRange,
          trialRange.date.getUTCDay(),
          [trial.courtId],
          [trial.coachId],
          trial.court?.name,
          scheduleOwner(trial.coachName, trial.coach),
          'trial',
        );
      return entry ? [{ ...entry, date: dateToken(trialRange.date) }] : [];
    }),
  ];
  return { recurring, dated, overrides, overrideDates };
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
  nextWeek?: (entry: DatedEntry) => boolean,
) {
  return recurring.flatMap(({ weekday, excludedDates, ...entry }) => {
    let time = weekStart.getTime() + ((weekday - weekStart.getUTCDay() + 7) % 7) * BUSINESS_DAY_MS;
    let occurrence = { ...entry, date: dateToken(new Date(time)) };
    while (excludedDates.has(occurrence.date) || nextWeek?.(occurrence)) {
      if (!nextWeek) return [];
      time += 7 * BUSINESS_DAY_MS;
      occurrence = { ...entry, date: dateToken(new Date(time)) };
    }
    return [occurrence];
  });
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
  const dated = schedule.dated.filter((entry) => {
    if (schedule.overrideDates.has(entry.date)) return false;
    const weekday = new Date(entry.date).getUTCDay();
    const hours = trainingHoursOnDay(range, weekday);
    return (entry.date > now.dateToken ||
        (entry.date === now.dateToken &&
          Math.min(minutes(hours.timeEnd), minutes(entry.timeEnd)) >
            now.minutes)) &&
      range.weekdays.includes(weekday) &&
      overlaps(entry, hours);
  });
  const recurring = occurrencesInWeek(
    schedule.recurring.filter(
      (entry) =>
        range.weekdays.includes(entry.weekday) && overlaps(entry, trainingHoursOnDay(range, entry.weekday)),
    ),
    firstDay,
    (entry) => schedule.overrideDates.has(entry.date) || (
      entry.date === now.dateToken &&
      Math.min(minutes(entry.timeEnd), minutes(trainingHoursOnDay(range, firstDay.getUTCDay()).timeEnd)) <= now.minutes
    ),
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
  const schedule = await readTrainingSchedule(db, scope, range, dates, true);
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
    conflicts,
    conflictCount: conflicts.length,
    sessionOverrides: schedule.overrides
      .flatMap(({ sessionDate, originalSessionDate, status, timeStart, timeEnd, courtId, court, makeupForSessionId }) => {
        const date = dateToken(sessionDate);
        const actual = {
          date, timeStart, timeEnd, courtId, courtName: court?.name, isClassMakeup: Boolean(makeupForSessionId),
          status: status === 'cancelled' ? 'cancelled' : 'scheduled',
        };
        if (!originalSessionDate) return [actual];
        return [actual, {
          ...actual, date: dateToken(originalSessionDate),
          status: status === 'cancelled' ? 'cancelled' : 'moved', movedTo: date,
        }];
      })
      .filter(({ date }) => date >= dateToken(weekStart) && date < dateToken(weekEnd)),
  };
}

export async function assertTrainingScheduleAvailable(
  tx: Prisma.TransactionClient,
  scope: TrainingScope,
  range: TrainingRange,
  includeOwners = false,
) {
  const now = getBusinessNowParts();
  const schedule = await readTrainingSchedule(
    tx,
    scope,
    range,
    'date' in range ? range.date : { gte: new Date(now.dateToken) },
    includeOwners,
  );
  const [conflict] = findTrainingConflicts(schedule, range, now);
  if (!conflict) return;

  const resource = conflict.resource === 'both' ? `${conflict.courtName || 'Sân'} và huấn luyện viên`
    : conflict.resource === 'coach' ? 'Huấn luyện viên' : conflict.courtName || 'Sân';
  const isLesson = conflict.kind === 'training' || conflict.kind === 'trial';
  const activity = isLesson ? `${conflict.kind === 'trial' ? 'Lịch học thử' : 'Lịch học'} · ${conflict.label}` : conflict.label;
  const [year, month, day] = conflict.date.split('-');
  const where = conflict.resource === 'coach' && conflict.courtName ? ` tại ${conflict.courtName}` : '';
  const owner = conflict.owner;
  const account = owner?.account;
  const person = `${isLesson ? 'HLV' : 'Người đứng tên'} ${owner?.name ?? 'chưa được ghi nhận'}`;
  const accountLabel = account
    ? `Tài khoản ${account.fullName !== owner?.name ? `${account.fullName} ` : ''}@${account.username}`
    : 'Chưa có tài khoản liên kết';
  const identity = includeOwners ? `. ${person} · ${accountLabel}` : '';
  throw new ConflictException(
    `${resource} bị trùng với ${activity}${where} (${conflict.timeStart}–${conflict.timeEnd}, ngày ${day}/${month}/${year})${identity}`,
  );
}
