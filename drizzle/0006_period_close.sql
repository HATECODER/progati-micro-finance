CREATE TABLE "branch_day_closes" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"branch_id" text NOT NULL,
	"from_date" date,
	"close_date" date NOT NULL,
	"system_cash" integer NOT NULL,
	"counted_cash" integer NOT NULL,
	"difference" integer NOT NULL,
	"note" text,
	"status" text NOT NULL,
	"closed_by_id" text NOT NULL,
	"closed_by_name" text NOT NULL,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reopened_by_id" text,
	"reopened_by_name" text,
	"reopened_at" timestamp with time zone,
	"reopen_reason" text,
	"created_seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "branch_day_closes_created_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	CONSTRAINT "day_closes_difference" CHECK ("branch_day_closes"."difference" = "branch_day_closes"."counted_cash" - "branch_day_closes"."system_cash"),
	CONSTRAINT "day_closes_counted_nonneg" CHECK ("branch_day_closes"."counted_cash" >= 0),
	CONSTRAINT "day_closes_difference_explained" CHECK ("branch_day_closes"."difference" = 0 or coalesce(length("branch_day_closes"."note"), 0) >= 10)
);
--> statement-breakpoint
CREATE TABLE "month_closes" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"month" text NOT NULL,
	"end_date" date NOT NULL,
	"closed_by_id" text NOT NULL,
	"closed_by_name" text NOT NULL,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"snapshot" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "branch_day_closes" ADD CONSTRAINT "branch_day_closes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_day_closes" ADD CONSTRAINT "branch_day_closes_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_day_closes" ADD CONSTRAINT "branch_day_closes_closed_by_id_users_id_fk" FOREIGN KEY ("closed_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_day_closes" ADD CONSTRAINT "branch_day_closes_reopened_by_id_users_id_fk" FOREIGN KEY ("reopened_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "month_closes" ADD CONSTRAINT "month_closes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "month_closes" ADD CONSTRAINT "month_closes_closed_by_id_users_id_fk" FOREIGN KEY ("closed_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "day_closes_one_per_date_uq" ON "branch_day_closes" USING btree ("branch_id","close_date") WHERE "branch_day_closes"."status" = 'CLOSED';--> statement-breakpoint
CREATE INDEX "day_closes_branch_idx" ON "branch_day_closes" USING btree ("branch_id","status","close_date");--> statement-breakpoint
CREATE UNIQUE INDEX "month_closes_org_month_uq" ON "month_closes" USING btree ("org_id","month");--> statement-breakpoint
-- Defence in depth: the API refuses postings into a closed period; the database refuses them too.
CREATE OR REPLACE FUNCTION progoti_assert_period_open() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  locked date;
BEGIN
  SELECT max(d) INTO locked FROM (
    SELECT max(close_date) AS d FROM branch_day_closes WHERE branch_id = NEW.branch_id AND status = 'CLOSED'
    UNION ALL
    SELECT max(end_date) AS d FROM month_closes WHERE org_id = NEW.org_id
  ) AS locks;
  IF locked IS NOT NULL AND NEW.entry_date <= locked THEN
    RAISE EXCEPTION 'period closed: branch % is closed through %', NEW.branch_id, locked USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_period_open BEFORE INSERT ON "journal_entries" FOR EACH ROW EXECUTE FUNCTION progoti_assert_period_open();
--> statement-breakpoint
CREATE TRIGGER ledger_entries_period_open BEFORE INSERT ON "ledger_entries" FOR EACH ROW EXECUTE FUNCTION progoti_assert_period_open();
--> statement-breakpoint
-- Posted entries are permanent: corrections are new entries (reversals), never edits or deletions.
CREATE OR REPLACE FUNCTION progoti_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
END
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_append_only BEFORE UPDATE OR DELETE ON "journal_entries" FOR EACH ROW EXECUTE FUNCTION progoti_append_only();
--> statement-breakpoint
CREATE TRIGGER journal_lines_append_only BEFORE UPDATE OR DELETE ON "journal_lines" FOR EACH ROW EXECUTE FUNCTION progoti_append_only();
--> statement-breakpoint
CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON "ledger_entries" FOR EACH ROW EXECUTE FUNCTION progoti_append_only();
