CREATE TABLE IF NOT EXISTS "uploaded_images" (
    "id" UUID NOT NULL,
    "scope" VARCHAR(32) NOT NULL DEFAULT 'product',
    "content_type" VARCHAR(32) NOT NULL,
    "image" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "uploaded_images_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "uploaded_images_scope_idx" ON "uploaded_images"("scope");
