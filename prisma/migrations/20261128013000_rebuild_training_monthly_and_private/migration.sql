-- CreateEnum
CREATE TYPE "TrainingMode" AS ENUM ('monthly', 'private');

-- DropForeignKey
ALTER TABLE "student_profiles" DROP CONSTRAINT "student_profiles_package_id_fkey";

-- DropForeignKey
ALTER TABLE "training_classes" DROP CONSTRAINT "training_classes_package_id_fkey";

-- DropForeignKey
ALTER TABLE "training_trial_lessons" DROP CONSTRAINT "training_trial_lessons_package_id_fkey";

-- AlterTable
ALTER TABLE "class_enrollments" ADD COLUMN     "registered_weekdays" JSONB,
ADD COLUMN     "start_date" DATE NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "student_price_history" ALTER COLUMN "package_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "student_profiles" ADD COLUMN     "audience" "PackageAudience" NOT NULL DEFAULT 'kid',
ADD COLUMN     "reserved_credits" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "start_date" DATE NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "training_mode" "TrainingMode" NOT NULL DEFAULT 'monthly',
ALTER COLUMN "package_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "training_attendances" ADD COLUMN     "extra_fee_paid" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "is_extra" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "is_reserved" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "training_classes" ADD COLUMN     "audience" "PackageAudience" NOT NULL DEFAULT 'kid',
ADD COLUMN     "class_type" "TrainingMode" NOT NULL DEFAULT 'monthly',
ADD COLUMN     "extra_session_fee" DECIMAL(12,0) NOT NULL DEFAULT 150000,
ADD COLUMN     "price_per_session" DECIMAL(12,0) NOT NULL DEFAULT 150000,
ALTER COLUMN "package_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "training_trial_lessons" ADD COLUMN     "audience" "PackageAudience" NOT NULL DEFAULT 'kid',
ALTER COLUMN "package_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "tuition_statements" ADD COLUMN     "base_tuition_amount" DECIMAL(12,0) NOT NULL DEFAULT 0,
ADD COLUMN     "billing_type" "TrainingMode" NOT NULL DEFAULT 'monthly',
ADD COLUMN     "extra_sessions_amount" DECIMAL(12,0) NOT NULL DEFAULT 0,
ADD COLUMN     "extra_sessions_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reserved_deducted_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "scheduled_dates" JSONB,
ADD COLUMN     "scheduled_sessions" INTEGER NOT NULL DEFAULT 0;

-- AddForeignKey
ALTER TABLE "student_profiles" ADD CONSTRAINT "student_profiles_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "training_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_classes" ADD CONSTRAINT "training_classes_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "training_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "training_trial_lessons" ADD CONSTRAINT "training_trial_lessons_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "training_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

