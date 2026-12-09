CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"name_bn" text NOT NULL,
	"type" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" text PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"user_name" text NOT NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"ip" text NOT NULL,
	"details" jsonb,
	"seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1)
);
--> statement-breakpoint
CREATE TABLE "branches" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"name_bn" text NOT NULL,
	"code" text NOT NULL,
	"district" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "counters" (
	"key" text PRIMARY KEY NOT NULL,
	"value" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"scoped_key" text PRIMARY KEY NOT NULL,
	"status" integer,
	"body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "installment_collections" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"loan_id" text NOT NULL,
	"member_id" text NOT NULL,
	"installment_no" integer NOT NULL,
	"amount" integer NOT NULL,
	"principal_portion" integer NOT NULL,
	"service_charge_portion" integer NOT NULL,
	"collected_at" date NOT NULL,
	"collected_by" text NOT NULL,
	"collected_by_id" text,
	"receipt_no" text NOT NULL,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"entry_date" date NOT NULL,
	"reference_no" text NOT NULL,
	"description" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "journal_lines" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "journal_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"entry_id" text NOT NULL,
	"account_id" text NOT NULL,
	"debit" integer DEFAULT 0 NOT NULL,
	"credit" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "journal_line_one_side" CHECK (("journal_lines"."debit" >= 0 AND "journal_lines"."credit" >= 0) AND ("journal_lines"."debit" = 0 OR "journal_lines"."credit" = 0))
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"entry_date" date NOT NULL,
	"reference_no" text NOT NULL,
	"direction" text NOT NULL,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"amount" integer NOT NULL,
	"member_id" text,
	"loan_id" text,
	"recorded_by" text NOT NULL,
	"recorded_by_id" text,
	"created_seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "ledger_entries_created_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1)
);
--> statement-breakpoint
CREATE TABLE "loan_installments" (
	"loan_id" text NOT NULL,
	"installment_no" integer NOT NULL,
	"due_date" date NOT NULL,
	"principal_due" integer NOT NULL,
	"service_charge_due" integer NOT NULL,
	"principal_paid" integer DEFAULT 0 NOT NULL,
	"service_charge_paid" integer DEFAULT 0 NOT NULL,
	"paid_at" date,
	CONSTRAINT "loan_installments_loan_id_installment_no_pk" PRIMARY KEY("loan_id","installment_no"),
	CONSTRAINT "inst_principal_ok" CHECK ("loan_installments"."principal_paid" BETWEEN 0 AND "loan_installments"."principal_due"),
	CONSTRAINT "inst_sc_ok" CHECK ("loan_installments"."service_charge_paid" BETWEEN 0 AND "loan_installments"."service_charge_due")
);
--> statement-breakpoint
CREATE TABLE "loans" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"samity_id" text NOT NULL,
	"member_id" text NOT NULL,
	"loan_code" text NOT NULL,
	"product_name" text NOT NULL,
	"purpose" text NOT NULL,
	"interest_method" text DEFAULT 'FLAT' NOT NULL,
	"principal_amount" integer NOT NULL,
	"interest_rate" double precision NOT NULL,
	"service_charge" integer NOT NULL,
	"total_payable" integer NOT NULL,
	"installment_count" integer NOT NULL,
	"installment_amount" integer NOT NULL,
	"frequency" text NOT NULL,
	"paid_amount" integer DEFAULT 0 NOT NULL,
	"principal_paid" integer DEFAULT 0 NOT NULL,
	"service_charge_paid" integer DEFAULT 0 NOT NULL,
	"paid_installments" integer DEFAULT 0 NOT NULL,
	"disbursed_at" date NOT NULL,
	"next_due_date" date NOT NULL,
	"status" text NOT NULL,
	"created_seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "loans_created_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	CONSTRAINT "loans_paid_le_total" CHECK ("loans"."paid_amount" <= "loans"."total_payable")
);
--> statement-breakpoint
CREATE TABLE "members" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"samity_id" text NOT NULL,
	"member_code" text NOT NULL,
	"full_name" text NOT NULL,
	"full_name_bn" text NOT NULL,
	"guardian_name" text NOT NULL,
	"phone" text NOT NULL,
	"nid" text NOT NULL,
	"address" text NOT NULL,
	"occupation" text NOT NULL,
	"joined_at" date NOT NULL,
	"status" text NOT NULL,
	"savings_balance" integer DEFAULT 0 NOT NULL,
	"created_seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "members_created_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	CONSTRAINT "members_savings_nonneg" CHECK ("members"."savings_balance" >= 0)
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"name_bn" text NOT NULL,
	"code" text NOT NULL,
	"registration_no" text NOT NULL,
	"address" text NOT NULL,
	"phone" text NOT NULL,
	"default_interest_rate" double precision NOT NULL,
	"savings_lien_rate" double precision DEFAULT 10 NOT NULL,
	"currency" text DEFAULT 'BDT' NOT NULL,
	CONSTRAINT "organizations_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "samities" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"name_bn" text NOT NULL,
	"meeting_day" text NOT NULL,
	"field_officer_name" text NOT NULL,
	"village" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "savings_transactions" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"member_id" text NOT NULL,
	"type" text NOT NULL,
	"amount" integer NOT NULL,
	"balance_after" integer NOT NULL,
	"transacted_at" date NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_by_id" text,
	"receipt_no" text NOT NULL,
	"note" text,
	"created_seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "savings_transactions_created_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1)
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"ip" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"name" text NOT NULL,
	"name_bn" text NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"password_hash" text,
	"active" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branches" ADD CONSTRAINT "branches_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installment_collections" ADD CONSTRAINT "installment_collections_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installment_collections" ADD CONSTRAINT "installment_collections_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installment_collections" ADD CONSTRAINT "installment_collections_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installment_collections" ADD CONSTRAINT "installment_collections_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_installments" ADD CONSTRAINT "loan_installments_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_samity_id_samities_id_fk" FOREIGN KEY ("samity_id") REFERENCES "public"."samities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_samity_id_samities_id_fk" FOREIGN KEY ("samity_id") REFERENCES "public"."samities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "samities" ADD CONSTRAINT "samities_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "samities" ADD CONSTRAINT "samities_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_transactions" ADD CONSTRAINT "savings_transactions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_transactions" ADD CONSTRAINT "savings_transactions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_transactions" ADD CONSTRAINT "savings_transactions_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_org_code_uq" ON "accounts" USING btree ("org_id","code");--> statement-breakpoint
CREATE INDEX "audit_org_idx" ON "audit_log" USING btree ("org_id","seq");--> statement-breakpoint
CREATE INDEX "journal_scope_idx" ON "journal_entries" USING btree ("org_id","entry_date");--> statement-breakpoint
CREATE INDEX "journal_lines_entry_idx" ON "journal_lines" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "journal_lines_account_idx" ON "journal_lines" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "ledger_scope_idx" ON "ledger_entries" USING btree ("org_id","branch_id","entry_date");--> statement-breakpoint
CREATE INDEX "installments_due_idx" ON "loan_installments" USING btree ("due_date");--> statement-breakpoint
CREATE UNIQUE INDEX "loans_org_code_uq" ON "loans" USING btree ("org_id","loan_code");--> statement-breakpoint
CREATE INDEX "loans_scope_idx" ON "loans" USING btree ("org_id","branch_id");--> statement-breakpoint
CREATE INDEX "loans_member_idx" ON "loans" USING btree ("member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "members_org_code_uq" ON "members" USING btree ("org_id","member_code");--> statement-breakpoint
CREATE UNIQUE INDEX "members_org_nid_uq" ON "members" USING btree ("org_id","nid");--> statement-breakpoint
CREATE INDEX "members_scope_idx" ON "members" USING btree ("org_id","branch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "samities_org_code_uq" ON "samities" USING btree ("org_id","code");--> statement-breakpoint
CREATE INDEX "savings_scope_idx" ON "savings_transactions" USING btree ("org_id","branch_id");--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");