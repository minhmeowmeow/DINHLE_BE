import { Test, TestingModule } from '@nestjs/testing'
import { ProductsService } from './products.service'
import { PrismaService } from '../prisma/prisma.service'

describe('ProductsService', () => {
  let service: ProductsService
  const product = { findMany: jest.fn(), findUnique: jest.fn(), count: jest.fn() }

  beforeEach(async () => {
    jest.resetAllMocks()
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductsService,
        { provide: PrismaService, useValue: { product } },
      ],
    }).compile()

    service = module.get<ProductsService>(ProductsService)
  })

  it('should be defined', () => {
    expect(service).toBeDefined()
  })

  it('returns the same card and pagination data without loading descriptions or galleries', async () => {
    const row = {
      id: 1, sku: 'V01', name: 'Vợt', brand: 'Yonex', category: 'Vợt', price: 950000,
      originalPrice: null, rating: 4, reviewsCount: 2, image: '/legacy.png', inStock: true,
      badges: [{ badge: 'Mới' }], images: [{ url: '/cover.png' }],
    }
    product.findMany.mockResolvedValueOnce([row]).mockResolvedValueOnce([
      { ...row, images: [...row.images, { url: '/second.png' }], description: 'Mô tả', features: ['Nhẹ'] },
    ])
    product.count.mockResolvedValue(6)

    const cardList = await service.findAll({ view: 'card', page: 2, limit: 5 })
    const fullList = await service.findAll({ page: 2, limit: 5 })

    expect(product.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      skip: 5, take: 5,
      select: expect.objectContaining({ images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 } }),
    }))
    expect(product.findMany.mock.calls[0][0].select).not.toHaveProperty('description')
    expect(cardList.pagination).toEqual(fullList.pagination)
    expect(fullList.data[0]).toMatchObject({ ...cardList.data[0], images: ['/cover.png', '/second.png'] })
    expect(cardList.data[0]).toMatchObject({ image: '/cover.png', badges: ['Mới'] })
    expect(cardList.data[0]).not.toHaveProperty('images')
  })
})
