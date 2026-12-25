CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL, name text NOT NULL, password_hash text NOT NULL);
CREATE TABLE IF NOT EXISTS workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL);
CREATE TABLE IF NOT EXISTS members (
  workspace_id uuid REFERENCES workspaces ON DELETE CASCADE,
  user_id uuid REFERENCES users ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','editor','commenter','viewer')),
  PRIMARY KEY (workspace_id, user_id));
CREATE TABLE IF NOT EXISTS boards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  name text NOT NULL, ydoc bytea);
CREATE TABLE IF NOT EXISTS invitations (
  token text PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  email text NOT NULL, role text NOT NULL CHECK (role IN ('owner','editor','commenter','viewer')),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days', used boolean NOT NULL DEFAULT false);
CREATE TABLE IF NOT EXISTS comments (
  id serial PRIMARY KEY, board_id uuid NOT NULL REFERENCES boards ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users, body text NOT NULL);

CREATE TABLE IF NOT EXISTS board_updates (
  id bigserial PRIMARY KEY, board_id uuid NOT NULL REFERENCES boards ON DELETE CASCADE,
  data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS board_updates_board ON board_updates (board_id, id);
CREATE TABLE IF NOT EXISTS board_snapshots (
  id serial PRIMARY KEY, board_id uuid NOT NULL REFERENCES boards ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('checkpoint','auto','manual')),
  label text, created_by uuid REFERENCES users ON DELETE SET NULL,
  state bytea NOT NULL, last_update_id bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS board_snapshots_board ON board_snapshots (board_id, id);

ALTER TABLE comments ADD COLUMN IF NOT EXISTS object_id text;
ALTER TABLE comments ADD COLUMN IF NOT EXISTS parent_id integer REFERENCES comments ON DELETE CASCADE;
ALTER TABLE comments ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE comments ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
ALTER TABLE comments ADD COLUMN IF NOT EXISTS resolved_by uuid REFERENCES users ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS comments_board ON comments (board_id, id);
CREATE TABLE IF NOT EXISTS comment_mentions (
  comment_id integer REFERENCES comments ON DELETE CASCADE,
  user_id uuid REFERENCES users ON DELETE CASCADE, PRIMARY KEY (comment_id, user_id));
CREATE TABLE IF NOT EXISTS notifications (
  id serial PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  board_id uuid NOT NULL REFERENCES boards ON DELETE CASCADE,
  comment_id integer NOT NULL REFERENCES comments ON DELETE CASCADE,
  actor_id uuid REFERENCES users ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('mention','reply','resolved')),
  created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, id DESC);
