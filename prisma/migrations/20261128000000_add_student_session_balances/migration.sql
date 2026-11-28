ALTER TABLE "training_packages" ADD COLUMN "total_sessions" INTEGER,
  ADD CONSTRAINT "training_packages_total_sessions_check" CHECK ("total_sessions" IS NULL OR "total_sessions" > 0);
ALTER TABLE "student_profiles" ADD COLUMN "package_total_sessions" INTEGER,
  ADD COLUMN "package_started_at" TIMESTAMP(3),
  ADD CONSTRAINT "student_profiles_package_total_sessions_check" CHECK ("package_total_sessions" IS NULL OR "package_total_sessions" > 0);
UPDATE "student_profiles" SET "package_started_at" = "price_locked_at";
ALTER TABLE "student_profiles" ALTER COLUMN "package_started_at" SET DEFAULT CURRENT_TIMESTAMP,
  ALTER COLUMN "package_started_at" SET NOT NULL;
ALTER TABLE "student_price_history" ADD COLUMN "package_total_sessions" INTEGER;
