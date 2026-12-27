CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar_upload_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notify_reports" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notify_funds" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notify_market" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
-- Sesi yang sudah ada sebelum tabel ini dibuat: satu baris per rangkaian refresh token, supaya
-- pengguna yang sedang masuk tetap masuk dan muncul di daftar perangkat. Rangkaian tanpa token aktif ditandai dicabut.
INSERT INTO "sessions" ("id", "user_id", "device", "created_at", "last_used_at", "expires_at", "revoked_at")
SELECT "family_id", "user_id", 'Perangkat tidak dikenal', min("created_at"), max("created_at"), max("expires_at"),
  CASE WHEN bool_or("used_at" IS NULL AND "revoked_at" IS NULL AND "expires_at" > now()) THEN NULL ELSE now() END
FROM "refresh_tokens"
GROUP BY "family_id", "user_id"
ON CONFLICT ("id") DO NOTHING;
