'use strict';

const { badRequest, unauthorized } = require('./errors');
const { hashPassword, verifyPassword, token } = require('./crypto');
const { now, trim } = require('./util');
const { publicUser } = require('./auth');

/** POST /v1/auth/login —— 返回 Bearer token，同时写 HttpOnly Cookie */
function login(db, req, res, body) {
  const username = trim(body.username);
  const password = String(body.password || '');
  if (!username || !password) throw badRequest('请输入用户名与密码');
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !verifyPassword(password, user.password_hash)) throw unauthorized('用户名或密码错误');
  const t = token();
  db.prepare('INSERT INTO tokens (token, user_id, created_at) VALUES (?, ?, ?)').run(t, user.id, now());
  res.setHeader('Set-Cookie', `flowdesk_token=${encodeURIComponent(t)}; Path=/; HttpOnly; SameSite=Lax`);
  return { token: t, user: publicUser(user) };
}

/** POST /v1/auth/logout */
function logout(db, req, res) {
  const auth = req.headers.authorization || '';
  const m = /^Bearer\s+(\S+)$/i.exec(auth);
  const cookies = require('./http').parseCookies(req);
  const t = m ? m[1] : cookies.flowdesk_token || null;
  if (t) db.prepare('DELETE FROM tokens WHERE token = ?').run(t);
  res.setHeader('Set-Cookie', 'flowdesk_token=; Path=/; HttpOnly; Max-Age=0');
  return { loggedOut: true };
}

/** GET /v1/auth/me */
function me(db, req, res, user) {
  return { user: publicUser(user) };
}

/** GET /v1/users —— 成员管理 / 负责人下拉使用 */
function listUsers(db) {
  const rows = db.prepare('SELECT id, username, display_name, is_admin FROM users ORDER BY id').all();
  return rows.map(publicUser);
}

module.exports = { login, logout, me, listUsers, hashPassword };
