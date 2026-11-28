ALTER TABLE "training_packages" ADD COLUMN "deleted_at" TIMESTAMP(3);

CREATE TABLE "training_trial_lessons" (
  "id" SERIAL NOT NULL,
  "package_id" INTEGER NOT NULL,
  "title" VARCHAR(150) NOT NULL,
  "starts_at" TIMESTAMPTZ(3) NOT NULL,
  "ends_at" TIMESTAMPTZ(3) NOT NULL,
  "location" VARCHAR(255) NOT NULL,
  "coach_name" VARCHAR(100),
  "capacity" INTEGER NOT NULL DEFAULT 12,
  "fee" DECIMAL(12,0) NOT NULL DEFAULT 0,
  "description" TEXT,
  "is_published" BOOLEAN NOT NULL DEFAULT true,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "training_trial_lessons_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "training_trial_lessons_time_check" CHECK ("ends_at" > "starts_at"),
  CONSTRAINT "training_trial_lessons_capacity_check" CHECK ("capacity" > 0),
  CONSTRAINT "training_trial_lessons_fee_check" CHECK ("fee" >= 0)
);
CREATE INDEX "idx_trial_lessons_published_start" ON "training_trial_lessons"("is_published", "starts_at");
ALTER TABLE "training_trial_lessons" ADD CONSTRAINT "training_trial_lessons_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "training_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "training_consultations" ADD COLUMN "trial_lesson_id" INTEGER,
  ADD COLUMN "trial_title" VARCHAR(150), ADD COLUMN "trial_starts_at" TIMESTAMPTZ(3);
ALTER TABLE "training_consultations" ADD CONSTRAINT "training_consultations_trial_lesson_id_fkey" FOREIGN KEY ("trial_lesson_id") REFERENCES "training_trial_lessons"("id") ON DELETE SET NULL ON UPDATE CASCADE;
