// src/products/products.service.ts
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { randomUUID } from 'crypto'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { QueryProductDto, CreateProductDto, UpdateProductDto } from './dto/product.dto'

function detectImageContentType(image: Buffer): string {
  if (image.length >= 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    image.length >= 8 &&
    image[0] === 0x89 &&
    image[1] === 0x50 &&
    image[2] === 0x4e &&
    image[3] === 0x47
  ) {
    return 'image/png'
  }
  if (
    image.length >= 12 &&
    image.toString('ascii', 0, 4) === 'RIFF' &&
    image.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  if (image.length >= 6 && (image.toString('ascii', 0, 6) === 'GIF87a' || image.toString('ascii', 0, 6) === 'GIF89a')) {
    return 'image/gif'
  }
  throw new BadRequestException('Chỉ hỗ trợ ảnh định dạng JPG, PNG, WebP hoặc GIF')
}

const productCardSelect = {
  id: true,
  sku: true,
  name: true,
  brand: true,
  category: true,
  price: true,
  originalPrice: true,
  rating: true,
  reviewsCount: true,
  image: true,
  inStock: true,
  badges: { select: { badge: true } },
  images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
} satisfies Prisma.ProductSelect

type ProductCardRow = Prisma.ProductGetPayload<{ select: typeof productCardSelect }>

@Injectable()
export class ProductsService {
  constructor(private prisma: PrismaService) {}

  private isServiceOnlyCategory(category?: string | null) {
    const normalized = String(category || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')

    return normalized.includes('nuoc') || normalized.includes('drink') || normalized.includes('beverage')
  }

  private storeWhere(where: any = {}) {
    const currentNot = Array.isArray(where.NOT) ? where.NOT : where.NOT ? [where.NOT] : []
    return {
      ...where,
      NOT: [
        ...currentNot,
        { category: { contains: 'nuoc', mode: 'insensitive' } },
        { category: { contains: 'nước', mode: 'insensitive' } },
        { category: { contains: 'drink', mode: 'insensitive' } },
        { category: { contains: 'beverage', mode: 'insensitive' } },
      ],
    }
  }

  async findAll(query: QueryProductDto) {
    const {
      category, brand, search, gender,
      limit = 20, page = 1,
      sortBy = 'newest',
      minPrice, maxPrice, view,
    } = query

    const where: any = this.storeWhere({ inStock: true })

    if (category) where.category = category
    if (brand)    where.brand    = { contains: brand, mode: 'insensitive' }
    if (gender)   where.gender   = gender
    if (search)   where.name     = { contains: search, mode: 'insensitive' }
    if (minPrice || maxPrice) {
      where.price = {}
      if (minPrice) where.price.gte = minPrice
      if (maxPrice) where.price.lte = maxPrice
    }

    const orderBy: any =
      sortBy === 'price-asc'  ? { price: 'asc' }  :
      sortBy === 'price-desc' ? { price: 'desc' } :
      sortBy === 'rating'     ? { rating: 'desc' } :
      { createdAt: 'desc' }

    const listArgs = { where, orderBy, skip: (page - 1) * limit, take: limit }
    const products = view === 'card'
      ? this.prisma.product.findMany({ ...listArgs, select: productCardSelect }).then(rows => rows.map(this.transformCard))
      : this.prisma.product.findMany({
          ...listArgs,
          include: {
            badges: { select: { badge: true } },
            images: { select: { url: true }, orderBy: { sortOrder: 'asc' } },
          },
        }).then(rows => rows.map(row => this.transform(row)))
    const [data, total] = await Promise.all([products, this.prisma.product.count({ where })])

    // Trả về { success: true, data: [...], pagination: {...} }
    // Interceptor sẽ pass-through vì có `success` field
    return {
      success: true,
      data,
      pagination: {
        page,
        total,
        totalPages: Math.ceil(total / limit),
        limit,
      },
    }
  }

  async findOne(id: number, options?: { includeServiceOnly?: boolean }) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        badges:    { select: { badge: true } },
        images: { select: { url: true }, orderBy: { sortOrder: 'asc' } },
      },
    })
    if (!product) throw new NotFoundException('Không tìm thấy sản phẩm')
    if (!options?.includeServiceOnly && this.isServiceOnlyCategory(product.category)) {
      throw new NotFoundException('Khong tim thay san pham')
    }
    return this.transform(product)
  }

  async getCategories() {
    const cats = await this.prisma.product.findMany({
      where:    this.storeWhere({ inStock: true }),
      select:   { category: true },
      distinct: ['category'],
    })
    return cats.map(c => c.category).filter(Boolean)
  }

  async getBrands() {
    const brands = await this.prisma.product.findMany({
      where:    this.storeWhere({ inStock: true }),
      select:   { brand: true },
      distinct: ['brand'],
    })
    return brands.map(b => b.brand).filter(Boolean)
  }

  // ─── Admin CRUD ────────────────────────────────────────────────
  async create(dto: CreateProductDto) {
    // Tạo SKU nếu không cung cấp
    const sku = dto.sku || `SP${Date.now()}`
    const product = await this.prisma.product.create({
      data: {
        sku,
        name:          dto.name,
        brand:         dto.brand,
        category:      dto.category,
        price:         dto.price,
        originalPrice: dto.original_price ?? null,
        image:         dto.image ?? null,
        description:   dto.description ?? null,
        specs:         dto.specs ?? {},
        features:      dto.features ?? [],
        inStock:       dto.in_stock ?? true,
        gender:        (dto.gender as any) ?? null,
        badges:        dto.badges?.length
          ? { create: dto.badges.map(b => ({ badge: b })) }
          : undefined,
      },
      include: {
        badges: { select: { badge: true } },
        images: { select: { url: true }, orderBy: { sortOrder: 'asc' } },
      },
    })

    // Tự động khởi tạo bản ghi Inventory ở tất cả các kho hiện có với số lượng bằng 0
    const warehouses = await this.prisma.warehouse.findMany({
      select: { id: true }
    })
    if (warehouses.length > 0) {
      await this.prisma.inventory.createMany({
        data: warehouses.map(w => ({
          sku: product.sku,
          productId: product.id,
          warehouseId: w.id,
          name: product.name,
          category: product.category,
          onHand: 0,
          reserved: 0,
          available: 0,
          reorderPoint: 5,
          unitCost: product.price, // Dùng giá bán tạm thời làm giá vốn ban đầu
          image: product.image ?? '',
        })),
        skipDuplicates: true,
      })
    }

    return this.transform(product)
  }

  async update(id: number, dto: UpdateProductDto) {
    await this.findOne(id, { includeServiceOnly: true })
    const product = await this.prisma.product.update({
      where: { id },
      data: {
        ...(dto.name          !== undefined && { name:          dto.name }),
        ...(dto.brand         !== undefined && { brand:         dto.brand }),
        ...(dto.category      !== undefined && { category:      dto.category }),
        ...(dto.price         !== undefined && { price:         dto.price }),
        ...(dto.original_price !== undefined && { originalPrice: dto.original_price }),
        ...(dto.image         !== undefined && { image:         dto.image }),
        ...(dto.description   !== undefined && { description:   dto.description }),
        ...(dto.specs         !== undefined && { specs:         dto.specs }),
        ...(dto.features      !== undefined && { features:      dto.features }),
        ...(dto.in_stock      !== undefined && { inStock:       dto.in_stock }),
        ...(dto.gender        !== undefined && { gender:        dto.gender as any }),
      },
      include: {
        badges: { select: { badge: true } },
        images: { select: { url: true }, orderBy: { sortOrder: 'asc' } },
      },
    })

    // Đồng bộ thông tin được phi chuẩn hóa sang bảng Inventory
    await this.prisma.inventory.updateMany({
      where: { sku: product.sku },
      data: {
        name: product.name,
        category: product.category,
        image: product.image ?? '',
      }
    })

    return this.transform(product)
  }

  async remove(id: number) {
    await this.findOne(id, { includeServiceOnly: true })
    await this.prisma.product.delete({ where: { id } })
    return { message: 'Đã xóa sản phẩm' }
  }

  async saveUploadedImage(buffer?: Buffer, scope = 'product') {
    if (!buffer || buffer.length === 0) {
      throw new BadRequestException('Không có file ảnh')
    }
    const contentType = detectImageContentType(buffer)
    const saved = await this.prisma.uploadedImage.create({
      data: {
        id: randomUUID(),
        scope,
        contentType,
        image: Uint8Array.from(buffer),
      },
      select: { id: true },
    })
    return { url: `/api/products/images/${saved.id}` }
  }

  async getUploadedImage(id: string) {
    const found = await this.prisma.uploadedImage.findUnique({
      where: { id },
      select: { contentType: true, image: true },
    })
    if (!found) {
      throw new NotFoundException('Không tìm thấy ảnh sản phẩm')
    }
    return found
  }

  private transformCard(raw: ProductCardRow & { _count?: { reviews?: number } }) {
    return {
      id:             raw.id,
      sku:            raw.sku,
      name:           raw.name,
      brand:          raw.brand,
      category:       raw.category,
      price:          parseFloat(String(raw.price)),
      original_price: raw.originalPrice ? parseFloat(String(raw.originalPrice)) : null,
      rating:         parseFloat(String(raw.rating || 0)),
      reviews_count:  raw.reviewsCount || raw._count?.reviews || 0,
      image:          raw.images?.[0]?.url || raw.image || null,
      in_stock:       raw.inStock,
      badges:         raw.badges?.map(b => b.badge) || [],
    }
  }

  // snake_case output — FE's transformProduct() đọc các field này
  private transform(raw: any) {
    return {
      ...this.transformCard(raw),
      images:         raw.images?.map((i: any) => i.url) || [],
      description:    raw.description || '',
      specs:          raw.specs || {},
      features:       raw.features || [],
      gender:         raw.gender,
      supplier_name:  null,  // bổ sung sau nếu cần
    }
  }
}
