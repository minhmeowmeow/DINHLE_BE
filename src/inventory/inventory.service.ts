import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { CreateAdminSlipDto, ImportStockDto, ExportStockDto } from './dto/inventory.dto'

@Injectable()
export class InventoryService {
  constructor(private prisma: PrismaService) {}

  // ─── GET /inventory/warehouses ─────────────────────────────
  async getWarehouses() {
    return this.prisma.warehouse.findMany({
      where: { isActive: true },
      select: { id: true, name: true, branchId: true, isHub: true },
      orderBy: [{ isHub: 'desc' }, { id: 'asc' }],
    })
  }

  // ─── GET /inventory/warehouse/:id ──────────────────────────
  async getByWarehouse(warehouseId: number) {
    const warehouse = await this.prisma.warehouse.findUnique({ where: { id: warehouseId } })
    if (!warehouse) throw new NotFoundException(`Kho ID ${warehouseId} không tồn tại`)

    const items = await this.prisma.inventory.findMany({
      where: { warehouseId },
      include: { product: { select: { price: true } } },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    })
    return items.map((i: any) => ({
      ...i,
      unitCost: Number(i.unitCost),
      price: i.product?.price != null ? Number(i.product.price) : null,
    }))
  }

  // ─── GET /inventory ────────────────────────────────────────
  // Nhân viên cơ sở (Vin 1 / Vin 3) chỉ xem số lượng tồn kho của đúng kho mình;
  // Admin và Nhân viên quản lý xem được cả 2 kho.
  async getAll(user: any, filters?: {
    warehouseId?: number; category?: string; search?: string; lowStock?: boolean
  }) {
    const where: any = {}

    if (user.role === 'employee' && user.warehouseId) {
      where.warehouseId = user.warehouseId
    } else if (filters?.warehouseId) {
      where.warehouseId = filters.warehouseId
    }

    if (filters?.category) where.category = filters.category
    if (filters?.search) {
      where.OR = [
        { name: { contains: filters.search, mode: 'insensitive' } },
        { sku:  { contains: filters.search, mode: 'insensitive' } },
      ]
    }

    const items = await this.prisma.inventory.findMany({
      where,
      include: {
        warehouse: { select: { id: true, name: true } },
        product: { select: { price: true } },
      },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    })

    const mapped = items.map((i: any) => ({
      ...i,
      unitCost:      Number(i.unitCost),
      price:         i.product?.price != null ? Number(i.product.price) : null,
      warehouseName: i.warehouse.name,
    }))

    if (filters?.lowStock) {
      return mapped.filter((i: any) => (i.available ?? i.onHand ?? 0) <= (i.reorderPoint ?? 0))
    }

    return mapped
  }

  // ─── GET /inventory/low-stock ──────────────────────────────
  async getLowStock(user: any) {
    const isBranchStaff = user.role === 'employee' && Boolean(user.warehouseId)
    const rows = isBranchStaff
      ? await this.prisma.$queryRaw<any[]>`
          SELECT i.*, w.name AS warehouse_name
          FROM inventory i
          JOIN warehouses w ON w.id = i.warehouse_id
          WHERE i.available <= i.reorder_point
            AND w.is_active = true
            AND i.warehouse_id = ${user.warehouseId}
          ORDER BY i.available ASC`
      : await this.prisma.$queryRaw<any[]>`
          SELECT i.*, w.name AS warehouse_name
          FROM inventory i
          JOIN warehouses w ON w.id = i.warehouse_id
          WHERE i.available <= i.reorder_point
            AND w.is_active = true
          ORDER BY i.available ASC`

    return rows.map(r => ({ ...r, unit_cost: Number(r.unit_cost) }))
  }

  // ─── GET /inventory/transactions ──────────────────────────
  async getTransactions(user: any) {
    const isBranchStaff = user.role === 'employee' && Boolean(user.warehouseId)
    const txns = await this.prisma.inventoryTransaction.findMany({
      where: isBranchStaff
        ? { warehouseId: user.warehouseId, warehouse: { isActive: true } }
        : { warehouse: { isActive: true } },
      include: { warehouse: { select: { name: true } } },
      orderBy: { date: 'desc' },
      take: 200,
    })
    return txns.map(t => ({
      ...t,
      cost:          Number(t.cost),
      warehouseName: t.warehouse.name,
    }))
  }

  async getAdminSlips(user: any, filters?: {
    status?: string; type?: string; warehouseId?: number
  }) {
    await this.backfillMissingShippingPoImportSlips(user, filters?.warehouseId)

    const where: any = {}

    if (filters?.status && filters.status !== 'all') where.status = filters.status
    if (filters?.type && filters.type !== 'all') where.type = filters.type
    if (user.role === 'employee' && user.warehouseId) {
      where.warehouseId = user.warehouseId
    } else if (filters?.warehouseId) {
      where.warehouseId = filters.warehouseId
    }

    const slips = await this.prisma.adminWarehouseSlip.findMany({
      where,
      include: {
        warehouse: { select: { id: true, name: true } },
        supplier: { select: { id: true, name: true } },
        creator: { select: { fullName: true } },
        assignee: { select: { fullName: true } },
        processor: { select: { fullName: true } },
        purchaseOrder: { select: { id: true, status: true, createdAt: true } },
        items: true,
      },
      orderBy: { createdAt: 'desc' },
    })

    return slips.map(this.mapAdminSlip)
  }

  private async backfillMissingShippingPoImportSlips(user: any, requestedWarehouseId?: number) {
    const warehouseId = user.role === 'employee' && user.warehouseId
      ? user.warehouseId
      : requestedWarehouseId

    const where: any = { status: 'shipping' }
    if (warehouseId) where.warehouseId = warehouseId

    const shippingPOs = await this.prisma.purchaseOrder.findMany({
      where,
      include: {
        items: true,
        slips: { where: { type: 'import' }, select: { id: true } },
      },
      orderBy: { createdAt: 'asc' },
    })

    for (const po of shippingPOs) {
      if (po.slips.length > 0) continue

      const assignedTo = await this.resolveSlipAssignee(po.warehouseId, undefined, po.createdBy)
      await this.prisma.adminWarehouseSlip.create({
        data: {
          type: 'import',
          poId: po.id,
          supplierId: po.supplierId,
          warehouseId: po.warehouseId,
          note: `Nhap kho theo PO ${po.id} (tu dong tao bo sung)`,
          status: 'pending',
          createdBy: po.createdBy,
          assignedTo,
          items: {
            create: po.items.map(item => ({
              sku: item.sku,
              name: item.name,
              qty: item.qty,
              unitCost: item.unitCost,
            })),
          },
        },
      })
    }
  }

  async createAdminSlip(dto: CreateAdminSlipDto, user: any) {
    const warehouse = await this.prisma.warehouse.findUnique({ where: { id: dto.warehouseId } })
    if (!warehouse) throw new NotFoundException(`Kho ID ${dto.warehouseId} khong ton tai`)

    if (dto.supplierId) {
      const supplier = await this.prisma.supplier.findUnique({ where: { id: dto.supplierId } })
      if (!supplier) throw new NotFoundException(`Nha cung cap ID ${dto.supplierId} khong ton tai`)
    }

    const assignedTo = await this.resolveSlipAssignee(dto.warehouseId, dto.assignedTo, user.id)
    const poId = dto.poId && /^[0-9a-fA-F-]{36}$/.test(dto.poId) ? dto.poId : undefined

    const slip = await this.prisma.adminWarehouseSlip.create({
      data: {
        type: dto.type,
        poId,
        supplierId: dto.supplierId ?? null,
        warehouseId: dto.warehouseId,
        note: dto.note ?? null,
        status: 'pending',
        createdBy: user.id,
        assignedTo,
        items: {
          create: dto.items.map(item => ({
            sku: item.sku,
            name: item.name || item.sku,
            qty: item.qty,
            unitCost: item.unitCost,
          })),
        },
      },
      include: {
        warehouse: { select: { id: true, name: true } },
        supplier: { select: { id: true, name: true } },
        creator: { select: { fullName: true } },
        assignee: { select: { fullName: true } },
        processor: { select: { fullName: true } },
        purchaseOrder: { select: { id: true, status: true, createdAt: true } },
        items: true,
      },
    })

    return this.mapAdminSlip(slip)
  }

  async processAdminSlip(id: string, user: any) {
    const slip = await this.prisma.adminWarehouseSlip.findUnique({
      where: { id },
      select: { id: true, status: true, warehouseId: true },
    })
    if (!slip) throw new NotFoundException('Khong tim thay phieu kho')
    if (user.role === 'employee' && user.warehouseId && slip.warehouseId !== user.warehouseId) {
      throw new NotFoundException('Khong tim thay phieu kho')
    }
    if (slip.status === 'processed') return { success: true, message: 'Phieu da duoc xu ly' }

    await this.prisma.adminWarehouseSlip.update({
      where: { id },
      data: { status: 'processed', processedAt: new Date(), processedBy: user.id },
    })

    return { success: true, message: 'Da cap nhat trang thai phieu kho' }
  }

  // ─── POST /inventory/import ────────────────────────────────
  // FE gửi: { sku, warehouseId, qty, cost?, note? }
  async importStock(dto: ImportStockDto, user: any) {
    const item = await this.prisma.inventory.findUnique({
      where: { sku_warehouseId: { sku: dto.sku, warehouseId: dto.warehouseId } },
    })
    const cost = dto.cost ?? item?.unitCost ?? 0

    await this.prisma.$transaction(async (tx) => {
      if (item) {
        await tx.inventory.update({
          where: { sku_warehouseId: { sku: dto.sku, warehouseId: dto.warehouseId } },
          data: {
            onHand:    { increment: dto.qty },
            available: { increment: dto.qty },
            ...(dto.cost !== undefined && { unitCost: dto.cost }),
          },
        })
      } else {
        const product = await tx.product.findUnique({
          where: { sku: dto.sku },
          select: { id: true, name: true, category: true, image: true },
        })
        if (!product) {
          throw new BadRequestException(`SKU "${dto.sku}" không tồn tại trong danh mục sản phẩm`)
        }
        await tx.inventory.create({
          data: {
            sku: dto.sku,
            productId: product.id,
            warehouseId: dto.warehouseId,
            name: product.name,
            category: product.category,
            onHand: dto.qty,
            reserved: 0,
            available: dto.qty,
            reorderPoint: 10,
            unitCost: cost,
            image: product.image ?? null,
          },
        })
      }

      await tx.inventoryTransaction.create({
        data: {
          type:        'import',
          date:        new Date(),
          sku:         dto.sku,
          warehouseId: dto.warehouseId,
          qty:         dto.qty,
          cost,
          note:        dto.note ?? null,
          operatorId:  user.id ?? null,
        },
      })
      await this.prisma.syncProductInStock(tx, dto.sku)
    })

    return { success: true, message: 'Nhập kho thành công' }
  }

  // ─── POST /inventory/export ────────────────────────────────
  // Hỗ trợ cả xuất 1 dòng ({ sku, qty }) lẫn xuất nhiều dòng ({ items, destinationBranchId })
  // Luôn trừ vào tồn kho của kho xuất; nếu xuất đến cơ sở có kho (VD: Vin 3) sẽ tự tạo Phiếu nhập kho cho kho đó.
  async exportStock(dto: ExportStockDto, user: any) {
    const rawItems =
      dto.items && dto.items.length > 0
        ? dto.items
        : dto.sku && dto.qty
          ? [{ sku: dto.sku, qty: dto.qty, note: dto.note }]
          : []

    if (rawItems.length === 0) {
      throw new BadRequestException('Vui lòng chọn ít nhất 1 sản phẩm để xuất kho')
    }

    const sourceWarehouse = await this.prisma.warehouse.findUnique({
      where: { id: dto.warehouseId },
      select: { id: true, name: true, branchId: true },
    })
    if (!sourceWarehouse) {
      throw new NotFoundException(`Kho ID ${dto.warehouseId} không tồn tại`)
    }

    const destBranch = dto.destinationBranchId
      ? await this.prisma.branch.findUnique({
          where: { id: dto.destinationBranchId },
          select: { id: true, code: true, name: true },
        })
      : null
    if (dto.destinationBranchId && !destBranch) {
      throw new BadRequestException('Cơ sở nhận không tồn tại')
    }

    // Nếu cơ sở nhận có kho hàng riêng (VD: V3 -> Kho con Vin 3) và khác kho xuất -> tự động tạo phiếu nhập kho
    const destWarehouse =
      destBranch
        ? await this.prisma.warehouse.findFirst({
            where: { branchId: destBranch.id, isActive: true, id: { not: sourceWarehouse.id } },
            select: { id: true, name: true, branchId: true },
          })
        : null

    // Gộp các dòng trùng SKU
    const mergedMap = new Map<string, { sku: string; qty: number; note?: string }>()
    for (const row of rawItems) {
      const existing = mergedMap.get(row.sku)
      if (existing) {
        existing.qty += row.qty
      } else {
        mergedMap.set(row.sku, { sku: row.sku, qty: row.qty, note: row.note })
      }
    }
    const exportItems = Array.from(mergedMap.values())

    // Kiểm tra đủ tồn kho cho toàn bộ sản phẩm trước khi trừ
    const inventoryRecords: Array<{
      sku: string
      name: string
      qty: number
      unitCost: any
      note?: string
    }> = []

    for (const row of exportItems) {
      const inv = await this.prisma.inventory.findUnique({
        where: { sku_warehouseId: { sku: row.sku, warehouseId: dto.warehouseId } },
      })
      if (!inv) {
        throw new BadRequestException(`SKU "${row.sku}" không tồn tại trong ${sourceWarehouse.name}`)
      }
      if (inv.available < row.qty) {
        throw new BadRequestException(
          `Không đủ hàng "${inv.name}" (${row.sku}): còn ${inv.available}, cần ${row.qty}`,
        )
      }
      inventoryRecords.push({
        sku: row.sku,
        name: inv.name,
        qty: row.qty,
        unitCost: inv.unitCost,
        note: row.note,
      })
    }

    const destAssigneeId = destWarehouse
      ? await this.resolveSlipAssignee(destWarehouse.id, undefined, user.id)
      : null

    const branchPrefix = destBranch
      ? `Xuất đi cơ sở ${destBranch.code || ''} (${destBranch.name})`.replace(/\s+/g, ' ').trim()
      : ''

    const createdImportSlip = await this.prisma.$transaction(async (tx) => {
      for (const rec of inventoryRecords) {
        await tx.inventory.update({
          where: { sku_warehouseId: { sku: rec.sku, warehouseId: dto.warehouseId } },
          data: {
            onHand:    { decrement: rec.qty },
            available: { decrement: rec.qty },
          },
        })
        const txnNote = [branchPrefix, rec.note || dto.note].filter(Boolean).join(' — ') || null
        await tx.inventoryTransaction.create({
          data: {
            type:        'export',
            date:        new Date(),
            sku:         rec.sku,
            warehouseId: dto.warehouseId,
            qty:         rec.qty,
            cost:        rec.unitCost,
            note:        txnNote,
            operatorId:  user.id ?? null,
          },
        })
        await this.prisma.syncProductInStock(tx, rec.sku)
      }

      // Tự động tạo Phiếu nhập kho cho kho đích (VD: Kho con Vin 3)
      if (destWarehouse && destAssigneeId) {
        const slipNote = [
          `Phiếu nhập kho tự động từ phiếu xuất ${sourceWarehouse.name} → ${destWarehouse.name}`,
          dto.note ? `(${dto.note})` : '',
        ]
          .filter(Boolean)
          .join(' ')

        return tx.adminWarehouseSlip.create({
          data: {
            type: 'import',
            warehouseId: destWarehouse.id,
            note: slipNote,
            status: 'pending',
            createdBy: user.id,
            assignedTo: destAssigneeId,
            items: {
              create: inventoryRecords.map((rec) => ({
                sku: rec.sku,
                name: rec.name,
                qty: rec.qty,
                unitCost: rec.unitCost,
              })),
            },
          },
          include: {
            warehouse: { select: { id: true, name: true } },
            creator: { select: { fullName: true } },
            assignee: { select: { fullName: true } },
            items: true,
          },
        })
      }

      return null
    })

    return {
      success: true,
      message: createdImportSlip
        ? `Xuất kho từ ${sourceWarehouse.name} thành công và đã tự động tạo Phiếu nhập kho cho ${destWarehouse!.name}`
        : destBranch
          ? `Xuất kho từ ${sourceWarehouse.name} đi cơ sở ${destBranch.code || destBranch.name} thành công`
          : 'Xuất kho thành công',
      autoImportSlip: createdImportSlip ? this.mapAdminSlip(createdImportSlip) : null,
    }
  }
  private async resolveSlipAssignee(warehouseId: number, requestedUserId?: string, fallbackUserId?: string) {
    if (requestedUserId) {
      const user = await this.prisma.user.findUnique({
        where: { id: requestedUserId },
        select: { id: true },
      })
      if (user) return user.id
    }

    const warehouseUser = await this.prisma.user.findFirst({
      where: { role: 'employee', warehouseId },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    })

    return warehouseUser?.id || fallbackUserId!
  }

  private mapAdminSlip(slip: any) {
    return {
      id: slip.id,
      type: slip.type,
      source: 'admin',
      poId: slip.poId ?? undefined,
      poRawId: slip.poId ?? undefined,
      poCreatedAt: slip.purchaseOrder?.createdAt ?? undefined,
      supplierId: slip.supplierId ?? undefined,
      supplier: slip.supplier?.name,
      date: slip.createdAt ? new Date(slip.createdAt).toISOString().split('T')[0] : '',
      warehouseId: slip.warehouseId,
      warehouse: slip.warehouse?.name || '',
      items: (slip.items || []).map((item: any) => ({
        sku: item.sku,
        name: item.name,
        qty: item.qty,
        unitCost: Number(item.unitCost ?? 0),
      })),
      note: slip.note || '',
      status: slip.status,
      createdBy: slip.creator?.fullName || slip.createdBy,
      assignedTo: slip.assignee?.fullName || slip.assignedTo,
      processedAt: slip.processedAt,
      processedBy: slip.processor?.fullName || slip.processedBy,
      purchaseOrderStatus: slip.purchaseOrder?.status,
    }
  }
}
