'use strict';

const { HttpError, badRequest, notFound, conflict, codes } = require('./errors');
const { now, trim } = require('./util');
const { projectForRead, assertAdmin, assertWrite } = require('./auth');
const { ROLES } = require('./state');

const KEY_RE = /^[A-Z][A-Z0-9]{1,7}$/;

function projectDto(row, role) {
  return {
    id: row.id,
    name: row.name,
    key: row.key,
    description: row.description,
    visibility: row.visibility,
    role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 项目级 Webhook 密钥：仅管理员可见；首次读取时自动生成并持久化 */
function webhookSecret(db, projectId) {
  const p = db.prepare('SELECT id, webhook_secret FROM projects WHERE id = ?').get(projectId);
  if (!p) throw notFound('项目不存在');
  if (p.webhook_secret) return p.webhook_secret;
  const { token } = require('./crypto');
  const secret = token();
  db.prepare('UPDATE projects SET webhook_secret = ? WHERE id = ?').run(secret, projectId);
  return secret;
}

/** POST /v1/projects/:id/webhook-secret —— 重置密钥（使旧密钥失效） */
function resetWebhookSecret(db, user, id) {
  const { role } = projectForRead(db, id, user);
  assertAdmin(role);
  const { token } = require('./crypto');
  const secret = token();
  db.prepare('UPDATE projects SET webhook_secret = ? WHERE id = ?').run(secret, id);
  return { secret };
}

/** GET /v1/projects/:id/integration —— 集成设置信息（管理员）：密钥 + Webhook 地址 */
function getIntegration(db, user, id, origin) {
  const { project, role } = projectForRead(db, id, user);
  assertAdmin(role);
  const secret = webhookSecret(db, id);
  const base = origin || 'http://127.0.0.1:3000';
  return {
    projectKey: project.key,
    secret,
    githubUrl: `${base}/v1/integrations/github/${id}`,
    webhookUrl: `${base}/v1/integrations/webhook/${id}`,
    keyFormat: `#${project.key}-<编号>`,
  };
}

/** GET /v1/projects —— 我参与的项目 + 公开项目 */
function listProjects(db, user) {
  const rows = db.prepare(
    `SELECT p.*, m.role
       FROM projects p
       LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ?
      WHERE m.user_id IS NOT NULL OR p.visibility = 'public'
      ORDER BY p.id`,
  ).all(user.id);
  return rows.map((r) => projectDto(r, r.role || 'guest'));
}

/** POST /v1/projects —— 创建项目（创建者为项目管理员） */
function createProject(db, user, body) {
  const name = trim(body.name);
  const key = trim(body.key).toUpperCase();
  const description = trim(body.description);
  const visibility = body.visibility === 'public' ? 'public' : 'private';
  if (!name) throw badRequest('项目名称不能为空');
  if (!KEY_RE.test(key)) throw new HttpError(400, codes.VALIDATION, '项目标识键需为 2–8 位大写字母或数字，且以字母开头');
  if (db.prepare('SELECT id FROM projects WHERE key = ?').get(key)) {
    throw new HttpError(409, codes.KEY_EXISTS, '项目标识键已存在');
  }
  const ts = now();
  let workspace = db.prepare('SELECT id FROM workspaces ORDER BY id LIMIT 1').get();
  if (!workspace) {
    const w = db.prepare('INSERT INTO workspaces (name, created_at) VALUES (?, ?)').run('默认工作区', ts);
    workspace = { id: Number(w.lastInsertRowid) };
  }
  const r = db.prepare(
    'INSERT INTO projects (workspace_id, name, key, description, visibility, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(workspace.id, name, key, description, visibility, user.id, ts, ts);
  const id = Number(r.lastInsertRowid);
  db.prepare('INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(id, user.id, 'admin', ts);
  db.prepare('INSERT INTO activities (project_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, user.id, 'project.create', `创建了项目「${name}」`, ts);
  return projectDto(db.prepare('SELECT * FROM projects WHERE id = ?').get(id), 'admin');
}

/** GET /v1/projects/:id */
function getProject(db, user, id) {
  const { project, role } = projectForRead(db, id, user);
  return projectDto(project, role);
}

/** PATCH /v1/projects/:id —— 管理员或成员可改名称/描述/可见性 */
function updateProject(db, user, id, body) {
  const { project, role } = projectForRead(db, id, user);
  assertWrite(role);
  const name = body.name !== undefined ? trim(body.name) : project.name;
  const description = body.description !== undefined ? trim(body.description) : project.description;
  const visibility = body.visibility !== undefined ? (body.visibility === 'public' ? 'public' : 'private') : project.visibility;
  if (!name) throw badRequest('项目名称不能为空');
  db.prepare('UPDATE projects SET name = ?, description = ?, visibility = ?, updated_at = ? WHERE id = ?')
    .run(name, description, visibility, now(), id);
  return projectDto(db.prepare('SELECT * FROM projects WHERE id = ?').get(id), role);
}

function listMembers(db, user, id) {
  const { role } = projectForRead(db, id, user);
  const rows = db.prepare(
    `SELECT u.id, u.username, u.display_name, u.is_admin, m.role, m.joined_at
       FROM project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ? ORDER BY m.joined_at, u.id`,
  ).all(id);
  const list = rows.map((r) => ({
    userId: r.id, username: r.username, displayName: r.display_name, isAdmin: !!r.is_admin,
    role: r.role, joinedAt: r.joined_at,
  }));
  return { members: list, myRole: role };
}

/** POST /v1/projects/:id/members —— 管理员添加成员 */
function addMember(db, user, id, body) {
  const { role } = projectForRead(db, id, user);
  assertAdmin(role);
  const roleValue = ROLES.includes(body.role) ? body.role : 'member';
  let target = null;
  if (body.userId) target = db.prepare('SELECT id FROM users WHERE id = ?').get(Number(body.userId));
  else if (body.username) target = db.prepare('SELECT id FROM users WHERE username = ?').get(trim(body.username));
  if (!target) throw notFound('用户不存在');
  const exists = db.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?').get(id, target.id);
  if (exists) throw conflict('该用户已是项目成员');
  const ts = now();
  db.prepare('INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(id, target.id, roleValue, ts);
  const u = db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(target.id);
  db.prepare('INSERT INTO activities (project_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, user.id, 'member.add', `将 ${u.display_name} 加入项目（${roleValue}）`, ts);
  return { userId: target.id, username: u.username, displayName: u.display_name, role: roleValue };
}

/** PATCH /v1/projects/:id/members/:userId —— 管理员调整角色 */
function updateMember(db, user, id, targetUserId, body) {
  const { role } = projectForRead(db, id, user);
  assertAdmin(role);
  if (!ROLES.includes(body.role)) throw badRequest('角色只能是 admin / member / guest');
  const cur = db.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?').get(id, targetUserId);
  if (!cur) throw notFound('成员不存在');
  if (cur.role === 'admin' && body.role !== 'admin') {
    const admins = db.prepare("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND role = 'admin'").get(id).n;
    if (admins <= 1) throw conflict('项目至少保留一名管理员');
  }
  db.prepare('UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?').run(body.role, id, targetUserId);
  const u = db.prepare('SELECT display_name FROM users WHERE id = ?').get(targetUserId);
  db.prepare('INSERT INTO activities (project_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, user.id, 'member.role', `将 ${u ? u.display_name : '成员'} 的角色调整为 ${body.role}`, now());
  return { userId: targetUserId, role: body.role };
}

/** DELETE /v1/projects/:id/members/:userId —— 管理员移除成员（不能移除自己） */
function removeMember(db, user, id, targetUserId) {
  const { role } = projectForRead(db, id, user);
  assertAdmin(role);
  if (targetUserId === user.id) throw badRequest('不能移除自己');
  const cur = db.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?').get(id, targetUserId);
  if (!cur) throw notFound('成员不存在');
  if (cur.role === 'admin') {
    const admins = db.prepare("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND role = 'admin'").get(id).n;
    if (admins <= 1) throw conflict('项目至少保留一名管理员');
  }
  db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(id, targetUserId);
  const u = db.prepare('SELECT display_name FROM users WHERE id = ?').get(targetUserId);
  db.prepare('INSERT INTO activities (project_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, user.id, 'member.remove', `移除了成员 ${u ? u.display_name : ''}`, now());
  return { removed: true };
}

/** DELETE /v1/projects/:id —— 仅项目管理员；级联删除项目及其成员/工作项/评论/活动 */
function deleteProject(db, user, id) {
  const { role } = projectForRead(db, id, user);
  assertAdmin(role);
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  return { deleted: true, id };
}

module.exports = {
  listProjects, createProject, getProject, updateProject, deleteProject,
  listMembers, addMember, updateMember, removeMember,
  webhookSecret, resetWebhookSecret, getIntegration,
};
