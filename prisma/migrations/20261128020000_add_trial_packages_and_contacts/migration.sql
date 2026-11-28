ALTER TABLE "training_packages" ADD COLUMN "is_trial" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "training_consultations"
  ADD COLUMN "is_trial" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "account_id" UUID,
  ADD COLUMN "account_username" VARCHAR(50),
  ADD COLUMN "student_name" VARCHAR(120),
  ADD COLUMN "student_date_of_birth" DATE,
  ADD COLUMN "contact_relationship" VARCHAR(20),
  ADD COLUMN "source" VARCHAR(30) NOT NULL DEFAULT 'website';
UPDATE "training_consultations" SET "is_trial" = true WHERE "trial_lesson_id" IS NOT NULL;
ALTER TABLE "training_consultations" ADD CONSTRAINT "training_consultations_account_id_fkey"
  FOREIGN KEY ("account_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "idx_training_consultations_trial_status" ON "training_consultations"("is_trial", "status", "created_at");
CREATE INDEX "idx_training_consultations_account" ON "training_consultations"("account_id");
