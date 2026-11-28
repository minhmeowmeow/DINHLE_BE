-- CreateEnum
CREATE TYPE "PackageAudience" AS ENUM ('kid', 'adult');

-- CreateEnum
CREATE TYPE "StudentStatus" AS ENUM ('active', 'paused', 'left');

-- CreateEnum
CREATE TYPE "ClassSessionStatus" AS ENUM ('scheduled', 'completed', 'cancelled');

-- CreateEnum
CREATE TYPE "AttendanceStatus" AS ENUM ('present', 'late', 'absent', 'excused');

-- CreateEnum
CREATE TYPE "TuitionStatus" AS ENUM ('draft', 'issued', 'paid', 'cancelled');

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'coach';
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'student';

-- AlterTable
ALTER TABLE "fixed_schedules" ADD COLUMN IF NOT EXISTS "weekly_slots" JSONB;

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "tuition_statement_id" UUID;

-- CreateTable
CREATE TABLE "training_packages" (
    "id" SERIAL NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "audience" "PackageAudience" NOT NULL,
    "description" TEXT,
    "price_per_session" DECIMAL(12,0) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "training_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "package_price_history" (
    "id" SERIAL NOT NULL,
    "package_id" INTEGER NOT NULL,
    "old_price" DECIMAL(12,0) NOT NULL,
    "new_price" DECIMAL(12,0) NOT NULL,
    "note" VARCHAR(255),
    "changed_by" UUID NOT NULL,
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "package_price_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_profiles" (
    "user_id" UUID NOT NULL,
    "student_code" VARCHAR(20) NOT NULL,
    "package_id" INTEGER NOT NULL,
    "locked_price_per_session" DECIMAL(12,0) NOT NULL,
    "price_locked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "guardian_name" VARCHAR(100),
    "guardian_phone" VARCHAR(15),
    "note" TEXT,
    "status" "StudentStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "student_price_history" (
    "id" SERIAL NOT NULL,
    "student_id" UUID NOT NULL,
    "package_id" INTEGER NOT NULL,
    "locked_price" DECIMAL(12,0) NOT NULL,
    "reason" VARCHAR(100) NOT NULL,
    "locked_by" UUID NOT NULL,
    "locked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_price_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "training_classes" (
    "id" SERIAL NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "package_id" INTEGER NOT NULL,
    "coach_id" UUID NOT NULL,
    "branch_id" INTEGER NOT NULL,
    "court_id" INTEGER,
    "weekdays" JSONB NOT NULL,
    "time_start" VARCHAR(5) NOT NULL,
    "time_end" VARCHAR(5) NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 12,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "training_classes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "class_enrollments" (
    "class_id" INTEGER NOT NULL,
    "student_id" UUID NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_at" TIMESTAMP(3),

    CONSTRAINT "class_enrollments_pkey" PRIMARY KEY ("class_id","student_id")
);

-- CreateTable
CREATE TABLE "class_sessions" (
    "id" UUID NOT NULL,
    "class_id" INTEGER NOT NULL,
    "court_id" INTEGER,
    "session_date" DATE NOT NULL,
    "time_start" VARCHAR(5) NOT NULL,
    "time_end" VARCHAR(5) NOT NULL,
    "status" "ClassSessionStatus" NOT NULL DEFAULT 'scheduled',
    "note" TEXT,
    "taken_by" UUID,
    "taken_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "class_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "training_attendances" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "status" "AttendanceStatus" NOT NULL,
    "is_makeup" BOOLEAN NOT NULL DEFAULT false,
    "makeup_for_id" UUID,
    "needs_makeup" BOOLEAN NOT NULL DEFAULT false,
    "chargeable" BOOLEAN NOT NULL DEFAULT true,
    "unit_price_snapshot" DECIMAL(12,0) NOT NULL,
    "amount" DECIMAL(12,0) NOT NULL,
    "note" TEXT,
    "statement_id" UUID,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "training_attendances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tuition_statements" (
    "id" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "student_id" UUID NOT NULL,
    "period_month" VARCHAR(7) NOT NULL,
    "attended_count" INTEGER NOT NULL DEFAULT 0,
    "makeup_count" INTEGER NOT NULL DEFAULT 0,
    "absent_count" INTEGER NOT NULL DEFAULT 0,
    "unit_price_snapshot" DECIMAL(12,0) NOT NULL,
    "total_amount" DECIMAL(12,0) NOT NULL,
    "status" "TuitionStatus" NOT NULL DEFAULT 'issued',
    "payment_method" VARCHAR(30),
    "note" TEXT,
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tuition_statements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "training_packages_code_key" ON "training_packages"("code");

-- CreateIndex
CREATE INDEX "idx_pkg_price_history_pkg" ON "package_price_history"("package_id", "changed_at");

-- CreateIndex
CREATE UNIQUE INDEX "student_profiles_student_code_key" ON "student_profiles"("student_code");

-- CreateIndex
CREATE INDEX "idx_student_profiles_package" ON "student_profiles"("package_id");

-- CreateIndex
CREATE INDEX "idx_student_profiles_status" ON "student_profiles"("status");

-- CreateIndex
CREATE INDEX "idx_student_price_history_student" ON "student_price_history"("student_id", "locked_at");

-- CreateIndex
CREATE UNIQUE INDEX "training_classes_code_key" ON "training_classes"("code");

-- CreateIndex
CREATE INDEX "idx_training_classes_coach" ON "training_classes"("coach_id");

-- CreateIndex
CREATE INDEX "idx_training_classes_package" ON "training_classes"("package_id");

-- CreateIndex
CREATE INDEX "idx_class_enrollments_student" ON "class_enrollments"("student_id");

-- CreateIndex
CREATE INDEX "idx_class_sessions_date" ON "class_sessions"("session_date");

-- CreateIndex
CREATE UNIQUE INDEX "class_sessions_class_id_session_date_time_start_key" ON "class_sessions"("class_id", "session_date", "time_start");

-- CreateIndex
CREATE UNIQUE INDEX "training_attendances_makeup_for_id_key" ON "training_attendances"("makeup_for_id");

-- CreateIndex
CREATE INDEX "idx_training_attendances_student" ON "training_attendances"("student_id", "status");

-- CreateIndex
CREATE INDEX "idx_training_attendances_statement" ON "training_attendances"("statement_id");

-- CreateIndex
CREATE UNIQUE INDEX "training_attendances_session_id_student_id_key" ON "training_attendances"("session_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "tuition_statements_code_key" ON "tuition_statements"("code");

-- CreateIndex
CREATE INDEX "idx_tuition_statements_period" ON "tuition_statements"("period_month", "status");

-- CreateIndex
CREATE UNIQUE INDEX "tuition_statements_student_id_period_month_key" ON "tuition_statements"("student_id", "period_month");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "invoices_tuition_statement_id_key" ON "invoices"("tuition_statement_id");

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tuition_statement_id_fkey" FOREIGN KEY ("tuition_statement_id") REFERENCES "tuition_statements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_price_history" ADD CONSTRAINT "package_price_history_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "training_packages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_price_history" ADD CONSTRAINT "package_price_history_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_profiles" ADD CONSTRAINT "student_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_profiles" ADD CONSTRAINT "student_profiles_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "training_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_price_history" ADD CONSTRAINT "student_price_history_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_price_history" ADD CONSTRAINT "student_price_history_locked_by_fkey" FOREIGN KEY ("locked_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_classes" ADD CONSTRAINT "training_classes_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "training_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_classes" ADD CONSTRAINT "training_classes_coach_id_fkey" FOREIGN KEY ("coach_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_classes" ADD CONSTRAINT "training_classes_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_classes" ADD CONSTRAINT "training_classes_court_id_fkey" FOREIGN KEY ("court_id") REFERENCES "courts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_enrollments" ADD CONSTRAINT "class_enrollments_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "training_classes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_enrollments" ADD CONSTRAINT "class_enrollments_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "training_classes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_court_id_fkey" FOREIGN KEY ("court_id") REFERENCES "courts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_taken_by_fkey" FOREIGN KEY ("taken_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_attendances" ADD CONSTRAINT "training_attendances_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "class_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_attendances" ADD CONSTRAINT "training_attendances_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_attendances" ADD CONSTRAINT "training_attendances_makeup_for_id_fkey" FOREIGN KEY ("makeup_for_id") REFERENCES "training_attendances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_attendances" ADD CONSTRAINT "training_attendances_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "tuition_statements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_attendances" ADD CONSTRAINT "training_attendances_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tuition_statements" ADD CONSTRAINT "tuition_statements_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;
