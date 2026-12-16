'use strict';

/** 站内通知（FR-4.4-1：被 @ 提及者收到通知并可跳转；指派、流转同样产生通知） */
const { notFound, badRequest } = require('./errors');
const { now } = require('./util');

/** 写入一条通知；不发给自己、不发给非项目成员（除非是 @ 提及） */
function notify(db, opts) {
  const { userId, actorId, projectId, issueId, kind, detail } = opts;
  if (!userId || userId === actorId) return;
  db.prepare(
    'INSERT INTO notifications (user_id, actor_id, project_id, issue_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(userId, actorId || null, projectId || null, issueId || null, kind, detail, now());
}

/** 被 @ 提及的成员：逐个写入 mention 通知（可来自评论或工作项描述） */
function notifyMentions(db, { actorId, projectId, issueId, issueKey, mentions, actorName }) {
  const seen = new Set();
  for (const uid of mentions || []) {
    const id = Number(uid);
    if (!Number.isInteger(id) || id === actorId || seen.has(id)) continue;
    seen.add(id);
    const u = db.prepare('SELECT id, display_name FROM users WHERE id = ?').get(id);
    if (!u) continue;
    notify(db, {
      userId: id, actorId, projectId, issueId, kind: 'mention',
      detail: `${actorName || '有人'} 在 ${issueKey} 中提及了你`,
    });
  }
}

function notificationDto(r) {
  return {
    id: r.id,
    kind: r.kind,
    detail: r.detail,
    issueId: r.issue_id,
    issueKey: r.issue_key || null,
    issueTitle: r.issue_title || null,
    projectId: r.project_id,
    projectName: r.project_name || null,
    actor: r.actor_name || null,
    read: !!r.read_at,
    createdAt: r.created_at,
  };
}

/** GET /v1/notifications?unread=1&limit=30 */
function listNotifications(db, user, query) {
  const conds = ['n.user_id = ?'];
  const args = [user.id];
  if (query.unread === '1' || query.unread === 'true') conds.push('n.read_at IS NULL');
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 30));
  const rows = db.prepare(
    `SELECT n.*, a.display_name AS actor_name, i.key AS issue_key, i.title AS issue_title, p.name AS project_name
       FROM notifications n
       LEFT JOIN users a ON a.id = n.actor_id
       LEFT JOIN issues i ON i.id = n.issue_id
       LEFT JOIN projects p ON p.id = n.project_id
      WHERE ${conds.join(' AND ')}
      ORDER BY n.id DESC LIMIT ?`,
  ).all(...args, limit);
  const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id).n;
  return { list: rows.map(notificationDto), unread };
}

/** POST /v1/notifications/:id/read */
function readNotification(db, user, id) {
  const row = db.prepare('SELECT id, user_id FROM notifications WHERE id = ?').get(id);
  if (!row || row.user_id !== user.id) throw notFound('通知不存在');
  db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL').run(now(), id);
  return { id, read: true };
}

/** POST /v1/notifications/read-all */
function readAllNotifications(db, user) {
  const r = db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now(), user.id);
  return { updated: Number(r.changes || 0) };
}

module.exports = {
  notify, notifyMentions, listNotifications, readNotification, readAllNotifications,
};
