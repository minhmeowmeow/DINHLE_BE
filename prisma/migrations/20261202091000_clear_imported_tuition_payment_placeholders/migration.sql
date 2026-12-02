-- The spreadsheet import used the statement issue time as a placeholder.
UPDATE "tuition_statements"
SET "paid_at" = NULL
WHERE "status" = 'paid'
  AND "paid_at" = "issued_at"
  AND (
    ("code" LIKE 'BKHP-202610-V1-%' AND "issued_at" = TIMESTAMP '2026-10-31 10:00:00')
    OR ("code" LIKE 'BKHP-202611-V1-%' AND "issued_at" = TIMESTAMP '2026-11-30 10:00:00')
  );
