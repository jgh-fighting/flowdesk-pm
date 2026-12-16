'use strict';

/** 认证与项目权限：Bearer Token 或 Cookie(flowdesk_token) */
const { parseCookies, fail } = require('./http');
const { canRead, canWrite, canAdmin } = require('./state');
const { forbidden, notFound } = require('./errors');

function resolveUser(db, req) {
  let token = null;
  const auth = req.headers.authorization || '';
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  if (m) token = m[1];
  if (!token) token = parseCookies(req).flowdesk_token || null;
  if (!token) return null;
  const row = db.prepare(
    `SELECT u.id, u.username, u.display_name, u.is_admin
       FROM tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token = ?`,
  ).get(token);
  return row || null;
}

function requireUser(db, req, res) {
  const user = resolveUser(db, req);
  if (!user) {
    fail(res, 401, 40100, '未登录或登录已失效');
    return null;
  }
  return user;
}

function publicUser(u) {
  return { id: u.id, username: u.username, displayName: u.display_name, isAdmin: !!u.is_admin };
}

/** 取项目成员角色；非成员按项目可见性判断 */
function roleOf(db, projectId, userId) {
  const row = db.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?').get(projectId, userId);
  if (row) return row.role;
  const p = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
  if (!p) return null;
  return null;
}

/** 读取项目并校验读权限；找不到或无权统一 404（不泄露资源是否存在，PRD 8.2） */
function projectForRead(db, projectId, user) {
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!p) throw notFound('项目不存在');
  const role = roleOf(db, projectId, user.id);
  if (!role) {
    // 非成员：public 项目可读，private 返回 404
    if (p.visibility === 'public') return { project: p, role: 'guest' };
    throw notFound('项目不存在');
  }
  if (!canRead(role)) throw forbidden('无权访问该项目');
  return { project: p, role };
}

function assertWrite(role) {
  if (!canWrite(role)) throw forbidden('访客为只读权限，不能执行此操作');
}

function assertAdmin(role) {
  if (!canAdmin(role)) throw forbidden('仅项目管理员可执行此操作');
}

module.exports = { resolveUser, requireUser, publicUser, roleOf, projectForRead, assertWrite, assertAdmin };
