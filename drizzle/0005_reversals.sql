CREATE TABLE "reversals" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"kind" text NOT NULL,
	"original_reference" text NOT NULL,
	"reversal_reference" text NOT NULL,
	"amount" integer NOT NULL,
	"reason" text NOT NULL,
	"member_id" text,
	"loan_id" text,
	"original_date" date NOT NULL,
	"original_recorded_by_id" text,
	"original_recorded_by" text NOT NULL,
	"reversed_by_id" text NOT NULL,
	"reversed_by_name" text NOT NULL,
	"reversed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "reversals_created_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	CONSTRAINT "reversals_amount_positive" CHECK ("reversals"."amount" > 0),
	CONSTRAINT "reversals_not_own_entry" CHECK ("reversals"."original_recorded_by_id" is null or "reversals"."original_recorded_by_id" <> "reversals"."reversed_by_id")
);
--> statement-breakpoint
ALTER TABLE "installment_collections" ADD COLUMN "reversal_id" text;--> statement-breakpoint
ALTER TABLE "installment_collections" ADD COLUMN "created_seq" integer NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "installment_collections_created_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "reversal_id" text;--> statement-breakpoint
ALTER TABLE "savings_transactions" ADD COLUMN "reversal_id" text;--> statement-breakpoint
ALTER TABLE "reversals" ADD CONSTRAINT "reversals_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reversals" ADD CONSTRAINT "reversals_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reversals" ADD CONSTRAINT "reversals_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reversals" ADD CONSTRAINT "reversals_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reversals" ADD CONSTRAINT "reversals_reversed_by_id_users_id_fk" FOREIGN KEY ("reversed_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reversals_org_original_uq" ON "reversals" USING btree ("org_id","original_reference");--> statement-breakpoint
CREATE UNIQUE INDEX "reversals_org_reference_uq" ON "reversals" USING btree ("org_id","reversal_reference");--> statement-breakpoint
CREATE INDEX "reversals_scope_idx" ON "reversals" USING btree ("org_id","branch_id");--> statement-breakpoint
ALTER TABLE "installment_collections" ADD CONSTRAINT "installment_collections_reversal_id_reversals_id_fk" FOREIGN KEY ("reversal_id") REFERENCES "public"."reversals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_reversal_id_reversals_id_fk" FOREIGN KEY ("reversal_id") REFERENCES "public"."reversals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_transactions" ADD CONSTRAINT "savings_transactions_reversal_id_reversals_id_fk" FOREIGN KEY ("reversal_id") REFERENCES "public"."reversals"("id") ON DELETE no action ON UPDATE no action;