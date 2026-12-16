'use strict';

const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS workspaces (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  username    TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_admin    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
  name        TEXT NOT NULL,
  key         TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  visibility  TEXT NOT NULL DEFAULT 'private',
  webhook_secret TEXT,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_members (
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  role        TEXT NOT NULL DEFAULT 'member',
  joined_at   TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS issues (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id   INTEGER REFERENCES issues(id) ON DELETE SET NULL,
  key         TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  issue_type  TEXT NOT NULL DEFAULT 'task',
  status      TEXT NOT NULL DEFAULT 'todo',
  priority    TEXT NOT NULL DEFAULT 'mid',
  assignee_id INTEGER REFERENCES users(id),
  story_points REAL NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  due_date    TEXT,
  labels      TEXT NOT NULL DEFAULT '[]',
  link_url    TEXT,
  ci_status   TEXT,
  ci_url      TEXT,
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT
);

CREATE TABLE IF NOT EXISTS comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id    INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  author_id   INTEGER NOT NULL REFERENCES users(id),
  body        TEXT NOT NULL,
  mentions    TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activities (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  issue_id    INTEGER REFERENCES issues(id) ON DELETE SET NULL,
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT NOT NULL,
  detail      TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id    INTEGER REFERENCES users(id),
  project_id  INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  issue_id    INTEGER REFERENCES issues(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  detail      TEXT NOT NULL,
  read_at     TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key         TEXT NOT NULL,
  user_id     INTEGER NOT NULL,
  method      TEXT NOT NULL,
  path        TEXT NOT NULL,
  response    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (key, user_id, method, path)
);

CREATE INDEX IF NOT EXISTS idx_issues_project ON issues(project_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_issues_parent  ON issues(parent_id);
CREATE INDEX IF NOT EXISTS idx_issues_status  ON issues(project_id, status);
CREATE INDEX IF NOT EXISTS idx_activities_project ON activities(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_members_user ON project_members(user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);
CREATE INDEX IF NOT EXISTS idx_comments_issue ON comments(issue_id);
`;

/** 轻量迁移：旧库缺列时补齐（CREATE TABLE IF NOT EXISTS 不会改动已有表） */
function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(issues)').all().map((c) => c.name));
  const add = [
    ['labels', "TEXT NOT NULL DEFAULT '[]'"],
    ['link_url', 'TEXT'],
    ['ci_status', 'TEXT'],
    ['ci_url', 'TEXT'],
  ];
  for (const [name, ddl] of add) {
    if (!cols.has(name)) db.exec(`ALTER TABLE issues ADD COLUMN ${name} ${ddl}`);
  }
  const pcols = new Set(db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name));
  if (!pcols.has('webhook_secret')) db.exec('ALTER TABLE projects ADD COLUMN webhook_secret TEXT');
}

function openDb(file) {
  const dbFile = file || process.env.FLOWDESK_DB || path.join(__dirname, '..', 'data', 'flowdesk.db');
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  return { db, file: dbFile };
}

module.exports = { openDb };
