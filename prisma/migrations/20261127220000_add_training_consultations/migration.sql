CREATE TYPE "TrainingConsultationStatus" AS ENUM ('new', 'contacted', 'enrolled', 'closed');

CREATE TABLE "training_consultations" (
  "id" UUID NOT NULL,
  "full_name" VARCHAR(120) NOT NULL,
  "phone" VARCHAR(20) NOT NULL,
  "email" VARCHAR(254),
  "package_id" INTEGER,
  "class_id" INTEGER,
  "package_name" VARCHAR(100),
  "class_name" VARCHAR(100),
  "message" TEXT,
  "status" "TrainingConsultationStatus" NOT NULL DEFAULT 'new',
  "internal_note" TEXT,
  "consented_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "training_consultations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_training_consultations_status_created" ON "training_consultations"("status", "created_at");
ALTER TABLE "training_consultations" ADD CONSTRAINT "training_consultations_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "training_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "training_consultations" ADD CONSTRAINT "training_consultations_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "training_classes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
