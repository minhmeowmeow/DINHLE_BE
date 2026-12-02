import { PrismaClient } from '@prisma/client'
import * as bcrypt from 'bcrypt'
import * as fs from 'fs'
import * as path from 'path'
import {
  DEFAULT_BRANCH_STAFF_PERMISSIONS,
  DEFAULT_MANAGER_PERMISSIONS,
} from '../src/auth/staff-permissions'

const prisma = new PrismaClient()

const STAFF_PASSWORDS = {
  nv_vin1: 'Vin1@2026',
  nv_vin3: 'Vin3@2026',
  ql_1: 'QuanLy1@2026',
  ql_2: 'QuanLy2@2026',
}

async function main() {
  console.log('=== Bắt đầu cấu hình lại 2 kho + phiếu ship + 5 tài khoản quản trị/nhân viên ===')

  // 1. Tìm Admin chính
  const admin = await prisma.user.findUnique({ where: { username: 'admin' } })
  if (!admin) throw new Error('Không tìm thấy tài khoản admin trong DB!')

  // Đảm bảo admin có role=admin, không gắn kho/chi nhánh cố định
  await prisma.user.update({
    where: { id: admin.id },
    data: { role: 'admin', warehouseId: null, branchId: null, permissions: null as any },
  })

  // 2. Tìm cơ sở V1 và V3 + các cơ sở active khác
  const branches = await prisma.branch.findMany({
    where: { isActive: true },
    orderBy: { id: 'asc' },
  })
  const v1 = branches.find((b) => b.code === 'V1')
  const v3 = branches.find((b) => b.code === 'V3')
  if (!v1 || !v3) {
    throw new Error(`Thiếu cơ sở V1 hoặc V3 trong DB (V1=${v1?.id}, V3=${v3?.id})`)
  }
  const shipBranches = branches.filter((b) => b.code && b.code !== 'V1')

  // 3. Cấu hình đúng 2 kho: Kho chính Vin 1 (isHub=true) và Kho con Vin 3 (isHub=false)
  const existingWarehouses = await prisma.warehouse.findMany({ orderBy: { id: 'asc' } })

  let vin1Wh = existingWarehouses.find((w) => w.branchId === v1.id || w.name === 'Kho chính Vin 1')
  if (vin1Wh) {
    vin1Wh = await prisma.warehouse.update({
      where: { id: vin1Wh.id },
      data: { name: 'Kho chính Vin 1', branchId: v1.id, isHub: true, isActive: true },
    })
  } else {
    vin1Wh = await prisma.warehouse.create({
      data: { name: 'Kho chính Vin 1', branchId: v1.id, isHub: true, isActive: true },
    })
  }

  let vin3Wh = existingWarehouses.find(
    (w) => w.id !== vin1Wh!.id && (w.branchId === v3.id || w.name === 'Kho con Vin 3'),
  )
  if (vin3Wh) {
    vin3Wh = await prisma.warehouse.update({
      where: { id: vin3Wh.id },
      data: { name: 'Kho con Vin 3', branchId: v3.id, isHub: false, isActive: true },
    })
  } else {
    vin3Wh = await prisma.warehouse.create({
      data: { name: 'Kho con Vin 3', branchId: v3.id, isHub: false, isActive: true },
    })
  }

  const keepWhIds = [vin1Wh.id, vin3Wh.id]
  const oldWhIds = existingWarehouses.map((w) => w.id).filter((id) => !keepWhIds.includes(id))

  // 4. Gom tồn kho từ các kho cũ về Kho chính Vin 1 và Kho con Vin 3
  const allInventory = await prisma.inventory.findMany({ orderBy: { id: 'asc' } })
  const bySku = new Map<
    string,
    {
      sku: string
      name: string
      category: string
      productId: number | null
      unitCost: number
      reorderPoint: number
      totalOnHand: number
    }
  >()

  for (const item of allInventory) {
    const prev = bySku.get(item.sku)
    if (!prev) {
      bySku.set(item.sku, {
        sku: item.sku,
        name: item.name,
        category: item.category,
        productId: item.productId,
        unitCost: Number(item.unitCost),
        reorderPoint: item.reorderPoint,
        totalOnHand: item.onHand,
      })
    } else {
      prev.totalOnHand += item.onHand
      if (!prev.productId && item.productId) prev.productId = item.productId
    }
  }

  // Upsert tồn kho cho Kho chính Vin 1 & Kho con Vin 3
  for (const skuInfo of bySku.values()) {
    const vin1Qty = Math.max(skuInfo.totalOnHand, 40)
    const vin3Qty = Math.max(Math.round(vin1Qty * 0.3), 12)

    await prisma.inventory.upsert({
      where: { sku_warehouseId: { sku: skuInfo.sku, warehouseId: vin1Wh.id } },
      update: {
        name: skuInfo.name,
        category: skuInfo.category,
        productId: skuInfo.productId,
        onHand: vin1Qty,
        reserved: 0,
        available: vin1Qty,
        reorderPoint: Math.max(skuInfo.reorderPoint, 10),
        unitCost: skuInfo.unitCost,
      },
      create: {
        sku: skuInfo.sku,
        name: skuInfo.name,
        category: skuInfo.category,
        productId: skuInfo.productId,
        warehouseId: vin1Wh.id,
        onHand: vin1Qty,
        reserved: 0,
        available: vin1Qty,
        reorderPoint: Math.max(skuInfo.reorderPoint, 10),
        unitCost: skuInfo.unitCost,
      },
    })

    await prisma.inventory.upsert({
      where: { sku_warehouseId: { sku: skuInfo.sku, warehouseId: vin3Wh.id } },
      update: {
        name: skuInfo.name,
        category: skuInfo.category,
        productId: skuInfo.productId,
        onHand: vin3Qty,
        reserved: 0,
        available: vin3Qty,
        reorderPoint: Math.max(Math.min(skuInfo.reorderPoint, 8), 5),
        unitCost: skuInfo.unitCost,
      },
      create: {
        sku: skuInfo.sku,
        name: skuInfo.name,
        category: skuInfo.category,
        productId: skuInfo.productId,
        warehouseId: vin3Wh.id,
        onHand: vin3Qty,
        reserved: 0,
        available: vin3Qty,
        reorderPoint: Math.max(Math.min(skuInfo.reorderPoint, 8), 5),
        unitCost: skuInfo.unitCost,
      },
    })
  }

  // Chuyển toàn bộ FK từ kho cũ sang Kho chính Vin 1 rồi xóa các kho cũ
  if (oldWhIds.length > 0) {
    await prisma.user.updateMany({
      where: { warehouseId: { in: oldWhIds } },
      data: { warehouseId: vin1Wh.id },
    })
    await prisma.inventoryTransaction.updateMany({
      where: { warehouseId: { in: oldWhIds } },
      data: { warehouseId: vin1Wh.id },
    })
    await prisma.purchaseOrder.updateMany({
      where: { warehouseId: { in: oldWhIds } },
      data: { warehouseId: vin1Wh.id },
    })
    await prisma.adminWarehouseSlip.updateMany({
      where: { warehouseId: { in: oldWhIds } },
      data: { warehouseId: vin1Wh.id },
    })
    await prisma.transferRequest.updateMany({
      where: { fromWarehouseId: { in: oldWhIds } },
      data: { fromWarehouseId: vin1Wh.id },
    })
    await prisma.transferRequest.updateMany({
      where: { toWarehouseId: { in: oldWhIds } },
      data: { toWarehouseId: vin3Wh.id },
    })
    // Tránh transferRequest tự trỏ cùng kho (vin1 -> vin1)
    await prisma.transferRequest.deleteMany({
      where: { fromWarehouseId: vin1Wh.id, toWarehouseId: vin1Wh.id },
    })
    await prisma.inventory.deleteMany({
      where: { warehouseId: { in: oldWhIds } },
    })
    await prisma.warehouse.deleteMany({
      where: { id: { in: oldWhIds } },
    })
  }

  // 5. Xóa toàn bộ tài khoản kho/nhân viên cũ và tạo đúng 4 nhân viên mới (+ 1 admin = 5 tài khoản)
  const keepUsernames = ['admin', 'nv_vin1', 'nv_vin3', 'ql_1', 'ql_2']
  const oldStaff = await prisma.user.findMany({
    where: {
      role: { in: ['employee', 'admin'] },
      username: { notIn: keepUsernames },
    },
    select: { id: true, username: true },
  })
  const oldStaffIds = oldStaff.map((u) => u.id)

  if (oldStaffIds.length > 0) {
    // Reassign mọi khóa ngoại của nhân viên cũ về admin để xóa an toàn
    await prisma.adminWarehouseSlip.updateMany({ where: { createdBy: { in: oldStaffIds } }, data: { createdBy: admin.id } })
    await prisma.adminWarehouseSlip.updateMany({ where: { assignedTo: { in: oldStaffIds } }, data: { assignedTo: admin.id } })
    await prisma.adminWarehouseSlip.updateMany({ where: { processedBy: { in: oldStaffIds } }, data: { processedBy: admin.id } })
    await prisma.order.updateMany({ where: { approvedBy: { in: oldStaffIds } }, data: { approvedBy: admin.id } })
    await prisma.order.updateMany({ where: { userId: { in: oldStaffIds } }, data: { userId: admin.id } })
    await prisma.salesOrder.updateMany({ where: { createdBy: { in: oldStaffIds } }, data: { createdBy: admin.id } })
    await prisma.salesOrder.updateMany({ where: { approvedBy: { in: oldStaffIds } }, data: { approvedBy: admin.id } })
    await prisma.purchaseOrder.updateMany({ where: { createdBy: { in: oldStaffIds } }, data: { createdBy: admin.id } })
    await prisma.transferRequest.updateMany({ where: { createdBy: { in: oldStaffIds } }, data: { createdBy: admin.id } })
    await prisma.transferRequest.updateMany({ where: { approvedBy: { in: oldStaffIds } }, data: { approvedBy: admin.id } })
    await prisma.booking.updateMany({ where: { userId: { in: oldStaffIds } }, data: { userId: admin.id } })
    await prisma.fixedSchedule.updateMany({ where: { userId: { in: oldStaffIds } }, data: { userId: admin.id } })
    await prisma.classSession.updateMany({ where: { takenById: { in: oldStaffIds } }, data: { takenById: admin.id } })
    await prisma.attendance.updateMany({ where: { updatedById: { in: oldStaffIds } }, data: { updatedById: admin.id } })
    await prisma.studentLeaveRequest.updateMany({ where: { reviewedById: { in: oldStaffIds } }, data: { reviewedById: admin.id } })
    await prisma.studentLeaveRequest.updateMany({ where: { cancelledById: { in: oldStaffIds } }, data: { cancelledById: admin.id } })
    await prisma.packagePriceHistory.updateMany({ where: { changedById: { in: oldStaffIds } }, data: { changedById: admin.id } })
    await prisma.studentPriceHistory.updateMany({ where: { lockedById: { in: oldStaffIds } }, data: { lockedById: admin.id } })

    await prisma.user.deleteMany({ where: { id: { in: oldStaffIds } } })
  }

  // Upsert 4 tài khoản nhân viên mới
  const staffSpecs = [
    {
      username: 'nv_vin1',
      password: STAFF_PASSWORDS.nv_vin1,
      fullName: 'Nhân viên Vin 1',
      email: 'nv.vin1@dinhle.vn',
      phone: '0901000011',
      branchId: v1.id,
      warehouseId: vin1Wh.id,
      permissions: DEFAULT_BRANCH_STAFF_PERMISSIONS,
    },
    {
      username: 'nv_vin3',
      password: STAFF_PASSWORDS.nv_vin3,
      fullName: 'Nhân viên Vin 3',
      email: 'nv.vin3@dinhle.vn',
      phone: '0901000013',
      branchId: v3.id,
      warehouseId: vin3Wh.id,
      permissions: DEFAULT_BRANCH_STAFF_PERMISSIONS,
    },
    {
      username: 'ql_1',
      password: STAFF_PASSWORDS.ql_1,
      fullName: 'Nhân viên Quản lý 1',
      email: 'quanly1@dinhle.vn',
      phone: '0901000021',
      branchId: null,
      warehouseId: null,
      permissions: DEFAULT_MANAGER_PERMISSIONS,
    },
    {
      username: 'ql_2',
      password: STAFF_PASSWORDS.ql_2,
      fullName: 'Nhân viên Quản lý 2',
      email: 'quanly2@dinhle.vn',
      phone: '0901000022',
      branchId: null,
      warehouseId: null,
      permissions: DEFAULT_MANAGER_PERMISSIONS,
    },
  ]

  const staffUsers: Record<string, { id: string; username: string }> = {}
  for (const spec of staffSpecs) {
    const passwordHash = await bcrypt.hash(spec.password, 10)
    const u = await prisma.user.upsert({
      where: { username: spec.username },
      update: {
        fullName: spec.fullName,
        email: spec.email,
        phone: spec.phone,
        role: 'employee',
        branchId: spec.branchId,
        warehouseId: spec.warehouseId,
        permissions: spec.permissions as any,
      },
      create: {
        username: spec.username,
        passwordHash,
        fullName: spec.fullName,
        email: spec.email,
        phone: spec.phone,
        role: 'employee',
        branchId: spec.branchId,
        warehouseId: spec.warehouseId,
        permissions: spec.permissions as any,
      },
    })
    staffUsers[spec.username] = { id: u.id, username: u.username }
  }

  // 6. Tạo các phiếu ship hàng đi các cơ sở với số lượng tượng trưng (idempotent)
  await prisma.adminWarehouseSlip.deleteMany({
    where: { note: { contains: '[SHIP-CO-SO]' } },
  })
  await prisma.transferRequest.deleteMany({
    where: { reason: { contains: '[SHIP-CO-SO]' } },
  })

  const vin1Items = await prisma.inventory.findMany({
    where: { warehouseId: vin1Wh.id },
    orderBy: [{ category: 'asc' }, { sku: 'asc' }],
    take: 4,
  })

  if (vin1Items.length > 0) {
    // 6a. Phiếu điều chuyển từ Kho chính Vin 1 → Kho con Vin 3 (số lượng tượng trưng)
    await prisma.transferRequest.create({
      data: {
        date: new Date(),
        fromWarehouseId: vin1Wh.id,
        toWarehouseId: vin3Wh.id,
        reason: '[SHIP-CO-SO] Điều chuyển định kỳ từ Kho chính Vin 1 sang Kho con Vin 3 (số lượng tượng trưng)',
        status: 'completed',
        pickupMethod: 'delivery',
        createdBy: staffUsers.nv_vin1.id,
        approvedBy: admin.id,
        approvedAt: new Date(),
        completedAt: new Date(),
        items: {
          create: vin1Items.slice(0, 3).map((item, idx) => ({
            sku: item.sku,
            name: item.name,
            qty: idx === 0 ? 5 : idx === 1 ? 10 : 2,
            availableAtRequest: item.available,
          })),
        },
      },
    })

    // 6b. Phiếu xuất/ship từ Kho chính Vin 1 đi từng cơ sở còn lại (số lượng tượng trưng)
    for (let i = 0; i < shipBranches.length; i++) {
      const br = shipBranches[i]
      const isProcessed = i < Math.ceil(shipBranches.length / 2)
      const pickItems = vin1Items.slice(0, 2)
      await prisma.adminWarehouseSlip.create({
        data: {
          type: 'export',
          warehouseId: vin1Wh.id,
          note: `[SHIP-CO-SO] Phiếu ship hàng từ Kho chính Vin 1 đi cơ sở ${br.code} (${br.name}) - số lượng tượng trưng`,
          status: isProcessed ? 'processed' : 'pending',
          createdBy: admin.id,
          assignedTo: br.code === 'V3' ? staffUsers.nv_vin3.id : staffUsers.nv_vin1.id,
          processedBy: isProcessed ? staffUsers.nv_vin1.id : null,
          processedAt: isProcessed ? new Date() : null,
          items: {
            create: pickItems.map((item, idx) => ({
              sku: item.sku,
              name: item.name,
              qty: idx === 0 ? 3 : 5,
              unitCost: item.unitCost,
            })),
          },
        },
      })
    }
  }

  // 7. Xuất file tài khoản (git-ignored trong backups/)
  const backupDir = path.resolve(__dirname, '..', '..', 'backups')
  fs.mkdirSync(backupDir, { recursive: true })
  const tsvLines = [
    'username\tpassword\trole\tstaff_type\tfull_name\tbranch\twarehouse\tpermissions_summary',
    `admin\t(giữ nguyên mật khẩu hiện tại)\tadmin\tadmin\t${admin.fullName}\tToàn hệ thống\tTổng kho\tToàn quyền + Bật/tắt quyền nhân viên`,
    `nv_vin1\t${STAFF_PASSWORDS.nv_vin1}\temployee\tbranch_staff\tNhân viên Vin 1\tV1\tKho chính Vin 1\tXem tổng kho + Đặt sân, Bán hàng, Kho (Admin bật/tắt)`,
    `nv_vin3\t${STAFF_PASSWORDS.nv_vin3}\temployee\tbranch_staff\tNhân viên Vin 3\tV3\tKho con Vin 3\tXem tổng kho + Đặt sân, Bán hàng, Kho (Admin bật/tắt)`,
    `ql_1\t${STAFF_PASSWORDS.ql_1}\temployee\tmanager\tNhân viên Quản lý 1\tToàn hệ thống\tTổng kho\tXem/Sửa/Xóa như Admin (Admin bật/tắt)`,
    `ql_2\t${STAFF_PASSWORDS.ql_2}\temployee\tmanager\tNhân viên Quản lý 2\tToàn hệ thống\tTổng kho\tXem/Sửa/Xóa như Admin (Admin bật/tắt)`,
  ]
  fs.writeFileSync(path.join(backupDir, 'tai_khoan_he_thong_5_acc.tsv'), tsvLines.join('\n') + '\n', 'utf8')

  const [whCount, staffCount, shipSlipCount, transferCount] = await Promise.all([
    prisma.warehouse.count({ where: { isActive: true } }),
    prisma.user.count({ where: { role: { in: ['admin', 'employee'] } } }),
    prisma.adminWarehouseSlip.count({ where: { note: { contains: '[SHIP-CO-SO]' } } }),
    prisma.transferRequest.count({ where: { reason: { contains: '[SHIP-CO-SO]' } } }),
  ])

  console.log({
    warehousesActive: whCount,
    vin1Warehouse: { id: vin1Wh.id, name: vin1Wh.name, isHub: vin1Wh.isHub, branchId: vin1Wh.branchId },
    vin3Warehouse: { id: vin3Wh.id, name: vin3Wh.name, isHub: vin3Wh.isHub, branchId: vin3Wh.branchId },
    oldStaffDeleted: oldStaff.map((u) => u.username),
    adminAndEmployeeTotal: staffCount,
    symbolicShipSlips: shipSlipCount,
    symbolicTransfers: transferCount,
  })
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
