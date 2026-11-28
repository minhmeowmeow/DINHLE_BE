import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post } from '@nestjs/common'
import { Roles } from '../auth/decorators'
import { CreateTrialLessonDto, UpdateTrialLessonDto } from './dto/trial-lesson.dto'
import { TrialLessonService } from './trial-lesson.service'

@Roles('admin')
@Controller('training/trial-lessons')
export class TrialLessonController {
  constructor(private readonly service: TrialLessonService) {}
  @Get() list() { return this.service.list() }
  @Post() create(@Body() dto: CreateTrialLessonDto) { return this.service.create(dto) }
  @Patch(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateTrialLessonDto) { return this.service.update(id, dto) }
  @Delete(':id') remove(@Param('id', ParseIntPipe) id: number) { return this.service.remove(id) }
}
