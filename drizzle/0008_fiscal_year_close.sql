CREATE TABLE "fiscal_year_closes" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"label" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"closed_by_id" text NOT NULL,
	"closed_by_name" text NOT NULL,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"snapshot" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "fiscal_year_start_month" integer DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "fiscal_year_closes" ADD CONSTRAINT "fiscal_year_closes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_year_closes" ADD CONSTRAINT "fiscal_year_closes_closed_by_id_users_id_fk" FOREIGN KEY ("closed_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_year_closes_org_end_uq" ON "fiscal_year_closes" USING btree ("org_id","end_date");--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_fy_start_month" CHECK ("organizations"."fiscal_year_start_month" between 1 and 12);--> statement-breakpoint
-- Every existing organization gets the Accumulated Surplus account (new organizations get it from the chart).
INSERT INTO "accounts" ("id", "org_id", "code", "name", "name_bn", "type")
SELECT "id" || ':3200', "id", '3200', 'Accumulated Surplus', 'সঞ্চিত উদ্বৃত্ত', 'EQUITY' FROM "organizations"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Closed periods stay closed, with one exception: a fiscal year's closing entries, dated its (month-closed)
-- year end, and only when the matching fiscal_year_closes row exists.
CREATE OR REPLACE FUNCTION progoti_assert_period_open() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  locked date;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    IF NEW.source_type = 'year_close' THEN
      IF EXISTS (SELECT 1 FROM fiscal_year_closes f WHERE f.id = NEW.source_id AND f.org_id = NEW.org_id AND f.end_date = NEW.entry_date) THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'period closed: closing entry % has no matching fiscal year close', NEW.reference_no USING ERRCODE = 'P0001';
    END IF;
  END IF;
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
-- Month and fiscal-year closes are final.
CREATE TRIGGER month_closes_append_only BEFORE UPDATE OR DELETE ON "month_closes" FOR EACH ROW EXECUTE FUNCTION progoti_append_only();
--> statement-breakpoint
CREATE TRIGGER fiscal_year_closes_append_only BEFORE UPDATE OR DELETE ON "fiscal_year_closes" FOR EACH ROW EXECUTE FUNCTION progoti_append_only();
