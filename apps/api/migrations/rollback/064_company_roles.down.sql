-- Rollback of 064_company_roles.sql: run by hand with the owner role (psql -f). Members with the new roles become
-- 'member' (procurement + sales), admins too; invitations, BINs and authority bases are lost.
BEGIN;
DROP FUNCTION rfq_set_company_identity(text, text);
DROP FUNCTION rfq_accept_invitation(bytea);
DROP FUNCTION rfq_invitation_preview(bytea);
DROP FUNCTION rfq_remove_member(uuid);
DROP FUNCTION rfq_set_member_role(uuid, text);
DROP FUNCTION rfq_revoke_invitation(uuid);
DROP FUNCTION rfq_invite_member(text, text, bytea);
DROP FUNCTION rfq_company_members();
DROP TABLE company_invitations;
DROP POLICY companies_roles ON companies;
DROP POLICY company_members_roles ON company_members;
DROP FUNCTION rfq_require(uuid, text);
DROP FUNCTION rfq_role_allows(text, text);
DROP FUNCTION kz_bin_valid(text);
DROP INDEX companies_bin_unique;
ALTER TABLE companies DROP COLUMN authority_basis, DROP COLUMN bin;
DROP INDEX company_members_one_owner;
UPDATE company_members SET role = 'member' WHERE role NOT IN ('owner', 'member');
ALTER TABLE company_members DROP CONSTRAINT company_members_role_check;
ALTER TABLE company_members ADD CONSTRAINT company_members_role_check CHECK (role IN ('owner', 'member'));
DELETE FROM smpl_schema_migrations WHERE version = '064_company_roles.sql';
COMMIT;
