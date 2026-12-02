import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  // 1. Clear all remaining/stale notifications
  const commNotifs = await prisma.communityNotification.deleteMany({});
  const closedConsults = await prisma.trainingConsultation.updateMany({
    where: { status: 'new' },
    data: { status: 'closed' },
  });
  const pendingLeaves = await prisma.studentLeaveRequest.deleteMany({
    where: { status: 'pending' },
  });

  // 2. Delete all non-tuition invoices & payments (keeps real T10/T11 training tuition!)
  const nonTuitionInvoices = await prisma.invoice.findMany({
    where: { tuitionStatementId: null },
    select: { id: true },
  });
  const invIds = nonTuitionInvoices.map((i) => i.id);
  let delPayments = 0;
  let delInvoices = 0;
  if (invIds.length > 0) {
    delPayments = (await prisma.payment.deleteMany({ where: { invoiceId: { in: invIds } } })).count;
    await prisma.invoiceItem.deleteMany({ where: { invoiceId: { in: invIds } } });
    delInvoices = (await prisma.invoice.deleteMany({ where: { id: { in: invIds } } })).count;
  }

  // 3. Delete all old/test bookings, court slots, fixed schedules
  await prisma.communityMatch.updateMany({ data: { bookingId: null } }).catch(() => null);
  const delSlots = (await prisma.courtSlot.deleteMany({})).count;
  const delBookings = (await prisma.booking.deleteMany({})).count;
  const delFixedOcc = (await prisma.fixedScheduleOccurrence.deleteMany({})).count;
  const delFixed = (await prisma.fixedSchedule.deleteMany({})).count;

  // 4. Delete all old/test orders, sales orders, purchase orders
  await prisma.orderItem.deleteMany({});
  const delOrders = (await prisma.order.deleteMany({})).count;
  await prisma.salesOrderItem.deleteMany({});
  const delSales = (await prisma.salesOrder.deleteMany({})).count;
  const delPOs = (await prisma.purchaseOrder.deleteMany({})).count;

  // 5. Reset old imported attendance updatedAt to sessionDate so they never trigger 48h bells
  await prisma.$executeRaw`
    UPDATE "training_attendances" a
    SET "updated_at" = s."session_date" + INTERVAL '14 hours'
    FROM "class_sessions" s
    WHERE a."session_id" = s."id"
      AND s."session_date" < DATE '2026-12-01'
  `;

  console.log('=== CLEANUP COMPLETE ===', {
    commNotifsDeleted: commNotifs.count,
    consultsClosed: closedConsults.count,
    pendingLeavesDeleted: pendingLeaves.count,
    nonTuitionPaymentsDeleted: delPayments,
    nonTuitionInvoicesDeleted: delInvoices,
    courtSlotsDeleted: delSlots,
    bookingsDeleted: delBookings,
    fixedOccurrencesDeleted: delFixedOcc,
    fixedSchedulesDeleted: delFixed,
    ordersDeleted: delOrders,
    salesOrdersDeleted: delSales,
    purchaseOrdersDeleted: delPOs,
  });
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
