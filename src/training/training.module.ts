import { Module } from '@nestjs/common'
import { PrismaModule } from '../prisma/prisma.module'
import { TrainingController } from './training.controller'
import { TrainingService } from './training.service'
import { ConsultationController } from './consultation.controller'
import { ConsultationService } from './consultation.service'
import { TrialLessonController } from './trial-lesson.controller'
import { TrialLessonService } from './trial-lesson.service'

@Module({
  imports: [PrismaModule],
  controllers: [TrainingController, ConsultationController, TrialLessonController],
  providers: [TrainingService, ConsultationService, TrialLessonService],
  exports: [TrainingService],
})
export class TrainingModule {}
