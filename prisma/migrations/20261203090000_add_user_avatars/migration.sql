CREATE TABLE "user_avatars" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "content_type" VARCHAR(32) NOT NULL,
    "image" BYTEA NOT NULL,
    CONSTRAINT "user_avatars_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_avatars_user_id_key" ON "user_avatars"("user_id");

ALTER TABLE "user_avatars" ADD CONSTRAINT "user_avatars_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
