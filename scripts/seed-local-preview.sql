-- LOCAL PREVIEW ONLY: synthetic mock-auth admin and project.
-- Not a migration. Never execute against production or a remote D1 database.
-- INSERT OR IGNORE permits repeat local use without changing existing records.
INSERT OR IGNORE INTO crm_members (id,email,user_id,name,role,active,created_at)
VALUES ('local-preview-admin','seedy@sites.test','local_seedy','本地验收账号','admin',1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT OR IGNORE INTO crm_projects (id,name,client,brief,owner_id,status,created_at,updated_at)
VALUES ('local-screening-preview','YouTube 初筛 · 本地验收','合成演示','Portable Bluetooth speaker for outdoor use. Find creators who can demonstrate hiking and camping use cases. Audience geography and rates must be verified.','local-preview-admin','进行中',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
