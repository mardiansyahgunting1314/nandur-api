CREATE TABLE "care_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"category" text NOT NULL,
	"name" text NOT NULL,
	"purpose" text NOT NULL,
	"benefit" text NOT NULL,
	"dosage" text NOT NULL,
	"method" text NOT NULL,
	"timing" text NOT NULL,
	"price_note" text NOT NULL,
	"species_slugs" jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "demands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"buyer_id" uuid NOT NULL,
	"type" text NOT NULL,
	"commodity" text NOT NULL,
	"product_type" text NOT NULL,
	"volume" double precision NOT NULL,
	"unit" text NOT NULL,
	"intensity" text,
	"target_price" bigint NOT NULL,
	"specification" text NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "harvest_investments" (
	"harvest_id" uuid NOT NULL,
	"investment_id" uuid NOT NULL,
	CONSTRAINT "harvest_investments_harvest_id_investment_id_pk" PRIMARY KEY("harvest_id","investment_id")
);
--> statement-breakpoint
CREATE TABLE "harvests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"package_id" uuid NOT NULL,
	"farmer_id" uuid NOT NULL,
	"product_type" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit" text NOT NULL,
	"harvested_at" timestamp with time zone NOT NULL,
	"notes" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "harvests_qty_chk" CHECK ("harvests"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "investments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"investor_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"tree_count" integer NOT NULL,
	"spacing" text NOT NULL,
	"fertilizer_plan" text NOT NULL,
	"care_plan" text NOT NULL,
	"harvest_method" text NOT NULL,
	"unit_price" bigint NOT NULL,
	"subtotal" bigint NOT NULL,
	"management_fee" bigint NOT NULL,
	"total" bigint NOT NULL,
	"status" text DEFAULT 'PENDING_PAYMENT' NOT NULL,
	"share_investor_pct" integer NOT NULL,
	"share_farmer_pct" integer NOT NULL,
	"share_platform_pct" integer NOT NULL,
	"escrow_balance" bigint DEFAULT 0 NOT NULL,
	"agreed_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"planted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investments_code_unique" UNIQUE("code"),
	CONSTRAINT "investments_escrow_chk" CHECK ("investments"."escrow_balance" >= 0),
	CONSTRAINT "investments_total_chk" CHECK ("investments"."total" = "investments"."subtotal" + "investments"."management_fee")
);
--> statement-breakpoint
CREATE TABLE "lands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"purpose" text NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"province" text NOT NULL,
	"regency" text NOT NULL,
	"district" text NOT NULL,
	"address" text NOT NULL,
	"area_ha" double precision NOT NULL,
	"elevation_m" integer NOT NULL,
	"zone" text NOT NULL,
	"soil_type" text NOT NULL,
	"soil_ph" double precision,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"access" text NOT NULL,
	"infrastructure" jsonb NOT NULL,
	"existing_trees" text NOT NULL,
	"photo_ids" jsonb NOT NULL,
	"documents" jsonb NOT NULL,
	"rejection_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"amount" bigint NOT NULL,
	"investment_id" uuid,
	"order_id" uuid,
	"user_id" uuid,
	"milestone" text,
	"note" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_entries_idempotencyKey_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "ledger_amount_chk" CHECK ("ledger_entries"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "listings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"harvest_id" uuid NOT NULL,
	"seller_id" uuid NOT NULL,
	"title" text NOT NULL,
	"quantity" integer NOT NULL,
	"available_quantity" integer NOT NULL,
	"price_per_unit" bigint NOT NULL,
	"shipping_note" text NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"photo_upload_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listings_harvestId_unique" UNIQUE("harvest_id"),
	CONSTRAINT "listings_stock_chk" CHECK ("listings"."available_quantity" >= 0 AND "listings"."available_quantity" <= "listings"."quantity")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"link" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"buyer_id" uuid NOT NULL,
	"seller_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"total" bigint NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"shipping_address" text NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_qty_chk" CHECK ("orders"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"species_id" uuid NOT NULL,
	"land_id" uuid NOT NULL,
	"farmer_id" uuid NOT NULL,
	"price_per_tree" bigint NOT NULL,
	"total_slots" integer NOT NULL,
	"available_slots" integer NOT NULL,
	"min_trees" integer NOT NULL,
	"duration_months" integer NOT NULL,
	"spacing_options" jsonb NOT NULL,
	"share_investor_pct" integer NOT NULL,
	"share_farmer_pct" integer NOT NULL,
	"share_platform_pct" integer NOT NULL,
	"projection_low_per_tree" bigint NOT NULL,
	"projection_high_per_tree" bigint NOT NULL,
	"description" text NOT NULL,
	"reserved_for_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "packages_slots_chk" CHECK ("packages"."available_slots" >= 0 AND "packages"."available_slots" <= "packages"."total_slots"),
	CONSTRAINT "packages_price_chk" CHECK ("packages"."price_per_tree" > 0)
);
--> statement-breakpoint
CREATE TABLE "refresh_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refresh_tokens_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"investment_id" uuid NOT NULL,
	"tree_id" uuid,
	"farmer_id" uuid NOT NULL,
	"activity" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"notes" text NOT NULL,
	"height_cm" double precision,
	"diameter_cm" double precision,
	"condition" text,
	"leaf_condition" text,
	"stem_condition" text,
	"has_flower" boolean DEFAULT false NOT NULL,
	"has_fruit" boolean DEFAULT false NOT NULL,
	"input_name" text,
	"input_dose" text,
	"lat" double precision,
	"lng" double precision,
	"photo_ids" jsonb NOT NULL,
	"status" text DEFAULT 'SUBMITTED' NOT NULL,
	"review_note" text,
	"recommendation" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_clientId_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "species" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"latin_name" text NOT NULL,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"elevation_min" integer NOT NULL,
	"elevation_max" integer NOT NULL,
	"elevation_zones" jsonb NOT NULL,
	"soil" text NOT NULL,
	"ph_min" double precision NOT NULL,
	"ph_max" double precision NOT NULL,
	"harvest_years_min" double precision NOT NULL,
	"harvest_years_max" double precision NOT NULL,
	"product_types" jsonb NOT NULL,
	"yield_per_tree" text NOT NULL,
	"market_note" text NOT NULL,
	"risks" jsonb NOT NULL,
	"spacing_options" jsonb NOT NULL,
	"image_upload_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "species_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"investment_id" uuid NOT NULL,
	"farmer_id" uuid NOT NULL,
	"title" text NOT NULL,
	"activity" text NOT NULL,
	"instructions" text NOT NULL,
	"due_date" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'TODO' NOT NULL,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"investment_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"status" text DEFAULT 'PLANNED' NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"planted_at" timestamp with time zone,
	"latest_height_cm" double precision,
	"latest_diameter_cm" double precision,
	"latest_photo_upload_id" uuid,
	CONSTRAINT "trees_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"visibility" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"storage_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text NOT NULL,
	"role" text NOT NULL,
	"password_hash" text NOT NULL,
	"verification_status" text DEFAULT 'UNSUBMITTED' NOT NULL,
	"id_number_enc" text,
	"id_number_last4" text,
	"bank_name" text,
	"bank_account_enc" text,
	"bank_account_last4" text,
	"bank_holder" text,
	"ktp_upload_id" uuid,
	"verification_submitted_at" timestamp with time zone,
	"verification_reason" text,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "demands" ADD CONSTRAINT "demands_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harvest_investments" ADD CONSTRAINT "harvest_investments_harvest_id_harvests_id_fk" FOREIGN KEY ("harvest_id") REFERENCES "public"."harvests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harvest_investments" ADD CONSTRAINT "harvest_investments_investment_id_investments_id_fk" FOREIGN KEY ("investment_id") REFERENCES "public"."investments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harvests" ADD CONSTRAINT "harvests_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "harvests" ADD CONSTRAINT "harvests_farmer_id_users_id_fk" FOREIGN KEY ("farmer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_investor_id_users_id_fk" FOREIGN KEY ("investor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lands" ADD CONSTRAINT "lands_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_investment_id_investments_id_fk" FOREIGN KEY ("investment_id") REFERENCES "public"."investments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_harvest_id_harvests_id_fk" FOREIGN KEY ("harvest_id") REFERENCES "public"."harvests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_species_id_species_id_fk" FOREIGN KEY ("species_id") REFERENCES "public"."species"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_land_id_lands_id_fk" FOREIGN KEY ("land_id") REFERENCES "public"."lands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_farmer_id_users_id_fk" FOREIGN KEY ("farmer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_reserved_for_user_id_users_id_fk" FOREIGN KEY ("reserved_for_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_investment_id_investments_id_fk" FOREIGN KEY ("investment_id") REFERENCES "public"."investments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_tree_id_trees_id_fk" FOREIGN KEY ("tree_id") REFERENCES "public"."trees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_farmer_id_users_id_fk" FOREIGN KEY ("farmer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_investment_id_investments_id_fk" FOREIGN KEY ("investment_id") REFERENCES "public"."investments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_farmer_id_users_id_fk" FOREIGN KEY ("farmer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trees" ADD CONSTRAINT "trees_investment_id_investments_id_fk" FOREIGN KEY ("investment_id") REFERENCES "public"."investments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "demands_buyer_idx" ON "demands" USING btree ("buyer_id");--> statement-breakpoint
CREATE INDEX "harvests_package_idx" ON "harvests" USING btree ("package_id");--> statement-breakpoint
CREATE INDEX "investments_investor_idx" ON "investments" USING btree ("investor_id");--> statement-breakpoint
CREATE INDEX "investments_package_idx" ON "investments" USING btree ("package_id");--> statement-breakpoint
CREATE INDEX "lands_owner_idx" ON "lands" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "lands_status_idx" ON "lands" USING btree ("status");--> statement-breakpoint
CREATE INDEX "ledger_investment_idx" ON "ledger_entries" USING btree ("investment_id");--> statement-breakpoint
CREATE INDEX "ledger_order_idx" ON "ledger_entries" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "ledger_user_idx" ON "ledger_entries" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "listings_status_idx" ON "listings" USING btree ("status");--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_buyer_idx" ON "orders" USING btree ("buyer_id");--> statement-breakpoint
CREATE INDEX "orders_seller_idx" ON "orders" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "orders_listing_idx" ON "orders" USING btree ("listing_id");--> statement-breakpoint
CREATE INDEX "packages_status_idx" ON "packages" USING btree ("status");--> statement-breakpoint
CREATE INDEX "packages_farmer_idx" ON "packages" USING btree ("farmer_id");--> statement-breakpoint
CREATE INDEX "refresh_tokens_family_idx" ON "refresh_tokens" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "refresh_tokens_user_idx" ON "refresh_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "reports_investment_idx" ON "reports" USING btree ("investment_id");--> statement-breakpoint
CREATE INDEX "reports_farmer_idx" ON "reports" USING btree ("farmer_id");--> statement-breakpoint
CREATE INDEX "reports_status_idx" ON "reports" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tasks_farmer_idx" ON "tasks" USING btree ("farmer_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "trees_investment_seq_uq" ON "trees" USING btree ("investment_id","seq");--> statement-breakpoint
CREATE INDEX "uploads_owner_idx" ON "uploads" USING btree ("owner_id");