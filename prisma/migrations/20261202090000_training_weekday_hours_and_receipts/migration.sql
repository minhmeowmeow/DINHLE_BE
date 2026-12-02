ALTER TABLE "training_classes" ADD COLUMN "weekday_hours" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "tuition_statements" ADD COLUMN "transfer_content" VARCHAR(255);

CREATE TABLE "tuition_receipts" (
    "statement_id" UUID NOT NULL,
    "mime_type" VARCHAR(32) NOT NULL,
    "image" BYTEA NOT NULL,
    CONSTRAINT "tuition_receipts_pkey" PRIMARY KEY ("statement_id"),
    CONSTRAINT "tuition_receipts_statement_id_fkey" FOREIGN KEY ("statement_id")
        REFERENCES "tuition_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
