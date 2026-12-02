import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common'
import { Throttle } from '@nestjs/throttler'
import { Public, Roles } from '../auth/decorators'
import { CaptchaAction, CaptchaGuard } from '../security/captcha.guard'
import { ConsultationService } from './consultation.service'
import { ConsultationQueryDto, CreateConsultationDto, UpdateConsultationDto } from './dto/consultation.dto'

@Controller('training')
export class ConsultationController {
  constructor(private readonly consultations: ConsultationService) {}

  @Public()
  @Get('public/catalog')
  catalog() { return this.consultations.getCatalog() }

  @Public()
  @UseGuards(CaptchaGuard)
  @CaptchaAction('consultation')
  @Throttle({ default: { ttl: 60000, limit: 3 } })
  @Post('consultations')
  create(@Body() dto: CreateConsultationDto, @Req() request: any) { return this.consultations.create(dto, request?.user) }

  @Roles('admin')
  @Get('consultations')
  list(@Query() query: ConsultationQueryDto) { return this.consultations.list(query) }

  @Roles('admin')
  @Patch('consultations/:id')
  update(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: UpdateConsultationDto) {
    return this.consultations.update(id, dto)
  }
}
