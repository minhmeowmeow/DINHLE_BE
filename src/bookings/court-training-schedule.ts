import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { getBusinessNowParts } from '../common/business-time';

type TimeRange = { timeStart: string; timeEnd: string };
type CourtTrainingRange = TimeRange & { courtId: number; className: string };
type CourtScope = { courtId: number; branchId?: never } | { courtId?: never; branchId: number };

function minutes(time: string) {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

function overlaps(first: TimeRange, second: TimeRange) {
  return minutes(first.timeStart) < minutes(second.timeEnd) &&
    minutes(second.timeStart) < minutes(first.timeEnd);
}

export function trainingOverlapsHour(range: TimeRange, hour: string) {
  const start = minutes(hour);
  return minutes(range.timeStart) < start + 60 && start < minutes(range.timeEnd);
}

export function assertTrainingTime(range: TimeRange) {
  const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!validTime.test(range.timeStart) || !validTime.test(range.timeEnd) ||
      minutes(range.timeStart) >= minutes(range.timeEnd)) {
    throw new BadRequestException('Giờ kết thúc buổi học phải sau giờ bắt đầu và đúng định dạng HH:mm');
  }
}

export async function lockCourts(tx: Prisma.TransactionClient, courtIds: number[]) {
  // Booking and training transactions take the same locks before checking availability.
  await tx.$queryRaw`SELECT id FROM courts WHERE id IN (${Prisma.join(courtIds)}) ORDER BY id FOR NO KEY UPDATE`;
}

function meetsOn(weekdays: Prisma.JsonValue, day: number) {
  return Array.isArray(weekdays) && weekdays.some((weekday) => Number(weekday) === day);
}

export async function getCourtTrainingRanges(
  db: Prisma.TransactionClient,
  date: Date,
  scope: CourtScope,
): Promise<CourtTrainingRange[]> {
  const court = { is: scope.courtId ? { id: scope.courtId } : { branchId: scope.branchId } };
  const today = new Date(getBusinessNowParts().dateToken);
  const [classes, sessions] = await Promise.all([
    date >= today ? db.trainingClass.findMany({
      where: { isActive: true, court },
      select: { courtId: true, name: true, weekdays: true, timeStart: true, timeEnd: true },
    }) : [],
    db.classSession.findMany({
      where: {
        sessionDate: date,
        status: { not: 'cancelled' },
        court,
      },
      select: { courtId: true, class: { select: { name: true } }, timeStart: true, timeEnd: true },
    }),
  ]);

  return [
    ...classes.flatMap(({ courtId, name, weekdays, timeStart, timeEnd }) =>
      courtId !== null && meetsOn(weekdays, date.getUTCDay())
        ? [{ courtId, className: name, timeStart, timeEnd }]
        : [],
    ),
    ...sessions.flatMap(({ courtId, class: cls, timeStart, timeEnd }) =>
      courtId !== null ? [{ courtId, className: cls.name, timeStart, timeEnd }] : [],
    ),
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
        ? [{ time: range.timeStart, status: 'training' as const, bookedBy: 'Lịch học' }]
        : [];
    }
    return hours.filter((hour) => trainingOverlapsHour(range, hour))
      .map((time) => ({ time, status: 'training' as const, bookedBy: 'Lịch học' }));
  });
}

export async function assertTrainingCourtAvailable(
  tx: Prisma.TransactionClient,
  courtId: number,
  range: TimeRange & ({ weekdays: number[] } | { date: Date }),
  classId?: number,
) {
  const now = getBusinessNowParts();
  const today = new Date(now.dateToken);
  const dates = 'date' in range ? range.date : { gte: today };
  const relevant = (date: Date, endMinutes: number) =>
    ('date' in range || range.weekdays.includes(date.getUTCDay())) &&
    (date > today || (date.getTime() === today.getTime() &&
      Math.min(minutes(range.timeEnd), endMinutes) > now.minutes));
  const otherClass = classId === undefined ? undefined : { not: classId };
  const [bookings, blockedSlots, classes, sessions] = await Promise.all([
    tx.booking.findMany({
      where: { courtId, bookingDate: dates, status: { not: 'cancelled' } },
      select: { bookingDate: true, timeStart: true, timeEnd: true },
    }),
    tx.courtSlot.findMany({
      where: { courtId, slotDate: dates, bookingId: null, status: { in: ['hold', 'booked'] } },
      select: { slotDate: true, time: true },
    }),
    tx.trainingClass.findMany({
      where: { courtId, isActive: true, id: otherClass },
      select: { name: true, weekdays: true, timeStart: true, timeEnd: true },
    }),
    tx.classSession.findMany({
      where: {
        courtId,
        classId: 'date' in range ? undefined : otherClass,
        sessionDate: dates,
        status: { not: 'cancelled' },
      },
      select: { sessionDate: true, timeStart: true, timeEnd: true },
    }),
  ]);

  const booking = bookings.find((item) =>
    relevant(item.bookingDate, minutes(item.timeEnd)) && overlaps(item, range),
  );
  const slot = blockedSlots.find((item) =>
    relevant(item.slotDate, minutes(item.time) + 60) && trainingOverlapsHour(range, item.time),
  );
  const bookedDate = booking?.bookingDate ?? slot?.slotDate;
  if (bookedDate) {
    throw new ConflictException(`Sân đã có lịch đặt trùng giờ học ngày ${bookedDate.toISOString().slice(0, 10)}`);
  }
  const weekdays = 'date' in range ? [range.date.getUTCDay()] : range.weekdays;
  const cls = classes.find((item) =>
    overlaps(item, range) && weekdays.some((day) => meetsOn(item.weekdays, day)),
  );
  if (cls) throw new ConflictException(`Sân đã có lịch học trùng giờ của lớp ${cls.name}`);
  if (sessions.some((item) =>
    relevant(item.sessionDate, minutes(item.timeEnd)) && overlaps(item, range),
  )) {
    throw new ConflictException('Sân đã có buổi học trùng giờ');
  }
}
