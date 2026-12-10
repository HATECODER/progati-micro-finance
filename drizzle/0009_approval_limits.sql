ALTER TABLE "organizations" ADD COLUMN "manager_approval_limit" integer DEFAULT 100000 NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_approval_limit_nonneg" CHECK ("organizations"."manager_approval_limit" >= 0);--> statement-breakpoint
-- Defence in depth: the API checks the member's whole exposure; the database refuses at least a single
-- loan above the limit approved by anyone but an admin.
CREATE OR REPLACE FUNCTION progoti_assert_approval_limit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  lim integer;
  approver_role text;
BEGIN
  IF NEW.status = 'APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED' THEN
    SELECT manager_approval_limit INTO lim FROM organizations WHERE id = NEW.org_id;
    SELECT role INTO approver_role FROM users WHERE id = NEW.decided_by_id;
    IF NEW.principal_amount > lim AND approver_role IS DISTINCT FROM 'ADMIN' THEN
      RAISE EXCEPTION 'approval limit: % is above % and needs an admin', NEW.principal_amount, lim USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_applications_approval_limit BEFORE UPDATE ON "loan_applications" FOR EACH ROW EXECUTE FUNCTION progoti_assert_approval_limit();
