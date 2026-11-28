-- CreateEnum
CREATE TYPE "LeaveRequestStatus" AS ENUM ('pending', 'approved', 'rejected', 'cancelled');

-- AlterTable
ALTER TABLE "class_sessions" ADD COLUMN     "approved_leave_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "effective_headcount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "finalized_at" TIMESTAMP(3),
ADD COLUMN     "scheduled_headcount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "student_leave_requests" (
    "id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "class_id" INTEGER NOT NULL,
    "leave_date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "preference" VARCHAR(20) NOT NULL DEFAULT 'makeup',
    "status" "LeaveRequestStatus" NOT NULL DEFAULT 'pending',
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMP(3),
    "reviewNote" TEXT,
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMP(3),
    "cancelNote" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_leave_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_leave_requests_class_date" ON "student_leave_requests"("class_id", "leave_date");

-- CreateIndex
CREATE INDEX "idx_leave_requests_student_status" ON "student_leave_requests"("student_id", "status");

-- CreateIndex
CREATE INDEX "idx_leave_requests_status_created" ON "student_leave_requests"("status", "created_at");

-- AddForeignKey
ALTER TABLE "student_leave_requests" ADD CONSTRAINT "student_leave_requests_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_leave_requests" ADD CONSTRAINT "student_leave_requests_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "training_classes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_leave_requests" ADD CONSTRAINT "student_leave_requests_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_leave_requests" ADD CONSTRAINT "student_leave_requests_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

