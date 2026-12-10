ALTER TABLE "tuition_statements"
  ADD COLUMN IF NOT EXISTS "carryover_amount" DECIMAL(12,0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "carried_over_to_month" VARCHAR(7);
