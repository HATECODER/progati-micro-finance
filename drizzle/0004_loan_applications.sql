CREATE TABLE "loan_applications" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"samity_id" text NOT NULL,
	"member_id" text NOT NULL,
	"application_no" text NOT NULL,
	"status" text NOT NULL,
	"product_id" text,
	"product_name" text NOT NULL,
	"interest_method" text NOT NULL,
	"interest_rate" double precision NOT NULL,
	"frequency" text NOT NULL,
	"principal_amount" integer NOT NULL,
	"installment_count" integer NOT NULL,
	"purpose" text NOT NULL,
	"service_charge" integer NOT NULL,
	"total_payable" integer NOT NULL,
	"installment_amount" integer NOT NULL,
	"effective_rate" double precision NOT NULL,
	"applied_by_id" text NOT NULL,
	"applied_by_name" text NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by_id" text,
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"cancelled_by_id" text,
	"cancelled_at" timestamp with time zone,
	"disbursed_by_id" text,
	"disbursed_at" timestamp with time zone,
	"loan_id" text,
	"created_seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "loan_applications_created_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	CONSTRAINT "loan_apps_checker_differs" CHECK ("loan_applications"."decided_by_id" is null or "loan_applications"."decided_by_id" <> "loan_applications"."applied_by_id"),
	CONSTRAINT "loan_apps_disbursed_has_loan" CHECK ("loan_applications"."status" <> 'DISBURSED' or "loan_applications"."loan_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_samity_id_samities_id_fk" FOREIGN KEY ("samity_id") REFERENCES "public"."samities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_product_id_loan_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."loan_products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_applied_by_id_users_id_fk" FOREIGN KEY ("applied_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_decided_by_id_users_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_cancelled_by_id_users_id_fk" FOREIGN KEY ("cancelled_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_disbursed_by_id_users_id_fk" FOREIGN KEY ("disbursed_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loan_apps_org_no_uq" ON "loan_applications" USING btree ("org_id","application_no");--> statement-breakpoint
CREATE UNIQUE INDEX "loan_apps_one_open_per_member_uq" ON "loan_applications" USING btree ("member_id") WHERE "loan_applications"."status" in ('PENDING', 'APPROVED');--> statement-breakpoint
CREATE INDEX "loan_apps_scope_idx" ON "loan_applications" USING btree ("org_id","branch_id","status");