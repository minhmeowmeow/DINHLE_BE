// src/products/products.controller.ts
import {
  Controller, Get, Post, Put, Delete,
  Param, Query, Body, Header, ParseIntPipe, ParseUUIDPipe,
  StreamableFile, UploadedFile, UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { ProductsService } from './products.service'
import { QueryProductDto, CreateProductDto, UpdateProductDto } from './dto/product.dto'
import { Public, Roles } from '../auth/decorators/index'

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  // GET /api/products?category=vợt&brand=Yonex&sortBy=rating&limit=20
  @Public()
  @Get()
  findAll(@Query() query: QueryProductDto) {
    return this.productsService.findAll(query)
  }

  // GET /api/products/categories
  @Public()
  @Get('categories')
  getCategories() {
    return this.productsService.getCategories()
  }

  // GET /api/products/brands
  @Public()
  @Get('brands')
  getBrands() {
    return this.productsService.getBrands()
  }

  // POST /api/products/upload-image — Lưu vĩnh viễn vào PostgreSQL (không mất khi dyno restart)
  @Roles('admin', 'employee')
  @Post('upload-image')
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { files: 1, fileSize: 5 * 1024 * 1024 }, // 5MB
    }),
  )
  uploadImage(@UploadedFile() file?: Express.Multer.File) {
    return this.productsService.saveUploadedImage(file?.buffer, 'product')
  }

  // GET /api/products/images/:id — Phục vụ ảnh sản phẩm công khai từ DB
  @Public()
  @Get('images/:id')
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  @Header('X-Content-Type-Options', 'nosniff')
  async getProductImage(@Param('id', ParseUUIDPipe) id: string) {
    const { contentType, image } = await this.productsService.getUploadedImage(id)
    return new StreamableFile(Buffer.from(image), { type: contentType })
  }

  // GET /api/products/:id
  @Public()
  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.productsService.findOne(id)
  }

  // POST /api/products — Admin creates product
  @Roles('admin')
  @Post()
  create(@Body() dto: CreateProductDto) {
    return this.productsService.create(dto)
  }

  // PUT /api/products/:id — Admin updates product
  @Roles('admin')
  @Put(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateProductDto) {
    return this.productsService.update(id, dto)
  }

  // DELETE /api/products/:id — Admin deletes product
  @Roles('admin')
  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.productsService.remove(id)
  }
}
