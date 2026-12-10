/**
 * Service xử lý Fixed Schedule (đặt sân cố định).
 * CHANGES:
 * - Thêm checkSlot(): trả về danh sách sân cùng chi nhánh + availability
 *   theo khung giờ mới user muốn đổi. FE dùng trong modal "Đổi giờ / Chọn sân".
 */

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CourtType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  FixedSchedulePreviewDto,
  FixedScheduleConfirmDto,
  CheckSlotDto,
  OccurrenceAction,
  PaymentMethod,
} from './dto/booking.dto';
import {
  DbClient,
  FixedScheduleRuleInput,
  normalizeDate,
  formatDate,
  dayLabel,
  buildHourSlots,
  resolveFixedSchedulePlan,
  nextInvoiceCode,
  checkSlotConflict,
  PreviewOccurrence,
} from './booking.helpers';
import { lockCourts } from './court-training-schedule';

const scheduleCourtSelect = {
  id: true,
  name: true,
  type: true,
  price: true,
  branchId: true,
  available: true,
} satisfies Prisma.CourtSelect;

type ScheduleCourt = Prisma.CourtGetPayload<{ select: typeof scheduleCourtSelect }>;

// ═══════════════════════════════════════════════════════════════
// SERVICE
// ═══════════════════════════════════════════════════════════════

@Injectable()
export class FixedScheduleService {
  constructor(private prisma: PrismaService) {}

  // ───────────────────────────────────────────────────────────
  // PUBLIC: PREVIEW
  // ───────────────────────────────────────────────────────────

  async preview(dto: FixedSchedulePreviewDto) {
    const plan = resolveFixedSchedulePlan(dto);
    const courtIds = this.getScheduleCourtIds(dto.courtId, plan.rules);
    const { primaryCourt: court, courtsById } = await this.getScheduleCourts(this.prisma, courtIds);

    if (plan.occurrences.length === 0) {
      throw new BadRequestException('Không có buổi nào trong khoảng đã chọn');
    }

    const hours = plan.occurrences[0].hours;

    const occurrences: PreviewOccurrence[] = await Promise.all(
      plan.occurrences.map((occurrence) =>
        this.buildPreviewOccurrence(
          occurrence.date,
          courtsById.get(occurrence.courtId ?? dto.courtId)!,
          occurrence.hours,
          occurrence.timeStart,
          occurrence.timeEnd,
        ),
      ),
    );

    const availableCount = occurrences.filter((o) => !o.hasConflict).length;
    const replaceableCount = occurrences.filter(
      (o) => o.hasConflict && o.suggestedReplacement !== null,
    ).length;
    const unresolvableCount = occurrences.filter(
      (o) => o.hasConflict && o.suggestedReplacement === null,
    ).length;

    const pricePerHour = Number(court.price);
    const estimatedTotal = occurrences.reduce((total, occurrence) => {
      if (occurrence.hasConflict && occurrence.suggestedReplacement === null) {
        return total;
      }
      return total + occurrence.amount;
    }, 0);

    return {
      court: {
        id: court.id,
        name: court.name,
        type: court.type,
        price: pricePerHour,
        branchId: court.branchId,
      },
      cycle: dto.cycle,
      bookingMode: plan.bookingMode,
      occurrenceCount: plan.requestedOccurrenceCount,
      rules: plan.rules,
      startDate: formatDate(plan.startDate),
      endDate: formatDate(plan.endDate),
      timeStart: plan.primaryTimeStart,
      timeEnd: plan.primaryTimeEnd,
      hoursPerSession: hours.length,
      occurrences,
      summary: {
        totalOccurrences: occurrences.length,
        availableCount,
        replaceableCount,
        unresolvableCount,
      },
      pricing: {
        pricePerHour,
        estimatedTotal,
        currency: 'VND',
      },
    };
  }

  // ───────────────────────────────────────────────────────────
  // PUBLIC: CHECK SLOT  ← NEW
  // ───────────────────────────────────────────────────────────

  /**
   * Kiểm tra availability của TẤT CẢ sân cùng chi nhánh + cùng type
   * theo ngày + khung giờ mới mà user muốn đổi.
   *
   * FE gọi khi:
   * 1. User bấm "Đổi giờ" trên 1 occurrence → chọn giờ mới → bấm "Kiểm tra"
   * 2. Response trả về danh sách sân với available: true/false
   * 3. User chọn 1 sân → FE gán action='custom' + replaceWithCourtId + customTimeStart/End
   *
   * Yêu cầu:
   * - courtId: sân GỐC của gói (để lấy branchId + type)
   * - date: ngày của buổi cần đổi (YYYY-MM-DD)
   * - timeStart / timeEnd: khung giờ MỚI user muốn
   */
  async checkSlot(dto: CheckSlotDto) {
    // Validate giờ hợp lệ
    const hours = buildHourSlots(dto.timeStart, dto.timeEnd);

    // Lấy thông tin sân gốc để biết branchId + type
    const originalCourt = await this.prisma.court.findUnique({
      where: { id: dto.courtId },
      select: { id: true, name: true, type: true, branchId: true, price: true },
    });
    if (!originalCourt) throw new NotFoundException('Sân không tồn tại');

    const date = normalizeDate(dto.date);

    // Lấy TẤT CẢ sân cùng chi nhánh, cùng type (bao gồm cả sân gốc)
    const allCourts = await this.prisma.court.findMany({
      where: {
        branchId: originalCourt.branchId,
        type: originalCourt.type,
        available: true,
      },
      select: { id: true, name: true, type: true, price: true },
      orderBy: { id: 'asc' },
    });

    // Check conflict cho từng sân
    const courtsWithAvailability = await Promise.all(
      allCourts.map(async (court) => {
        const conflicts = await checkSlotConflict(
          this.prisma,
          court.id,
          date,
          hours,
        );
        return {
          id: court.id,
          name: court.name,
          type: court.type,
          price: Number(court.price),
          available: conflicts.length === 0,
          // isOriginal giúp FE highlight sân gốc
          isOriginal: court.id === dto.courtId,
        };
      }),
    );

    return {
      date: formatDate(date),
      timeStart: dto.timeStart,
      timeEnd: dto.timeEnd,
      courts: courtsWithAvailability,
      // Summary nhanh để FE biết có available không
      hasAvailable: courtsWithAvailability.some((c) => c.available),
    };
  }

  // ───────────────────────────────────────────────────────────
  // PUBLIC: CONFIRM
  // ───────────────────────────────────────────────────────────

  async confirm(dto: FixedScheduleConfirmDto, userId: string | null) {
    const plan = resolveFixedSchedulePlan(dto);
    const courtIds = this.getScheduleCourtIds(dto.courtId, plan.rules);

    const billable = dto.decisions.filter(
      (d) =>
        d.action === OccurrenceAction.KEEP ||
        d.action === OccurrenceAction.REPLACE ||
        d.action === OccurrenceAction.CUSTOM,
    );
    if (billable.length === 0) {
      throw new BadRequestException(
        'Phải có ít nhất 1 buổi được giữ hoặc thay thế',
      );
    }

    for (const d of dto.decisions) {
      if (d.action === OccurrenceAction.REPLACE && !d.replaceWithCourtId) {
        throw new BadRequestException(
          `Buổi ${d.date}: action "replace" cần có replaceWithCourtId`,
        );
      }
      if (d.action === OccurrenceAction.CUSTOM) {
        if (!d.replaceWithCourtId) {
          throw new BadRequestException(
            `Buổi ${d.date}: action "custom" cần có replaceWithCourtId`,
          );
        }
        if (!d.customTimeStart || !d.customTimeEnd) {
          throw new BadRequestException(
            `Buổi ${d.date}: action "custom" cần có customTimeStart và customTimeEnd`,
          );
        }
      }
    }

    const occurrenceKey = (value: {
      date?: string | Date;
      dateKey?: string;
      timeStart?: string;
      timeEnd?: string;
    }) => {
      const dateKey =
        value.dateKey ??
        (value.date ? formatDate(normalizeDate(value.date)) : '');
      return `${dateKey}:${value.timeStart ?? ''}:${value.timeEnd ?? ''}`;
    };
    const occurrenceByKey = new Map(
      plan.occurrences.map((occurrence) => [
        occurrenceKey(occurrence),
        occurrence,
      ]),
    );
    const occurrenceByDate = new Map(
      plan.occurrences.map((occurrence) => [occurrence.dateKey, occurrence]),
    );
    const decisionKeys = new Set<string>();

    for (const decision of dto.decisions) {
      const dateKey = formatDate(normalizeDate(decision.date));
      const decisionKey =
        decision.timeStart && decision.timeEnd
          ? occurrenceKey({
              dateKey,
              timeStart: decision.timeStart,
              timeEnd: decision.timeEnd,
            })
          : dateKey;
      if (decisionKeys.has(decisionKey)) {
        throw new BadRequestException(
          `Buổi ${decision.date} bị gửi quyết định trùng.`,
        );
      }
      const exists =
        decision.timeStart && decision.timeEnd
          ? occurrenceByKey.has(decisionKey)
          : occurrenceByDate.has(dateKey);
      if (!exists) {
        throw new BadRequestException(
          `Buổi ${decision.date} không thuộc lịch cố định đã chọn.`,
        );
      }
      decisionKeys.add(decisionKey);
    }

    const missingOccurrence = plan.occurrences.find(
      (occurrence) => !decisionKeys.has(occurrenceKey(occurrence)),
    );
    if (missingOccurrence) {
      throw new BadRequestException(
        `Thiếu quyết định cho buổi ${missingOccurrence.dateKey}.`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const lockedCourts = new Set(courtIds);
      for (const decision of billable) {
        if (decision.action !== OccurrenceAction.KEEP) {
          lockedCourts.add(decision.replaceWithCourtId!);
        }
      }
      await lockCourts(tx, [...lockedCourts]);
      const { primaryCourt, courtsById } = await this.getScheduleCourts(tx, courtIds);

      const pricePerHour = Number(primaryCourt.price);
      const totalAmount = billable.reduce((total, decision) => {
        const dateKey = formatDate(normalizeDate(decision.date));
        const occurrence =
          decision.timeStart && decision.timeEnd
            ? occurrenceByKey.get(
                occurrenceKey({
                  dateKey,
                  timeStart: decision.timeStart,
                  timeEnd: decision.timeEnd,
                }),
              )!
            : occurrenceByDate.get(dateKey)!;
        const hours =
          decision.action === OccurrenceAction.CUSTOM &&
          decision.customTimeStart &&
          decision.customTimeEnd
            ? buildHourSlots(decision.customTimeStart, decision.customTimeEnd)
            : occurrence.hours;
        const court = courtsById.get(occurrence.courtId ?? dto.courtId)!;
        return total + Number(court.price) * hours.length;
      }, 0);

      const adjustmentLimit =
        dto.adjustmentLimit ?? (dto.cycle === 'monthly' ? 2 : 1);

      const fixedSchedule = await tx.fixedSchedule.create({
        data: {
          userId,
          courtId: dto.courtId,
          cycle: dto.cycle as any,
          bookingMode: plan.bookingMode,
          requestedOccurrenceCount: plan.requestedOccurrenceCount ?? null,
          rules: plan.rules as any,
          startDate: plan.startDate,
          endDate: plan.endDate,
          timeStart: plan.primaryTimeStart,
          timeEnd: plan.primaryTimeEnd,
          customerName: dto.customerName,
          customerPhone: dto.customerPhone,
          customerEmail: dto.customerEmail || null,
          paymentMethod: dto.paymentMethod,
          pricePerHourSnapshot: pricePerHour,
          totalAmountSnapshot: totalAmount,
          occurrenceCount: billable.length,
          adjustmentLimit,
          adjustmentUsed: 0,
          paymentNote: dto.paymentNote?.trim() || null,
          status: 'pending',
        },
        select: { id: true, status: true },
      });

      const createdBookings: any[] = [];
      const invoiceItems: any[] = [];

      for (const decision of dto.decisions) {
        const dateKey = formatDate(normalizeDate(decision.date));
        const plannedOccurrence =
          decision.timeStart && decision.timeEnd
            ? occurrenceByKey.get(
                occurrenceKey({
                  dateKey,
                  timeStart: decision.timeStart,
                  timeEnd: decision.timeEnd,
                }),
              )!
            : occurrenceByDate.get(dateKey)!;
        const originalCourt = courtsById.get(plannedOccurrence.courtId ?? dto.courtId)!;
        const occurrencePricePerHour = Number(originalCourt.price);
        if (decision.action === OccurrenceAction.SKIP) {
          await this.handleSkipDecision(tx, fixedSchedule.id, decision, {
            courtId: originalCourt.id,
            timeStart: plannedOccurrence.timeStart,
            timeEnd: plannedOccurrence.timeEnd,
            pricePerHour: occurrencePricePerHour,
          });
          continue;
        }

        const result = await this.handleBillableDecision(tx, {
          decision,
          fixedScheduleId: fixedSchedule.id,
          originalCourt,
          hours: plannedOccurrence.hours,
          pricePerHour: occurrencePricePerHour,
          customerName: dto.customerName,
          customerPhone: dto.customerPhone,
          customerEmail: dto.customerEmail,
          userId,
          paymentMethod: dto.paymentMethod,
          timeStart: plannedOccurrence.timeStart,
          timeEnd: plannedOccurrence.timeEnd,
        });
        createdBookings.push(result.booking);
        invoiceItems.push(result.invoiceItem);
      }

      // Tổng thực tế = tổng các invoice items (đã xét custom hours)
      const actualTotal = invoiceItems.reduce(
        (sum, item) => sum + Number(item.lineTotalSnapshot),
        0,
      );

      // Cập nhật totalAmountSnapshot nếu custom action thay đổi tổng tiền
      if (actualTotal !== totalAmount) {
        await tx.fixedSchedule.update({
          where: { id: fixedSchedule.id },
          data: { totalAmountSnapshot: actualTotal },
          select: { id: true },
        });
      }

      const invoice = await tx.invoice.create({
        data: {
          code: await nextInvoiceCode(tx, 'FS'),
          fixedScheduleId: fixedSchedule.id,
          customerName: dto.customerName,
          customerPhone: dto.customerPhone,
          customerEmail: dto.customerEmail || null,
          subtotalSnapshot: actualTotal,
          totalSnapshot: actualTotal,
          paymentMethod: dto.paymentMethod,
          status: 'unpaid',
          items: { create: invoiceItems },
        },
      });

      return {
        scheduleId: fixedSchedule.id,
        invoiceId: invoice.id,
        invoiceCode: invoice.code,
        totalAmount: actualTotal,
        bookingsCreated: createdBookings.length,
        skipped: dto.decisions.length - billable.length,
        status: fixedSchedule.status,
        paymentMethod: dto.paymentMethod,
      };
    });
  }

  private getScheduleCourtIds(primaryCourtId: number, rules: FixedScheduleRuleInput[]) {
    return [...new Set([primaryCourtId, ...rules.map((rule) => rule.courtId ?? primaryCourtId)])];
  }

  private async getScheduleCourts(db: DbClient, [primaryCourtId, ...otherCourtIds]: number[]) {
    const primaryCourt = await db.court.findUnique({
      where: { id: primaryCourtId },
      select: scheduleCourtSelect,
    });
    if (!primaryCourt) throw new NotFoundException('Sân không tồn tại');
    if (!primaryCourt.available) throw new BadRequestException('Sân hiện đang đóng cửa');

    const courtsById = new Map([[primaryCourt.id, primaryCourt]]);
    if (otherCourtIds.length > 0) {
      const otherCourts = await db.court.findMany({
        where: { id: { in: otherCourtIds } },
        select: scheduleCourtSelect,
      });
      if (otherCourts.length !== otherCourtIds.length) {
        throw new NotFoundException('Sân không tồn tại');
      }
      for (const court of otherCourts) {
        if (court.branchId !== primaryCourt.branchId) {
          throw new BadRequestException('Các sân phải cùng cơ sở');
        }
        if (!court.available) throw new BadRequestException(`${court.name} hiện đang đóng cửa`);
        courtsById.set(court.id, court);
      }
    }

    return { primaryCourt, courtsById };
  }

  // ───────────────────────────────────────────────────────────
  // PRIVATE: HANDLE SKIP DECISION
  // ───────────────────────────────────────────────────────────

  private async handleSkipDecision(
    tx: Prisma.TransactionClient,
    fixedScheduleId: string,
    decision: { date: string; reason?: string },
    ctx: {
      courtId: number;
      timeStart: string;
      timeEnd: string;
      pricePerHour: number;
    },
  ) {
    const occDate = normalizeDate(decision.date);
    await tx.fixedScheduleOccurrence.create({
      data: {
        fixedScheduleId,
        courtId: ctx.courtId,
        occurrenceDate: occDate,
        dayLabel: dayLabel(occDate),
        timeStart: ctx.timeStart,
        timeEnd: ctx.timeEnd,
        pricePerHourSnapshot: ctx.pricePerHour,
        amountSnapshot: 0,
        status: 'skipped',
      },
    });

    await tx.fixedScheduleAdjustment.create({
      data: {
        fixedScheduleId,
        type: 'skip',
        oldCourtId: ctx.courtId,
        oldDate: occDate,
        oldTimeStart: ctx.timeStart,
        oldTimeEnd: ctx.timeEnd,
        note: decision.reason || 'Bỏ qua khi confirm gói',
      },
    });
  }

  // ───────────────────────────────────────────────────────────
  // PRIVATE: HANDLE KEEP/REPLACE/CUSTOM DECISION
  // ───────────────────────────────────────────────────────────

  private async handleBillableDecision(
    tx: Prisma.TransactionClient,
    args: {
      decision: {
        date: string;
        action: OccurrenceAction;
        replaceWithCourtId?: number;
        customDate?: string;
        customTimeStart?: string;
        customTimeEnd?: string;
      };
      fixedScheduleId: string;
      originalCourt: ScheduleCourt;
      hours: string[];
      pricePerHour: number;
      customerName: string;
      customerPhone: string;
      customerEmail?: string;
      userId: string | null;
      paymentMethod: PaymentMethod;
      timeStart: string;
      timeEnd: string;
    },
  ) {
    const { decision, fixedScheduleId, originalCourt } = args;
    const isCustom = decision.action === OccurrenceAction.CUSTOM;
    const originalOccDate = normalizeDate(decision.date);
    const occDate = normalizeDate(
      isCustom && decision.customDate ? decision.customDate : decision.date,
    );
    const effectiveTimeStart =
      isCustom && decision.customTimeStart
        ? decision.customTimeStart
        : args.timeStart;
    const effectiveTimeEnd =
      isCustom && decision.customTimeEnd
        ? decision.customTimeEnd
        : args.timeEnd;
    const effectiveHours = isCustom
      ? buildHourSlots(effectiveTimeStart, effectiveTimeEnd)
      : args.hours;

    const targetCourtId =
      decision.action === OccurrenceAction.KEEP
        ? originalCourt.id
        : decision.replaceWithCourtId!;

    const targetCourt =
      targetCourtId === originalCourt.id
        ? originalCourt
        : await tx.court.findUnique({
            where: { id: targetCourtId },
            select: scheduleCourtSelect,
          });

    if (!targetCourt)
      throw new NotFoundException(`Sân ID ${targetCourtId} không tồn tại`);

    if (
      decision.action !== OccurrenceAction.KEEP &&
      targetCourt.branchId !== originalCourt.branchId
    ) {
      throw new BadRequestException(
        'Sân thay thế phải cùng chi nhánh với sân gốc',
      );
    }

    if (!targetCourt.available) {
      throw new BadRequestException('Sân thay thế hiện đang đóng cửa');
    }

    if (
      decision.action !== OccurrenceAction.KEEP &&
      targetCourt.type !== originalCourt.type
    ) {
      throw new BadRequestException('Sân thay thế phải cùng loại với sân gốc');
    }

    const conflicts = await checkSlotConflict(
      tx,
      targetCourtId,
      occDate,
      effectiveHours,
      { timeStart: effectiveTimeStart, timeEnd: effectiveTimeEnd },
    );
    if (conflicts.some((slot) => slot.status === 'training')) {
      throw new ConflictException(`Buổi ${formatDate(occDate)} (${effectiveTimeStart}–${effectiveTimeEnd}) trùng lịch học trên sân`);
    }
    if (conflicts.length > 0) {
      throw new ConflictException(
        `Buổi ${formatDate(occDate)} sân ID ${targetCourtId} (${effectiveTimeStart}-${effectiveTimeEnd}) đã có người đặt: ${conflicts.map((c) => c.time).join(', ')}`,
      );
    }

    const occurrenceAmount = args.pricePerHour * effectiveHours.length;

    const occurrence = await tx.fixedScheduleOccurrence.create({
      data: {
        fixedScheduleId,
        courtId: targetCourtId,
        occurrenceDate: occDate,
        dayLabel: dayLabel(occDate),
        timeStart: effectiveTimeStart,
        timeEnd: effectiveTimeEnd,
        pricePerHourSnapshot: args.pricePerHour,
        amountSnapshot: occurrenceAmount,
        status: 'scheduled',
      },
    });

    const booking = await tx.booking.create({
      data: {
        courtId: targetCourtId,
        branchId: targetCourt.branchId,
        userId: args.userId,
        bookingDate: occDate,
        dayLabel: dayLabel(occDate),
        timeStart: effectiveTimeStart,
        timeEnd: effectiveTimeEnd,
        people: 2,
        amount: occurrenceAmount,
        pricePerHour: args.pricePerHour,
        paymentMethod: args.paymentMethod,
        customerName: args.customerName,
        customerPhone: args.customerPhone,
        customerEmail: args.customerEmail || null,
        status: 'pending',
        fixedScheduleId,
        fixedOccurrenceId: occurrence.id,
      },
    });

    await tx.courtSlot.createMany({
      data: effectiveHours.map((time) => ({
        courtId: targetCourtId,
        slotDate: occDate,
        dateLabel: dayLabel(occDate),
        time,
        status: 'hold',
        bookedBy: args.customerName,
        phone: args.customerPhone,
        bookingId: booking.id,
      })),
    });

    if (decision.action !== OccurrenceAction.KEEP) {
      await tx.fixedScheduleAdjustment.create({
        data: {
          fixedScheduleId,
          occurrenceId: occurrence.id,
          type: isCustom ? 'reschedule' : 'change_court',
          oldCourtId: originalCourt.id,
          newCourtId: targetCourtId,
          oldDate: originalOccDate,
          newDate: occDate,
          oldTimeStart: args.timeStart,
          newTimeStart: effectiveTimeStart,
          oldTimeEnd: args.timeEnd,
          newTimeEnd: effectiveTimeEnd,
          note: isCustom
            ? `Đổi ngày/giờ + sân khi confirm gói: ${formatDate(originalOccDate)} -> ${formatDate(occDate)} ${effectiveTimeStart}-${effectiveTimeEnd}`
            : 'Tự động bù sân khi confirm gói',
        },
      });
    }

    return {
      booking,
      invoiceItem: {
        description: `${targetCourt.name} - ${formatDate(occDate)} ${effectiveTimeStart}-${effectiveTimeEnd}`,
        quantity: effectiveHours.length,
        unitPriceSnapshot: args.pricePerHour,
        lineTotalSnapshot: occurrenceAmount,
      },
    };
  }

  // ───────────────────────────────────────────────────────────
  // PRIVATE: BUILD PREVIEW OCCURRENCE
  // ───────────────────────────────────────────────────────────

  private async buildPreviewOccurrence(
    date: Date,
    originalCourt: ScheduleCourt,
    hours: string[],
    timeStart: string,
    timeEnd: string,
  ): Promise<PreviewOccurrence> {
    const occurrence = {
      courtId: originalCourt.id,
      courtName: originalCourt.name,
      amount: Number(originalCourt.price) * hours.length,
      date: formatDate(date),
      dayLabel: dayLabel(date),
      timeStart,
      timeEnd,
    };
    const conflicts = await checkSlotConflict(
      this.prisma,
      originalCourt.id,
      date,
      hours,
    );

    if (conflicts.length === 0) {
      return {
        ...occurrence,
        hasConflict: false,
        conflicts: [],
        suggestedReplacement: null,
      };
    }

    const replacement = await this.findAlternativeCourt(
      originalCourt.branchId,
      originalCourt.id,
      originalCourt.type,
      date,
      hours,
    );

    return {
      ...occurrence,
      hasConflict: true,
      conflicts,
      suggestedReplacement: replacement
        ? {
            courtId: replacement.id,
            courtName: replacement.name,
            courtType: replacement.type,
            timeStart,
            timeEnd,
          }
        : null,
    };
  }

  // ───────────────────────────────────────────────────────────
  // PRIVATE: FIND ALTERNATIVE COURT
  // ───────────────────────────────────────────────────────────

  private async findAlternativeCourt(
    branchId: number,
    excludeCourtId: number,
    courtType: CourtType,
    date: Date,
    hours: string[],
  ) {
    const candidates = await this.prisma.court.findMany({
      where: {
        branchId,
        available: true,
        type: courtType,
        id: { not: excludeCourtId },
      },
      select: { id: true, name: true, type: true, price: true },
      orderBy: { id: 'asc' },
    });

    for (const court of candidates) {
      const conflicts = await checkSlotConflict(
        this.prisma,
        court.id,
        date,
        hours,
      );
      if (conflicts.length === 0) return court;
    }
    return null;
  }

}
