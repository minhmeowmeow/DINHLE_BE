import { ConflictException } from '@nestjs/common';
import { CourtsService } from '../courts/courts.service';
import { checkSlotConflict } from './booking.helpers';
import { BookingsService } from './bookings.service';
import { assertTrainingScheduleAvailable, getTrainingSchedulePreview } from './court-training-schedule';
import { FixedScheduleCycle, OccurrenceAction, PaymentMethod } from './dto/booking.dto';
import { FixedScheduleService } from './fixed-schedule.service';

describe('training reservations on the court schedule', () => {
  const day = new Date('2099-03-14');
  const court = { id: 31, branchId: 3, price: 120000, available: true };
  const weekly = {
    courtId: court.id,
    name: 'Lớp Nhí',
    weekdays: [day.getUTCDay()],
    timeStart: '17:30',
    timeEnd: '19:00',
  };
  let db: any;

  beforeEach(() => {
    db = {
      court: { findUnique: jest.fn().mockResolvedValue(court) },
      courtSlot: { findMany: jest.fn().mockResolvedValue([]) },
      booking: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn() },
      fixedScheduleOccurrence: { findMany: jest.fn().mockResolvedValue([]) },
      trainingClass: { findMany: jest.fn().mockResolvedValue([weekly]) },
      classSession: { findMany: jest.fn().mockResolvedValue([]) },
      trainingTrialLesson: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: court.id }]),
      $transaction: jest.fn((write) => write(db)),
    };
  });

  it('blocks every hour that overlaps a class on both the public and staff court boards', async () => {
    const publicSlots = await new CourtsService(db).getSlots(court.id, '2099-03-14');
    const staffSlots = await new BookingsService(db, {} as any, {} as any).getTrainingSlots(3, '2099-03-14');

    expect(publicSlots.filter(({ status }) => status === 'training').map(({ time }) => time))
      .toEqual(['17:00', '18:00']);
    expect(publicSlots.find(({ time }) => time === '19:00')).toMatchObject({ available: true });
    expect(staffSlots).toEqual({
      [court.id]: {
        '17:00': ['Lớp Nhí · 17:30–19:00'],
        '18:00': ['Lớp Nhí · 17:30–19:00'],
      },
    });
    expect(db.trainingClass.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { isActive: true, court: { is: { branchId: 3 } } },
    }));
  });

  it('includes a booked training session on a day outside its regular schedule', async () => {
    const differentDay = new Date('2099-03-15');
    db.classSession.findMany.mockResolvedValueOnce([{
      courtId: court.id, class: { name: 'Kèm riêng' }, timeStart: '20:15', timeEnd: '20:45',
    }]);

    const conflicts = await checkSlotConflict(db, court.id, differentDay, ['17:00', '20:00']);
    expect(conflicts).toEqual([{ time: '20:00', status: 'training', bookedBy: 'Lịch học' }]);
    expect(db.classSession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { sessionDate: differentDay, status: { not: 'cancelled' }, court: { is: { id: court.id } } },
    }));
  });

  it('locks the court and rejects new bookings that overlap the minutes of a class', async () => {
    const service = new BookingsService(db, {} as any, {} as any);
    jest.spyOn(service, 'releaseAllExpiredBookings').mockResolvedValue(undefined as any);
    await expect(service.create({
      court_id: court.id,
      booking_date: '2099-03-14',
      time_start: '16:45',
      time_end: '17:45',
      customer_name: 'Khách',
      customer_phone: '0900000000',
    })).rejects.toThrow('Khung giờ này trùng lịch học trên sân');

    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.trainingClass.findMany.mock.invocationCallOrder[0]);
    expect(db.booking.create).not.toHaveBeenCalled();
  });

  it('marks recurring bookings as conflicts in preview and checks again on confirmation', async () => {
    db.court.findMany = jest.fn().mockResolvedValue([]);
    db.fixedSchedule = { create: jest.fn().mockResolvedValue({ id: 'fixed-1' }) };
    const service = new FixedScheduleService(db);
    const request = {
      courtId: court.id,
      startDate: '2099-03-14',
      cycle: FixedScheduleCycle.WEEKLY,
      occurrenceCount: 4,
      timeStart: '18:00',
      timeEnd: '19:00',
    };
    const preview = await service.preview(request);
    expect(preview.summary.unresolvableCount).toBe(4);
    expect(preview.occurrences[0].conflicts[0]).toMatchObject({ time: '18:00', status: 'training' });

    await expect(service.confirm({
      ...request,
      customerName: 'Khách',
      customerPhone: '0900000000',
      paymentMethod: PaymentMethod.CASH,
      decisions: preview.occurrences.map(({ date, timeStart, timeEnd }) =>
        ({ date, timeStart, timeEnd, action: OccurrenceAction.KEEP }),
      ),
    }, 'user-1')).rejects.toThrow('trùng lịch học trên sân');
    expect(db.booking.create).not.toHaveBeenCalled();
  });

  it('checks the date and exact minute boundaries when a class is scheduled over a booking', async () => {
    db.trainingClass.findMany.mockResolvedValue([]);
    db.booking.findMany.mockResolvedValue([{ bookingDate: day, timeStart: '16:30', timeEnd: '17:30' }]);
    const schedule = { timeStart: '17:30', timeEnd: '19:00', weekdays: weekly.weekdays };
    const scope = { courtId: court.id };
    await expect(assertTrainingScheduleAvailable(db, scope, schedule)).resolves.toBeUndefined();
    await expect(assertTrainingScheduleAvailable(db, scope, {
      ...schedule, timeStart: '17:29',
    })).rejects.toBeInstanceOf(ConflictException);
    await expect(assertTrainingScheduleAvailable(db, scope, {
      ...schedule, timeStart: '17:29', weekdays: [(day.getUTCDay() + 1) % 7],
    })).resolves.toBeUndefined();
  });

  it('warns about fixed reservations outside the displayed week even without a linked booking or slot', async () => {
    db.trainingClass.findMany.mockResolvedValue([]);
    db.fixedScheduleOccurrence.findMany.mockResolvedValue([{
      occurrenceDate: day, timeStart: '18:15', timeEnd: '18:45',
    }]);
    const scope = { courtId: court.id };
    const schedule = { timeStart: '18:30', timeEnd: '19:30', weekdays: weekly.weekdays };
    const preview = await getTrainingSchedulePreview(db, scope, schedule, new Date('2099-03-01'));

    expect(preview.entries).toEqual([]);
    expect(preview.conflicts).toEqual([expect.objectContaining({ date: '2099-03-14', kind: 'fixed', timeStart: '18:15' })]);
    await expect(assertTrainingScheduleAvailable(db, scope, schedule)).rejects.toThrow('Lịch cố định');
    await expect(checkSlotConflict(db, court.id, day, ['18:00'], { timeStart: '18:00', timeEnd: '19:00' }))
      .resolves.toEqual([{ time: '18:00', status: 'booked', bookedBy: 'Lịch cố định' }]);
  });

  it('checks a coach across courts and suppresses the attendance record for the same class slot', async () => {
    const scope = { courtId: court.id, coachId: 'coach-1', classId: 10 };
    const schedule = { timeStart: '17:30', timeEnd: '19:00', weekdays: weekly.weekdays };
    db.trainingClass.findMany.mockResolvedValue([]);
    db.classSession.findMany.mockResolvedValue([
      { classId: 10, courtId: court.id, sessionDate: day, class: { name: 'Lớp đang sửa', coachId: scope.coachId }, ...schedule },
      { classId: 20, courtId: 2, court: { name: 'Sân 2' }, sessionDate: day, class: { name: 'Lớp kèm', coachId: scope.coachId }, timeStart: '18:45', timeEnd: '19:30' },
    ]);

    const preview = await getTrainingSchedulePreview(db, scope, schedule, day);
    expect(preview.conflicts).toEqual([expect.objectContaining({ resource: 'coach', label: 'Lớp kèm · Sân 2' })]);
    await expect(assertTrainingScheduleAvailable(db, scope, schedule)).rejects.toThrow('Huấn luyện viên');
  });

  it('checks a legacy one-off booking with no end time using its booked slots', async () => {
    db.trainingClass.findMany.mockResolvedValue([]);
    db.booking.findMany.mockResolvedValue([{
      bookingDate: day, timeStart: '17:00', timeEnd: null, status: 'confirmed', slots: [{ time: '17:00' }, { time: '18:00' }],
    }]);
    const scope = { courtId: court.id };
    await expect(assertTrainingScheduleAvailable(db, scope, { timeStart: '18:45', timeEnd: '20:00', date: day }))
      .rejects.toThrow('Đặt sân lẻ');
    await expect(assertTrainingScheduleAvailable(db, scope, { timeStart: '19:00', timeEnd: '20:00', date: day }))
      .resolves.toBeUndefined();
  });

  it('shows published trial sessions on the court board and checks conflicts in both directions', async () => {
    db.trainingClass.findMany.mockResolvedValue([]);
    db.trainingTrialLesson.findMany.mockResolvedValue([{
      title: 'Học thử', courtId: court.id, startsAt: new Date('2099-03-14T08:30:00Z'), endsAt: new Date('2099-03-14T09:30:00Z'),
    }]);
    const schedule = { timeStart: '15:45', timeEnd: '16:45', date: day };
    const preview = await getTrainingSchedulePreview(db, { courtId: court.id }, schedule, day);
    expect(preview.conflicts).toEqual([expect.objectContaining({ kind: 'training', date: '2099-03-14', timeStart: '15:30', timeEnd: '16:30' })]);
    await expect(checkSlotConflict(db, court.id, day, ['16:00'])).resolves.toEqual([
      { time: '16:00', status: 'training', bookedBy: 'Lịch học' },
    ]);
    expect(db.trainingTrialLesson.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ isPublished: true, deletedAt: null, startsAt: {
        gte: new Date('2099-03-13T17:00:00Z'), lt: new Date('2099-03-14T17:00:00Z'),
      } }),
    }));
  });
});
