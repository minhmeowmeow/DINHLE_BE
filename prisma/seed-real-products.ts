import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

interface RealProductSpec {
  sku: string
  name: string
  brand: string
  category: string
  price: number
  unitCost: number
  description: string
  vin1Qty: number
  vin3Qty: number
  reorderPoint: number
}

const REAL_PRODUCTS: RealProductSpec[] = [
  // ── NƯỚC UỐNG (6 sản phẩm — đúng giá người dùng cung cấp) ──
  {
    sku: 'NUOC-REV-VANG',
    name: 'Revive vàng',
    brand: 'Revive',
    category: 'Nước uống',
    price: 12000,
    unitCost: 8000,
    description: 'Nước uống bù khoáng Revive chanh muối (vàng) ướp lạnh tại sân.',
    vin1Qty: 72,
    vin3Qty: 36,
    reorderPoint: 15,
  },
  {
    sku: 'NUOC-REV-TRANG',
    name: 'Revive trắng',
    brand: 'Revive',
    category: 'Nước uống',
    price: 12000,
    unitCost: 8000,
    description: 'Nước uống bù khoáng Revive nguyên bản (trắng) ướp lạnh tại sân.',
    vin1Qty: 72,
    vin3Qty: 36,
    reorderPoint: 15,
  },
  {
    sku: 'NUOC-LOC',
    name: 'Nước lọc',
    brand: 'Aquafina / Lavie',
    category: 'Nước uống',
    price: 8000,
    unitCost: 4500,
    description: 'Nước suối tinh khiết đóng chai 500ml.',
    vin1Qty: 120,
    vin3Qty: 60,
    reorderPoint: 24,
  },
  {
    sku: 'NUOC-BO-HUC',
    name: 'Bò húc',
    brand: 'Red Bull',
    category: 'Nước uống',
    price: 15000,
    unitCost: 10500,
    description: 'Nước tăng lực Red Bull (Bò húc) lon 250ml ướp lạnh.',
    vin1Qty: 60,
    vin3Qty: 24,
    reorderPoint: 12,
  },
  {
    sku: 'NUOC-WBOOST',
    name: 'Water Boost',
    brand: 'Water Boost',
    category: 'Nước uống',
    price: 15000,
    unitCost: 10000,
    description: 'Nước uống điện giải thể thao Water Boost.',
    vin1Qty: 48,
    vin3Qty: 24,
    reorderPoint: 12,
  },
  {
    sku: 'NUOC-CHANH',
    name: 'Chanh muối',
    brand: 'Chanh muối',
    category: 'Nước uống',
    price: 10000,
    unitCost: 6500,
    description: 'Nước chanh muối bù điện giải mát lạnh.',
    vin1Qty: 60,
    vin3Qty: 30,
    reorderPoint: 15,
  },

  // ── CẦU LÔNG (2 sản phẩm từ bảng kê) ──
  {
    sku: 'CAU-THANHCONG',
    name: 'Cầu Thành Công',
    brand: 'Thành Công',
    category: 'Cầu lông',
    price: 250000,
    unitCost: 220000,
    description: 'Ống cầu lông Thành Công (12 quả/ống) — bán chạy tại sân.',
    vin1Qty: 30,
    vin3Qty: 15,
    reorderPoint: 10,
  },
  {
    sku: 'CAU-HAIYEN',
    name: 'Cầu Hải Yến',
    brand: 'Hải Yến',
    category: 'Cầu lông',
    price: 240000,
    unitCost: 210000,
    description: 'Ống cầu lông Hải Yến (12 quả/ống, có bán lẻ theo quả).',
    vin1Qty: 40,
    vin3Qty: 18,
    reorderPoint: 10,
  },

  // ── PHỤ KIỆN (9 sản phẩm từ bảng kê) ──
  {
    sku: 'PK-CC-HBT',
    name: 'Cuốn cán HBT',
    brand: 'HBT',
    category: 'Phụ kiện',
    price: 20000,
    unitCost: 12000,
    description: 'Cuốn cán vợt cầu lông HBT bám tay, thấm hút mồ hôi.',
    vin1Qty: 40,
    vin3Qty: 20,
    reorderPoint: 10,
  },
  {
    sku: 'PK-CC-YNX',
    name: 'Cuốn cán Yonex',
    brand: 'Yonex',
    category: 'Phụ kiện',
    price: 35000,
    unitCost: 22000,
    description: 'Cuốn cán vợt cầu lông Yonex chính hãng.',
    vin1Qty: 21,
    vin3Qty: 15,
    reorderPoint: 8,
  },
  {
    sku: 'PK-TAT',
    name: 'Tất',
    brand: 'Đình Lê Sport',
    category: 'Phụ kiện',
    price: 35000,
    unitCost: 20000,
    description: 'Tất thể thao cầu lông dày êm, chống trượt.',
    vin1Qty: 30,
    vin3Qty: 15,
    reorderPoint: 8,
  },
  {
    sku: 'PK-3IN1-YNX',
    name: '3in1 Yonex',
    brand: 'Yonex',
    category: 'Phụ kiện',
    price: 95000,
    unitCost: 65000,
    description: 'Bộ cuốn cán 3in1 Yonex tiện lợi (vỉ 3 chiếc).',
    vin1Qty: 25,
    vin3Qty: 12,
    reorderPoint: 6,
  },
  {
    sku: 'PK-CV-APAVI',
    name: 'Cuốn vải Apavi',
    brand: 'Apavi',
    category: 'Phụ kiện',
    price: 30000,
    unitCost: 18000,
    description: 'Cuốn cán vải Apavi thấm hút mồ hôi cực tốt.',
    vin1Qty: 30,
    vin3Qty: 15,
    reorderPoint: 8,
  },
  {
    sku: 'PK-TAT-YNX-CAO',
    name: 'Tất Yonex cổ cao',
    brand: 'Yonex',
    category: 'Phụ kiện',
    price: 55000,
    unitCost: 35000,
    description: 'Tất cầu lông Yonex cổ cao chính hãng, bảo vệ cổ chân.',
    vin1Qty: 24,
    vin3Qty: 12,
    reorderPoint: 6,
  },
  {
    sku: 'PK-CUON-COT',
    name: 'Cuốn cốt',
    brand: 'Đình Lê Sport',
    category: 'Phụ kiện',
    price: 45000,
    unitCost: 28000,
    description: 'Cuốn cốt cán vợt cầu lông êm tay, chống chấn động.',
    vin1Qty: 20,
    vin3Qty: 10,
    reorderPoint: 6,
  },
  {
    sku: 'PK-TAT-YNX-NGAN',
    name: 'Tất Yonex ngắn',
    brand: 'Yonex',
    category: 'Phụ kiện',
    price: 45000,
    unitCost: 28000,
    description: 'Tất cầu lông Yonex cổ ngắn thoáng khí.',
    vin1Qty: 25,
    vin3Qty: 12,
    reorderPoint: 6,
  },
  {
    sku: 'PK-CC-VS',
    name: 'Cuốn cán VS',
    brand: 'VS',
    category: 'Phụ kiện',
    price: 25000,
    unitCost: 15000,
    description: 'Cuốn cán vợt cầu lông VS mềm mịn, chống trơn.',
    vin1Qty: 35,
    vin3Qty: 18,
    reorderPoint: 8,
  },
]

async function main() {
  console.log('=== Nạp 17 sản phẩm thực tế + tồn kho Vin 1 / Vin 3 + cập nhật phiếu ship ===')

  const [vin1Wh, vin3Wh, admin, nvVin1, nvVin3, branches] = await Promise.all([
    prisma.warehouse.findFirst({ where: { isHub: true, isActive: true } }),
    prisma.warehouse.findFirst({ where: { isHub: false, isActive: true } }),
    prisma.user.findUnique({ where: { username: 'admin' } }),
    prisma.user.findUnique({ where: { username: 'nv_vin1' } }),
    prisma.user.findUnique({ where: { username: 'nv_vin3' } }),
    prisma.branch.findMany({ where: { isActive: true }, orderBy: { id: 'asc' } }),
  ])

  if (!vin1Wh || !vin3Wh || !admin) {
    throw new Error(`Thiếu kho hoặc admin (vin1=${vin1Wh?.id}, vin3=${vin3Wh?.id}, admin=${admin?.id})`)
  }

  // 1. Upsert 17 sản phẩm thực tế
  const productBySku = new Map<string, { id: number; sku: string; name: string; unitCost: number; vin1Qty: number }>()
  for (const spec of REAL_PRODUCTS) {
    const prod = await prisma.product.upsert({
      where: { sku: spec.sku },
      update: {
        name: spec.name,
        brand: spec.brand,
        category: spec.category,
        price: spec.price,
        originalPrice: spec.price,
        description: spec.description,
        inStock: true,
      },
      create: {
        sku: spec.sku,
        name: spec.name,
        brand: spec.brand,
        category: spec.category,
        price: spec.price,
        originalPrice: spec.price,
        description: spec.description,
        inStock: true,
        rating: 5.0,
      },
    })
    productBySku.set(spec.sku, {
      id: prod.id,
      sku: prod.sku,
      name: prod.name,
      unitCost: spec.unitCost,
      vin1Qty: spec.vin1Qty,
    })

    // Upsert tồn kho cho Kho chính Vin 1 và Kho con Vin 3
    for (const [whId, qty] of [
      [vin1Wh.id, spec.vin1Qty],
      [vin3Wh.id, spec.vin3Qty],
    ] as const) {
      await prisma.inventory.upsert({
        where: { sku_warehouseId: { sku: spec.sku, warehouseId: whId } },
        update: {
          productId: prod.id,
          name: spec.name,
          category: spec.category,
          onHand: qty,
          reserved: 0,
          available: qty,
          reorderPoint: spec.reorderPoint,
          unitCost: spec.unitCost,
        },
        create: {
          sku: spec.sku,
          productId: prod.id,
          warehouseId: whId,
          name: spec.name,
          category: spec.category,
          onHand: qty,
          reserved: 0,
          available: qty,
          reorderPoint: spec.reorderPoint,
          unitCost: spec.unitCost,
        },
      })
    }
  }

  // 2. Xóa các sản phẩm & tồn kho mock cũ (không thuộc 17 sản phẩm thực tế)
  const keepSkus = REAL_PRODUCTS.map((p) => p.sku)
  const fallbackProductId = productBySku.get('CAU-HAIYEN')!.id
  const oldProducts = await prisma.product.findMany({
    where: { sku: { notIn: keepSkus } },
    select: { id: true, sku: true },
  })
  const oldProductIds = oldProducts.map((p) => p.id)

  if (oldProductIds.length > 0) {
    await prisma.orderItem.updateMany({
      where: { productId: { in: oldProductIds } },
      data: { productId: fallbackProductId },
    })
    await prisma.salesOrderItem.updateMany({
      where: { productId: { in: oldProductIds } },
      data: { productId: fallbackProductId },
    })
    await prisma.inventory.deleteMany({
      where: { sku: { notIn: keepSkus } },
    })
    await prisma.product.deleteMany({
      where: { id: { in: oldProductIds } },
    })
  } else {
    await prisma.inventory.deleteMany({
      where: { sku: { notIn: keepSkus } },
    })
  }

  // 3. Làm mới các phiếu ship tượng trưng ([SHIP-CO-SO]) dùng đúng sản phẩm thực tế
  await prisma.adminWarehouseSlip.deleteMany({
    where: { note: { contains: '[SHIP-CO-SO]' } },
  })
  await prisma.transferRequest.deleteMany({
    where: { reason: { contains: '[SHIP-CO-SO]' } },
  })

  const cauTC = productBySku.get('CAU-THANHCONG')!
  const cauHY = productBySku.get('CAU-HAIYEN')!
  const ccYnx = productBySku.get('PK-CC-YNX')!
  const revVang = productBySku.get('NUOC-REV-VANG')!
  const nuocLoc = productBySku.get('NUOC-LOC')!

  // 3a. Phiếu điều chuyển Kho chính Vin 1 → Kho con Vin 3
  await prisma.transferRequest.create({
    data: {
      date: new Date(),
      fromWarehouseId: vin1Wh.id,
      toWarehouseId: vin3Wh.id,
      reason: '[SHIP-CO-SO] Điều chuyển định kỳ từ Kho chính Vin 1 sang Kho con Vin 3 (số lượng tượng trưng)',
      status: 'completed',
      pickupMethod: 'delivery',
      createdBy: nvVin1?.id || admin.id,
      approvedBy: admin.id,
      approvedAt: new Date(),
      completedAt: new Date(),
      items: {
        create: [
          { sku: cauTC.sku, name: cauTC.name, qty: 5, availableAtRequest: cauTC.vin1Qty },
          { sku: cauHY.sku, name: cauHY.name, qty: 5, availableAtRequest: cauHY.vin1Qty },
          { sku: ccYnx.sku, name: ccYnx.name, qty: 10, availableAtRequest: ccYnx.vin1Qty },
          { sku: revVang.sku, name: revVang.name, qty: 12, availableAtRequest: revVang.vin1Qty },
        ],
      },
    },
  })

  // 3b. Phiếu xuất/ship từ Kho chính Vin 1 đi các cơ sở khác
  const shipBranches = branches.filter((b) => b.code && b.code !== 'V1')
  for (let i = 0; i < shipBranches.length; i++) {
    const br = shipBranches[i]
    const isProcessed = i < Math.ceil(shipBranches.length / 2)
    await prisma.adminWarehouseSlip.create({
      data: {
        type: 'export',
        warehouseId: vin1Wh.id,
        note: `[SHIP-CO-SO] Phiếu ship hàng từ Kho chính Vin 1 đi cơ sở ${br.code} (${br.name}) - số lượng tượng trưng`,
        status: isProcessed ? 'processed' : 'pending',
        createdBy: admin.id,
        assignedTo: br.code === 'V3' ? (nvVin3?.id || admin.id) : (nvVin1?.id || admin.id),
        processedBy: isProcessed ? (nvVin1?.id || admin.id) : null,
        processedAt: isProcessed ? new Date() : null,
        items: {
          create: [
            { sku: cauHY.sku, name: cauHY.name, qty: 3, unitCost: cauHY.unitCost },
            { sku: ccYnx.sku, name: ccYnx.name, qty: 5, unitCost: ccYnx.unitCost },
            { sku: nuocLoc.sku, name: nuocLoc.name, qty: 12, unitCost: nuocLoc.unitCost },
          ],
        },
      },
    })
  }

  const [prodCount, invCount, slipCount] = await Promise.all([
    prisma.product.count(),
    prisma.inventory.count(),
    prisma.adminWarehouseSlip.count({ where: { note: { contains: '[SHIP-CO-SO]' } } }),
  ])

  console.log({
    productsTotal: prodCount,
    inventoryRowsTotal: invCount,
    oldProductsRemoved: oldProducts.length,
    symbolicShipSlipsRefreshed: slipCount,
  })
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
