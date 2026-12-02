import { ConflictException } from '@nestjs/common';
import { CourtsService } from '../courts/courts.service';
import { checkSlotConflict } from './booking.helpers';
import { BookingsService } from './bookings.service';
import { assertTrainingScheduleAvailable, getCourtReservations, getCourtTrainingRanges, getTrainingSchedulePreview } from './court-training-schedule';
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
      where: {
        isActive: true,
        OR: [
          { court: { is: { branchId: 3 } } },
          { classCourts: { some: { court: { is: { branchId: 3 } } } } },
        ],
      },
    }));
  });

  it('reads a week in one pass and resolves bookings and training on their own dates', async () => {
    const nextDay = new Date('2099-03-15');
    const lastDay = new Date('2099-03-20');
    db.trainingClass.findMany.mockResolvedValue([{
      ...weekly,
      weekdays: [day.getUTCDay(), lastDay.getUTCDay()],
      sessions: [{ sessionDate: nextDay, originalSessionDate: day }],
    }]);
    db.classSession.findMany.mockResolvedValue([{
      courtId: court.id, sessionDate: nextDay, class: { name: weekly.name },
      timeStart: '19:30', timeEnd: '20:30',
    }]);
    db.trainingTrialLesson.findMany.mockResolvedValue([{
      courtId: court.id, title: 'Học thử',
      startsAt: new Date('2099-03-16T08:30:00+07:00'),
      endsAt: new Date('2099-03-16T09:30:00+07:00'),
    }]);
    db.courtSlot.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { slotDate: day, time: '17:00', status: 'booked' },
    ]);
    db.booking.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { bookingDate: day, timeStart: '10:30', timeEnd: '11:30', status: 'pending' },
    ]);
    db.fixedScheduleOccurrence.findMany.mockResolvedValue([
      { occurrenceDate: nextDay, timeStart: '20:00', timeEnd: '22:00' },
    ]);

    const slots = await new CourtsService(db).getSlotsRange(court.id, '2099-03-14', 7);
    const status = (date: string, time: string) => slots[date].find((slot) => slot.time === time)?.status;
    expect(Object.keys(slots)).toHaveLength(7);
    expect(status('2099-03-14', '10:00')).toBe('hold');
    expect(status('2099-03-14', '17:00')).toBe('booked');
    expect(status('2099-03-14', '18:00')).toBe('available');
    expect(status('2099-03-15', '10:00')).toBe('available');
    expect(status('2099-03-15', '20:00')).toBe('training');
    expect(status('2099-03-15', '21:00')).toBe('booked');
    expect(status('2099-03-16', '08:00')).toBe('training');
    expect(status('2099-03-20', '17:00')).toBe('training');
    expect(db.court.findUnique).toHaveBeenCalledTimes(1);
    expect(db.courtSlot.findMany).toHaveBeenCalledTimes(3);
    expect(db.booking.findMany).toHaveBeenCalledTimes(2);
    expect(db.fixedScheduleOccurrence.findMany).toHaveBeenCalledTimes(1);
    expect(db.trainingClass.findMany).toHaveBeenCalledTimes(1);
    expect(db.classSession.findMany).toHaveBeenCalledTimes(1);
    expect(db.trainingTrialLesson.findMany).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid date ranges before reading availability', async () => {
    const service = new CourtsService(db);
    await expect(service.getSlotsRange(court.id, '2099-02-30', 7)).rejects.toThrow('YYYY-MM-DD');
    await expect(service.getSlotsRange(court.id, '2099-03-14', 8)).rejects.toThrow('1 đến 7');
    expect(db.court.findUnique).not.toHaveBeenCalled();
  });

  it('releases the original court and reserves the replacement court for only the changed date', async () => {
    const nextWeek = new Date('2099-03-21');
    const moved = {
      classId: 10, sessionDate: day, courtId: 32, overridesRecurring: true,
      timeStart: '20:00', timeEnd: '21:30', class: { name: weekly.name, coachId: 'coach-1' },
      court: { name: 'Sân 4' },
    };
    db.trainingClass.findMany.mockResolvedValueOnce([{ ...weekly, sessions: [{ id: 'moved' }] }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([weekly]);
    db.classSession.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([moved]);
    await expect(getCourtTrainingRanges(db, day, { courtId: court.id })).resolves.toEqual([]);
    await expect(getCourtTrainingRanges(db, day, { courtId: moved.courtId })).resolves.toEqual([
      { courtId: moved.courtId, className: weekly.name, timeStart: '20:00', timeEnd: '21:30' },
    ]);
    await expect(getCourtTrainingRanges(db, nextWeek, { courtId: court.id })).resolves.toEqual([
      { courtId: court.id, className: weekly.name, timeStart: '17:30', timeEnd: '19:00' },
    ]);

    db.trainingClass.findMany.mockResolvedValue([{ ...weekly, sessions: [{ sessionDate: day }] }]);
    const original = { date: day, timeStart: weekly.timeStart, timeEnd: weekly.timeEnd };
    await expect(getTrainingSchedulePreview(db, { courtId: court.id }, original, day))
      .resolves.toMatchObject({ entries: [], conflicts: [] });
    db.trainingClass.findMany.mockResolvedValue([]);
    db.classSession.findMany.mockResolvedValue([moved]);
    await expect(getTrainingSchedulePreview(db, { courtId: court.id, classId: 10 }, weekly, day))
      .resolves.toMatchObject({
        conflicts: [],
        sessionOverrides: [{ date: '2099-03-14', courtId: moved.courtId, courtName: 'Sân 4', timeStart: '20:00' }],
      });
  });

  it('suppresses a moved or cancelled recurring date on all courts and displays the change in the class preview', async () => {
    const nextDay = new Date('2099-03-15');
    const change = {
      classId: 10, sessionDate: nextDay, originalSessionDate: day, overridesRecurring: true, status: 'scheduled',
      courtId: 32, court: { name: 'Sân 4' }, timeStart: '16:00', timeEnd: '18:00', class: { name: weekly.name, coachId: 'coach-1' },
    };
    db.trainingClass.findMany.mockResolvedValue([{ ...weekly, sessions: [change] }]);
    const original = { date: day, timeStart: weekly.timeStart, timeEnd: weekly.timeEnd };
    await expect(getTrainingSchedulePreview(db, { courtId: court.id }, original, day))
      .resolves.toMatchObject({ entries: [], conflicts: [] });

    db.trainingClass.findMany.mockResolvedValue([]);
    db.classSession.findMany.mockResolvedValue([change]);
    await expect(getTrainingSchedulePreview(db, { courtId: court.id, classId: 10 }, weekly, day))
      .resolves.toMatchObject({ sessionOverrides: [
        { date: '2099-03-15', status: 'scheduled', courtName: 'Sân 4' },
        { date: '2099-03-14', status: 'moved', movedTo: '2099-03-15' },
      ] });
    db.classSession.findMany.mockResolvedValue([{ ...change, status: 'cancelled' }]);
    await expect(getTrainingSchedulePreview(db, { courtId: 32, classId: 10 }, weekly, day))
      .resolves.toMatchObject({
        entries: [], conflicts: [],
        sessionOverrides: [{ date: '2099-03-15', status: 'cancelled' }, { date: '2099-03-14', status: 'cancelled' }],
      });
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

  it('uses weekday overrides for court reservations and for proposed class conflicts', async () => {
    const weekday = day.getUTCDay();
    const nextDay = (weekday + 1) % 7;
    const weekdayHours = [{ weekday, timeStart: '08:00', timeEnd: '10:00' }];
    db.trainingClass.findMany.mockResolvedValue([{
      ...weekly, weekdays: [weekday, nextDay], weekdayHours,
    }]);

    const slots = await new CourtsService(db).getSlots(court.id, '2099-03-14');
    expect(slots.filter(({ status }) => status === 'training').map(({ time }) => time))
      .toEqual(['08:00', '09:00']);

    db.trainingClass.findMany.mockResolvedValue([]);
    db.booking.findMany.mockResolvedValue([
      { bookingDate: day, timeStart: '08:30', timeEnd: '09:30' },
      { bookingDate: day, timeStart: '17:30', timeEnd: '18:30' },
    ]);
    const result = await getTrainingSchedulePreview(db, { courtId: court.id }, {
      ...weekly, weekdays: [weekday, nextDay], weekdayHours,
    }, day);
    expect(result.conflicts).toEqual([expect.objectContaining({ timeStart: '08:30' })]);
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
      court: { name: 'Sân 1' },
      fixedSchedule: { customerName: 'Khách lịch cố định', user: null },
    }]);
    const scope = { courtId: court.id };
    const schedule = { timeStart: '18:30', timeEnd: '19:30', weekdays: weekly.weekdays };
    const preview = await getTrainingSchedulePreview(db, scope, schedule, new Date('2099-03-01'));

    expect(preview.entries).toEqual([]);
    expect(preview.conflicts).toEqual([expect.objectContaining({
      date: '2099-03-14', kind: 'fixed', timeStart: '18:15', courtName: 'Sân 1',
      owner: { name: 'Khách lịch cố định', account: null },
    })]);
    await expect(assertTrainingScheduleAvailable(db, scope, schedule)).rejects.toThrow('Lịch cố định');
    await expect(checkSlotConflict(db, court.id, day, ['18:00'], { timeStart: '18:00', timeEnd: '19:00' }))
      .resolves.toEqual([{ time: '18:00', status: 'booked', bookedBy: 'Lịch cố định' }]);
  });

  it('checks a coach across courts and suppresses the attendance record for the same class slot', async () => {
    const scope = { courtId: court.id, coachId: 'coach-1', classId: 10 };
    const schedule = { timeStart: '17:30', timeEnd: '19:00', weekdays: weekly.weekdays };
    db.trainingClass.findMany.mockResolvedValue([]);
    const coach = { fullName: 'HLV thử', username: 'hlv_thu' };
    db.classSession.findMany.mockResolvedValue([
      { classId: 10, courtId: court.id, sessionDate: day, class: { name: 'Lớp đang sửa', coachId: scope.coachId }, ...schedule },
      {
        classId: 20, courtId: 2, court: { name: 'Sân 2' }, sessionDate: day,
        class: { name: 'Lớp kèm', coachId: scope.coachId, coach }, timeStart: '18:45', timeEnd: '19:30',
      },
    ]);

    const preview = await getTrainingSchedulePreview(db, scope, schedule, day);
    expect(preview.conflicts).toEqual([expect.objectContaining({
      resource: 'coach', label: 'Lớp kèm', courtName: 'Sân 2',
      owner: { name: 'HLV thử', account: coach },
    })]);
    await expect(assertTrainingScheduleAvailable(db, scope, schedule)).rejects.toThrow('Huấn luyện viên');
  });

  it('shows who booked or holds a court in training conflicts and keeps account details out of public reservations', async () => {
    const scope = { courtId: court.id };
    const account = { fullName: 'Người dùng thử', username: 'tai_khoan_thu' };
    db.trainingClass.findMany.mockResolvedValue([]);
    db.booking.findMany.mockResolvedValue([{
      bookingDate: day, timeStart: '17:00', timeEnd: '18:00', status: 'pending',
      customerName: 'Khách đứng tên', user: account, court: { name: 'Sân 1' },
    }]);
    db.courtSlot.findMany.mockResolvedValue([{
      slotDate: day, time: '18:00', status: 'hold', bookedBy: 'Khách giữ chỗ', court: { name: 'Sân 1' },
    }]);
    const requested = { date: day, timeStart: '17:30', timeEnd: '18:30' };

    const { conflicts } = await getTrainingSchedulePreview(db, scope, requested, day);
    expect(conflicts).toEqual([
      expect.objectContaining({
        kind: 'hold', label: 'Đặt sân lẻ đang giữ chỗ', courtName: 'Sân 1',
        owner: { name: 'Khách đứng tên', account },
      }),
      expect.objectContaining({ kind: 'hold', owner: { name: 'Khách giữ chỗ', account: null } }),
    ]);
    await expect(assertTrainingScheduleAvailable(db, scope, requested, true)).rejects.toThrow(
      'Sân 1 bị trùng với Đặt sân lẻ đang giữ chỗ (17:00–18:00, ngày 14/03/2099). Người đứng tên Khách đứng tên · Tài khoản Người dùng thử @tai_khoan_thu',
    );
    await expect(assertTrainingScheduleAvailable(db, scope, requested)).rejects.not.toThrow('@tai_khoan_thu');
    expect(await getCourtReservations(db, court.id, day)).toEqual([
      expect.not.objectContaining({ owner: expect.anything() }),
      expect.not.objectContaining({ owner: expect.anything() }),
    ]);
    expect(db.booking.findMany.mock.lastCall[0].select).not.toHaveProperty('user');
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
      title: 'Buổi làm quen', coachName: 'HLV thử', courtId: court.id,
      startsAt: new Date('2099-03-14T08:30:00Z'), endsAt: new Date('2099-03-14T09:30:00Z'),
    }]);
    const schedule = { timeStart: '15:45', timeEnd: '16:45', date: day };
    const preview = await getTrainingSchedulePreview(db, { courtId: court.id }, schedule, day);
    expect(preview.conflicts).toEqual([expect.objectContaining({
      kind: 'trial', label: 'Buổi làm quen', date: '2099-03-14', timeStart: '15:30', timeEnd: '16:30',
      owner: { name: 'HLV thử', account: null },
    })]);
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
