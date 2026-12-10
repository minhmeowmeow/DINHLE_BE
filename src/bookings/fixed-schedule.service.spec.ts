import 'reflect-metadata';
import { PrismaService } from '../prisma/prisma.service';
import { FixedScheduleBookingMode, FixedScheduleCycle, OccurrenceAction, PaymentMethod } from './dto/booking.dto';
import { FixedScheduleService } from './fixed-schedule.service';

describe('fixed schedule with a court per weekday', () => {
  const monday = new Date('2099-03-16');
  const tuesday = new Date('2099-03-17');
  const courtOne = { id: 1, name: 'Sân 1', branchId: 3, price: 100000, available: true, type: 'standard' };
  const courtTwo = { ...courtOne, id: 2, name: 'Sân 2', price: 150000 };
  const request = {
    courtId: courtOne.id,
    cycle: FixedScheduleCycle.WEEKLY,
    bookingMode: FixedScheduleBookingMode.DATE_RANGE,
    startDate: '2099-03-16',
    endDate: '2099-04-12',
    rules: [
      { dayOfWeek: 1, timeStart: '18:00', timeEnd: '20:00' },
      { dayOfWeek: 2, courtId: courtTwo.id, timeStart: '19:00', timeEnd: '20:00' },
    ],
  };

  function mockDatabase() {
    const db = {
      court: {
        findUnique: jest.fn().mockResolvedValue(courtOne),
        findMany: jest.fn().mockImplementation(async ({ where }) => where.id?.in ? [courtTwo] : []),
      },
      courtSlot: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
      booking: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn().mockResolvedValue({ id: 'booking' }) },
      fixedScheduleOccurrence: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn().mockResolvedValue({ id: 'occurrence' }) },
      fixedSchedule: { create: jest.fn().mockResolvedValue({ id: 'schedule' }) },
      fixedScheduleAdjustment: { create: jest.fn() },
      invoice: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'invoice' }) },
      trainingClass: { findMany: jest.fn().mockResolvedValue([]) },
      classSession: { findMany: jest.fn().mockResolvedValue([]) },
      trainingTrialLesson: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn(),
      $transaction: jest.fn(),
    };
    db.$transaction.mockImplementation((write) => write(db));
    return db;
  }

  it('checks the selected courts and saves their reservations and prices under one invoice', async () => {
    const db = mockDatabase();
    db.courtSlot.findMany.mockImplementation(async ({ where }) =>
      where.courtId === courtTwo.id && where.slotDate.getTime() === tuesday.getTime() && where.time
        ? [{ time: '19:00', status: 'booked' }]
        : [],
    );
    const service = new FixedScheduleService(db as unknown as PrismaService);
    const preview = await service.preview(request);

    expect(preview.summary).toMatchObject({ availableCount: 7, unresolvableCount: 1 });
    expect(preview.pricing.estimatedTotal).toBe(1250000);
    expect(preview.occurrences.slice(0, 2)).toEqual([
      expect.objectContaining({ courtId: 1, courtName: 'Sân 1', timeStart: '18:00', amount: 200000, hasConflict: false }),
      expect.objectContaining({ courtId: 2, courtName: 'Sân 2', timeStart: '19:00', amount: 150000, hasConflict: true }),
    ]);

    const result = await service.confirm({
      ...request,
      customerName: 'Khách đặt sân',
      customerPhone: '0900000000',
      paymentMethod: PaymentMethod.CASH,
      decisions: preview.occurrences.map(({ date, timeStart, timeEnd, hasConflict }) => ({
        date, timeStart, timeEnd, action: hasConflict ? OccurrenceAction.SKIP : OccurrenceAction.KEEP,
      })),
    }, null);

    expect(result).toMatchObject({ scheduleId: 'schedule', totalAmount: 1250000, bookingsCreated: 7, skipped: 1 });
    expect(db.$queryRaw).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ values: [1, 2] }));
    expect(db.fixedSchedule.create).toHaveBeenCalledTimes(1);
    expect(db.fixedScheduleOccurrence.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ courtId: 2, occurrenceDate: tuesday, timeStart: '19:00', status: 'skipped' }),
    });
    expect(db.booking.create).not.toHaveBeenCalledWith({ data: expect.objectContaining({ bookingDate: tuesday }) });
    expect(db.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ courtId: 1, bookingDate: monday, timeStart: '18:00', amount: 200000 }),
    });
    expect(db.booking.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ courtId: 2, bookingDate: new Date('2099-03-24'), timeStart: '19:00', amount: 150000 }),
    });
    expect(db.courtSlot.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ courtId: 2, slotDate: new Date('2099-03-24'), time: '19:00' })],
    });
    expect(db.invoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        totalSnapshot: 1250000,
        items: { create: expect.arrayContaining([expect.objectContaining({ unitPriceSnapshot: 150000 })]) },
      }),
    });
  });

  it('rejects courts from another branch', async () => {
    const db = mockDatabase();
    db.court.findMany.mockResolvedValue([{ ...courtTwo, branchId: 4 }]);
    const service = new FixedScheduleService(db as unknown as PrismaService);

    await expect(service.preview(request)).rejects.toThrow('Các sân phải cùng cơ sở');
    expect(db.courtSlot.findMany).not.toHaveBeenCalled();
  });
});
