'use strict';

const { HttpError, badRequest, notFound, codes } = require('./errors');
const { now, trim, isInt } = require('./util');
const { projectForRead, assertWrite } = require('./auth');
const { notifyMentions, notify } = require('./handlers-notify');
const {
  STATE_KEYS, STATE_LABEL, TRANSITIONS, TYPE_KEYS, PRIORITY_KEYS, ALLOWED_CHILDREN,
} = require('./state');

/** 从文本中解析 @username，返回用户 id 数组（仅系统中存在的用户） */
function parseMentions(db, text) {
  const ids = [];
  for (const m of String(text || '').matchAll(/@([a-zA-Z0-9_]{2,32})/g)) {
    const u = db.prepare('SELECT id FROM users WHERE username = ?').get(m[1]);
    if (u && !ids.includes(u.id)) ids.push(u.id);
  }
  return ids;
}

const ISSUE_SELECT = `
  SELECT i.*, a.display_name AS assignee_name, a.username AS assignee_username,
         c.display_name AS creator_name
    FROM issues i
    LEFT JOIN users a ON a.id = i.assignee_id
    LEFT JOIN users c ON c.id = i.created_by
`;

function issueDto(row, children) {
  return {
    id: row.id,
    projectId: row.project_id,
    parentId: row.parent_id,
    key: row.key,
    title: row.title,
    type: row.issue_type,
    status: row.status,
    priority: row.priority,
    assigneeId: row.assignee_id,
    assignee: row.assignee_name || null,
    assigneeUsername: row.assignee_username || null,
    storyPoints: row.story_points,
    description: row.description,
    dueDate: row.due_date,
    createdBy: row.creator_name || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    linkUrl: row.link_url || null,
    ciStatus: row.ci_status || null,
    ciUrl: row.ci_url || null,
    labels: parseLabels(row.labels),
    children: children || [],
  };
}

function parseLabels(raw) {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

function addActivity(db, projectId, issueId, actorId, action, detail) {
  db.prepare('INSERT INTO activities (project_id, issue_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(projectId, issueId, actorId, action, detail, now());
}

function findIssueRow(db, id) {
  return db.prepare('SELECT * FROM issues WHERE id = ? AND deleted_at IS NULL').get(id);
}

function findIssueByKey(db, projectId, key) {
  return db.prepare('SELECT * FROM issues WHERE project_id = ? AND key = ? AND deleted_at IS NULL').get(projectId, key);
}

/** 供集成模块写入活动流（actor 为空表示系统触发） */
function addIssueActivity(db, projectId, issueId, actorId, action, detail) {
  addActivity(db, projectId, issueId, actorId, action, detail);
}

/** 生成下一个有序编号（每项目独立计数，取项目内最大编号 + 1） */
function nextKey(db, projectId, projectKey) {
  const rows = db.prepare('SELECT key FROM issues WHERE project_id = ?').all(projectId);
  let max = 0;
  for (const r of rows) {
    const m = /-(\d+)$/.exec(r.key);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${projectKey}-${max + 1}`;
}

function isDescendant(db, maybeChildId, ancestorId) {
  let cur = db.prepare('SELECT parent_id FROM issues WHERE id = ?').get(maybeChildId);
  while (cur && cur.parent_id != null) {
    if (cur.parent_id === ancestorId) return true;
    cur = db.prepare('SELECT parent_id FROM issues WHERE id = ?').get(cur.parent_id);
  }
  return false;
}

/** 层级校验（FR-4.2-1）：Epic → Story → Task/Subtask，Bug 可独立或挂在 Epic 下 */
function assertParentRule(db, projectId, parentId, type, selfId) {
  if (parentId == null || parentId === '') return null;
  if (!isInt(Number(parentId))) throw badRequest('parentId 不合法');
  const parent = findIssueRow(db, Number(parentId));
  if (!parent || parent.project_id !== projectId) throw notFound('父工作项不存在');
  if (selfId && (parent.id === selfId || isDescendant(db, parent.id, selfId))) {
    throw badRequest('不能将工作项挂到自己或自己的子项下');
  }
  const allowed = ALLOWED_CHILDREN[parent.issue_type] || [];
  if (!allowed.includes(type)) {
    throw new HttpError(400, codes.VALIDATION, `「${parent.issue_type}」下不能挂载「${type}」类型的工作项`);
  }
  return parent.id;
}

/** GET /v1/projects/:id/issues —— 分页 + 筛选（status/type/priority/assignee/q/parentId） */
function listIssues(db, user, projectId, query) {
  const { role } = projectForRead(db, projectId, user);
  const conds = ['i.project_id = ?', 'i.deleted_at IS NULL'];
  const args = [projectId];
  if (query.status) {
    const list = String(query.status).split(',').map((s) => s.trim()).filter(Boolean);
    const bad = list.filter((s) => !STATE_KEYS.includes(s));
    if (bad.length) throw badRequest(`未知状态：${bad.join('、')}`);
    conds.push(`i.status IN (${list.map(() => '?').join(',')})`);
    args.push(...list);
  }
  if (query.type) {
    const list = String(query.type).split(',');
    const bad = list.filter((s) => !TYPE_KEYS.includes(s));
    if (bad.length) throw badRequest(`未知类型：${bad.join('、')}`);
    conds.push(`i.issue_type IN (${list.map(() => '?').join(',')})`);
    args.push(...list);
  }
  if (query.priority) {
    const list = String(query.priority).split(',');
    const bad = list.filter((s) => !PRIORITY_KEYS.includes(s));
    if (bad.length) throw badRequest(`未知优先级：${bad.join('、')}`);
    conds.push(`i.priority IN (${list.map(() => '?').join(',')})`);
    args.push(...list);
  }
  if (query.assigneeId) {
    conds.push('i.assignee_id = ?');
    args.push(Number(query.assigneeId));
  }
  if (query.assignee) {
    conds.push('a.username = ?');
    args.push(String(query.assignee));
  }
  if (query.parentId === 'none') {
    conds.push('i.parent_id IS NULL');
  } else if (query.parentId) {
    conds.push('i.parent_id = ?');
    args.push(Number(query.parentId));
  }
  if (query.q) {
    const like = `%${String(query.q).replace(/[%_]/g, (c) => '\\' + c)}%`;
    conds.push("(i.title LIKE ? ESCAPE '\\' OR i.key LIKE ? ESCAPE '\\' OR IFNULL(i.description,'') LIKE ? ESCAPE '\\')");
    args.push(like, like, like);
  }
  const where = conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS n FROM issues i LEFT JOIN users a ON a.id = i.assignee_id WHERE ${where}`).get(...args).n;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(query.pageSize, 10) || 100));
  const rows = db.prepare(`${ISSUE_SELECT} WHERE ${where} ORDER BY i.id ASC LIMIT ? OFFSET ?`)
    .all(...args, pageSize, (page - 1) * pageSize);

  const out = rows.map((r) => issueDto(r));
  const ids = rows.map((r) => r.id);
  if (ids.length) {
    const kids = db.prepare(
      `${ISSUE_SELECT} WHERE i.deleted_at IS NULL AND i.parent_id IN (${ids.map(() => '?').join(',')}) ORDER BY i.id`,
    ).all(...ids);
    const byParent = new Map();
    for (const k of kids) {
      if (!byParent.has(k.parent_id)) byParent.set(k.parent_id, []);
      byParent.get(k.parent_id).push(issueDto(k));
    }
    for (const it of out) if (byParent.has(it.id)) it.children = byParent.get(it.id);
  }
  return { data: out, total, meta: { role, page, pageSize } };
}

/** GET /v1/projects/:id/report —— 周期时间与吞吐量（FR-4.6-2），简单版：按完成时间统计 */
function projectReport(db, user, projectId) {
  const { role } = projectForRead(db, projectId, user);
  const rows = db.prepare('SELECT * FROM issues WHERE project_id = ? AND deleted_at IS NULL').all(projectId);
  const byStatus = {};
  for (const s of STATE_KEYS) byStatus[s] = 0;
  let done = 0;
  let cycleSum = 0;
  let cycleCount = 0;
  const byType = {};
  for (const r of rows) {
    byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    byType[r.issue_type] = (byType[r.issue_type] || 0) + 1;
    if (r.status === 'done') {
      done++;
      // 周期时间：创建到完成（优先取活动流中的完成时间，退化到 updated_at）
      const act = db.prepare("SELECT created_at FROM activities WHERE issue_id = ? AND action = 'issue.status' AND detail LIKE '%已完成%' ORDER BY id DESC LIMIT 1").get(r.id);
      const endTs = act ? Date.parse(act.created_at) : Date.parse(r.updated_at);
      const startTs = Date.parse(r.created_at);
      if (Number.isFinite(endTs) && Number.isFinite(startTs) && endTs > startTs) {
        cycleSum += endTs - startTs;
        cycleCount++;
      }
    }
  }
  // 近 30 天每日完成数（吞吐量）
  const since = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  const throughputRows = db.prepare(
    `SELECT substr(ac.created_at, 1, 10) AS day, COUNT(*) AS n
       FROM activities ac JOIN issues i ON i.id = ac.issue_id
      WHERE ac.project_id = ? AND ac.action = 'issue.status' AND ac.detail LIKE '%已完成%' AND substr(ac.created_at, 1, 10) >= ?
      GROUP BY day ORDER BY day`,
  ).all(projectId, since);
  return {
    role,
    total: rows.length,
    byStatus,
    byType,
    doneCount: done,
    avgCycleHours: cycleCount ? Math.round((cycleSum / cycleCount) / 3600000 * 10) / 10 : null,
    throughput: throughputRows,
  };
}

/** POST /v1/issues */
function createIssue(db, user, body) {
  const projectId = Number(body.projectId);
  if (!isInt(projectId)) throw badRequest('projectId 必填');
  const { project, role } = projectForRead(db, projectId, user);
  assertWrite(role);

  const title = trim(body.title);
  if (!title) throw badRequest('标题不能为空');
  const type = TYPE_KEYS.includes(body.type) ? body.type : 'task';
  const priority = PRIORITY_KEYS.includes(body.priority) ? body.priority : 'mid';
  const status = STATE_KEYS.includes(body.status) ? body.status : 'todo';
  const points = Number(body.storyPoints) || 0;
  if (points < 0) throw badRequest('故事点不能为负数');
  let assigneeId = null;
  if (body.assigneeId != null && body.assigneeId !== '') {
    const u = db.prepare('SELECT id FROM users WHERE id = ?').get(Number(body.assigneeId));
    if (!u) throw badRequest('负责人不存在');
    const m = db.prepare('SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ?').get(projectId, u.id);
    if (!m) throw badRequest('负责人必须是项目成员');
    assigneeId = u.id;
  }
  const parentId = assertParentRule(db, projectId, body.parentId, type, null);

  const ts = now();
  const key = nextKey(db, projectId, project.key);
  const labels = sanitizeLabels(body.labels);
  const description = trim(body.description);
  const r = db.prepare(
    `INSERT INTO issues (project_id, parent_id, key, title, issue_type, status, priority, assignee_id, story_points, description, due_date, labels, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(projectId, parentId, key, title, type, status, priority, assigneeId, points, description, body.dueDate || null, JSON.stringify(labels), user.id, ts, ts);
  const id = Number(r.lastInsertRowid);
  addActivity(db, projectId, id, user.id, 'issue.create', `创建了${type === 'bug' ? '缺陷' : '工作项'} ${key}：${title}`);
  // 通知：负责人变更（指派给他人）+ 描述中的 @ 提及
  if (assigneeId && assigneeId !== user.id) {
    notify(db, {
      userId: assigneeId, actorId: user.id, projectId, issueId: id, kind: 'assigned',
      detail: `${user.display_name} 把 ${key}「${title}」指派给了你`,
    });
  }
  notifyMentions(db, {
    actorId: user.id, projectId, issueId: id, issueKey: key,
    mentions: parseMentions(db, description).filter((uid) => uid !== assigneeId), actorName: user.display_name,
  });
  return issueDto(db.prepare(`${ISSUE_SELECT} WHERE i.id = ?`).get(id));
}

function sanitizeLabels(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const v of raw) {
    const s = trim(v).slice(0, 20);
    if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 10);
}

/** GET /v1/issues/:id */
function getIssue(db, user, id) {
  const row = db.prepare(`${ISSUE_SELECT} WHERE i.id = ? AND i.deleted_at IS NULL`).get(id);
  if (!row) throw notFound('工作项不存在');
  projectForRead(db, row.project_id, user);
  const kids = db.prepare(`${ISSUE_SELECT} WHERE i.deleted_at IS NULL AND i.parent_id = ? ORDER BY i.id`).all(id);
  const dto = issueDto(row, kids.map((k) => issueDto(k)));
  if (row.parent_id) {
    const parent = db.prepare(`${ISSUE_SELECT} WHERE i.id = ?`).get(row.parent_id);
    if (parent) dto.parent = { id: parent.id, key: parent.key, title: parent.title, type: parent.issue_type, status: parent.status };
  }
  dto.activities = db.prepare(
    `SELECT ac.id, ac.action, ac.detail, ac.created_at AS createdAt, u.display_name AS actor
       FROM activities ac LEFT JOIN users u ON u.id = ac.actor_id
      WHERE ac.issue_id = ? ORDER BY ac.id DESC LIMIT 50`,
  ).all(id).reverse();
  dto.comments = db.prepare(
    `SELECT c.id, c.body, c.created_at AS createdAt, u.id AS authorId, u.display_name AS author, c.mentions
       FROM comments c JOIN users u ON u.id = c.author_id
      WHERE c.issue_id = ? ORDER BY c.id ASC`,
  ).all(id).map((c) => ({ ...c, mentions: JSON.parse(c.mentions || '[]') }));
  return dto;
}

/** PATCH /v1/issues/:id —— 普通字段更新 + 状态流转（状态机校验） */
function updateIssue(db, user, id, body) {
  const row = findIssueRow(db, id);
  if (!row) throw notFound('工作项不存在');
  const { role } = projectForRead(db, row.project_id, user);
  assertWrite(role);

  const ts = now();
  const changes = [];
  const next = { ...row };

  if (body.title !== undefined) {
    const t = trim(body.title);
    if (!t) throw badRequest('标题不能为空');
    next.title = t;
    if (t !== row.title) changes.push('标题');
  }
  if (body.type !== undefined) {
    if (!TYPE_KEYS.includes(body.type)) throw badRequest(`未知类型：${body.type}`);
    next.issue_type = body.type;
    if (body.type !== row.issue_type) changes.push('类型');
  }
  if (body.priority !== undefined) {
    if (!PRIORITY_KEYS.includes(body.priority)) throw badRequest(`未知优先级：${body.priority}`);
    next.priority = body.priority;
    if (body.priority !== row.priority) changes.push('优先级');
  }
  if (body.description !== undefined) {
    next.description = trim(body.description);
    if (next.description !== row.description) changes.push('描述');
  }
  if (body.labels !== undefined) {
    next.labels = JSON.stringify(sanitizeLabels(body.labels));
    if (next.labels !== (row.labels || '[]')) changes.push('标签');
  }
  if (body.dueDate !== undefined) {
    next.due_date = body.dueDate ? String(body.dueDate) : null;
    if (next.due_date !== row.due_date) changes.push('截止日');
  }
  if (body.storyPoints !== undefined) {
    const p = Number(body.storyPoints);
    if (!Number.isFinite(p) || p < 0) throw badRequest('故事点不合法');
    next.story_points = p;
    if (p !== row.story_points) changes.push('故事点');
  }
  if (body.assigneeId !== undefined) {
    if (body.assigneeId === null || body.assigneeId === '') {
      next.assignee_id = null;
    } else {
      const u = db.prepare('SELECT id FROM users WHERE id = ?').get(Number(body.assigneeId));
      if (!u) throw badRequest('负责人不存在');
      const member = db.prepare('SELECT 1 AS x FROM project_members WHERE project_id = ? AND user_id = ?').get(row.project_id, u.id);
      if (!member) throw badRequest('负责人必须是项目成员');
      next.assignee_id = u.id;
    }
    if (next.assignee_id !== row.assignee_id) changes.push('负责人');
  }
  if (body.parentId !== undefined) {
    next.parent_id = assertParentRule(db, row.project_id, body.parentId, next.issue_type, row.id);
    if (next.parent_id !== row.parent_id) changes.push('父工作项');
  }
  if (body.status !== undefined && body.status !== row.status) {
    if (!STATE_KEYS.includes(body.status)) throw badRequest(`未知状态：${body.status}`);
    const allowed = TRANSITIONS[row.status] || [];
    if (!allowed.includes(body.status)) {
      throw new HttpError(422, codes.STATE_INVALID, `状态机拦截：「${STATE_LABEL[row.status]}」不能直接流转到「${STATE_LABEL[body.status]}」`, {
        from: row.status, to: body.status, allowed,
      });
    }
    next.status = body.status;
  }

  db.prepare(
    `UPDATE issues SET title = ?, issue_type = ?, priority = ?, description = ?, due_date = ?, labels = ?,
       story_points = ?, assignee_id = ?, parent_id = ?, status = ?, updated_at = ? WHERE id = ?`,
  ).run(next.title, next.issue_type, next.priority, next.description, next.due_date, next.labels || row.labels || '[]',
    next.story_points, next.assignee_id, next.parent_id, next.status, ts, id);

  // 活动流留痕（FR-4.4-2：谁在何时改动了哪些字段）
  if (row.status !== next.status) {
    let verb = '移至';
    if (row.status === 'done') verb = '重新打开至';
    else if (row.status === 'review' && next.status === 'in_progress') verb = '打回至';
    addActivity(db, row.project_id, id, user.id, 'issue.status', `将 ${row.key} ${verb} ${STATE_LABEL[next.status]}`);
    changes.push('状态');
  }
  const fieldChanges = changes.filter((c) => c !== '状态');
  if (fieldChanges.length) {
    addActivity(db, row.project_id, id, user.id, 'issue.update', `更新了 ${row.key} 的${fieldChanges.join('、')}`);
  }

  // 通知：新负责人被指派；描述新增的 @ 提及
  const actorName = user.display_name || '有人';
  if (next.assignee_id && next.assignee_id !== row.assignee_id && next.assignee_id !== user.id) {
    notify(db, {
      userId: next.assignee_id, actorId: user.id, projectId: row.project_id, issueId: id, kind: 'assigned',
      detail: `${actorName} 把 ${row.key}「${next.title}」指派给了你`,
    });
  }
  if (row.status !== next.status && next.assignee_id && next.assignee_id !== user.id && next.assignee_id === row.assignee_id) {
    notify(db, {
      userId: next.assignee_id, actorId: user.id, projectId: row.project_id, issueId: id, kind: 'status',
      detail: `${actorName} 将 ${row.key} 移至「${STATE_LABEL[next.status]}」`,
    });
  }
  if (next.description !== row.description) {
    const before = new Set(parseMentions(db, row.description));
    const added = parseMentions(db, next.description).filter((uid) => !before.has(uid));
    notifyMentions(db, {
      actorId: user.id, projectId: row.project_id, issueId: id, issueKey: row.key,
      mentions: added, actorName,
    });
  }

  return issueDto(db.prepare(`${ISSUE_SELECT} WHERE i.id = ?`).get(id));
}

/** DELETE /v1/issues/:id —— 软删除 */
function deleteIssue(db, user, id) {
  const row = findIssueRow(db, id);
  if (!row) throw notFound('工作项不存在');
  const { role } = projectForRead(db, row.project_id, user);
  assertWrite(role);
  const ts = now();
  db.prepare('UPDATE issues SET deleted_at = ?, updated_at = ? WHERE id = ?').run(ts, ts, id);
  addActivity(db, row.project_id, id, user.id, 'issue.delete', `删除了 ${row.key}`);
  return { deleted: true, id };
}

/** GET /v1/projects/:id/activities */
function listActivities(db, user, projectId, query) {
  projectForRead(db, projectId, user);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  const rows = db.prepare(
    `SELECT ac.id, ac.action, ac.detail, ac.created_at AS createdAt, ac.issue_id AS issueId,
            u.display_name AS actor
       FROM activities ac LEFT JOIN users u ON u.id = ac.actor_id
      WHERE ac.project_id = ? ORDER BY ac.id DESC LIMIT ?`,
  ).all(projectId, limit);
  return rows;
}

/** 评论（FR-4.4-1）：POST /v1/issues/:id/comments */
function addComment(db, user, issueId, body) {
  const issue = findIssueRow(db, issueId);
  if (!issue) throw notFound('工作项不存在');
  const { role } = projectForRead(db, issue.project_id, user);
  assertWrite(role);
  const text = trim(body.body);
  if (!text) throw badRequest('评论内容不能为空');
  // 提及来源：请求体 mentions（用户 id 数组）与正文中的 @username 合并去重
  const given = Array.isArray(body.mentions) ? body.mentions.map(Number).filter((n) => Number.isInteger(n)) : [];
  const mentions = [...new Set([...given, ...parseMentions(db, text)])];
  const ts = now();
  const r = db.prepare('INSERT INTO comments (issue_id, author_id, body, mentions, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(issueId, user.id, text, JSON.stringify(mentions), ts);
  const commentId = Number(r.lastInsertRowid);
  addActivity(db, issue.project_id, issueId, user.id, 'comment.add', `评论了 ${issue.key}`);
  notifyMentions(db, {
    actorId: user.id, projectId: issue.project_id, issueId, issueKey: issue.key,
    mentions, actorName: user.display_name,
  });
  const row = db.prepare(
    `SELECT c.id, c.body, c.created_at AS createdAt, u.id AS authorId, u.display_name AS author, c.mentions
       FROM comments c JOIN users u ON u.id = c.author_id WHERE c.id = ?`,
  ).get(commentId);
  return { ...row, mentions };
}

/** DELETE /v1/issues/:id/comments/:cid —— 本人或项目管理员可删评论 */
function deleteComment(db, user, issueId, cid) {
  const issue = findIssueRow(db, issueId);
  if (!issue) throw notFound('工作项不存在');
  const { role } = projectForRead(db, issue.project_id, user);
  const row = db.prepare('SELECT * FROM comments WHERE id = ? AND issue_id = ?').get(cid, issueId);
  if (!row) throw notFound('评论不存在');
  if (row.author_id !== user.id && role !== 'admin') {
    throw new HttpError(403, 40300, '只能删除自己的评论');
  }
  db.prepare('DELETE FROM comments WHERE id = ?').run(cid);
  addActivity(db, issue.project_id, issueId, user.id, 'comment.delete', `删除了 ${issue.key} 的一条评论`);
  return { deleted: true, id: cid };
}

/** POST /v1/issues/batch —— 批量更新（FR-4.2-6）：对一组工作项应用同一次字段变更 */
function batchUpdate(db, user, body) {
  const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter((n) => Number.isInteger(n)) : [];
  if (!ids.length) throw badRequest('请至少选择一个工作项');
  if (ids.length > 200) throw badRequest('一次最多批量更新 200 个工作项');
  const patch = body.patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw badRequest('patch 必填');
  const allowedKeys = ['status', 'priority', 'assigneeId', 'type'];
  const keys = Object.keys(patch);
  if (!keys.length) throw badRequest('patch 不能为空');
  const unknown = keys.filter((k) => !allowedKeys.includes(k));
  if (unknown.length) throw badRequest(`不支持批量修改字段：${unknown.join('、')}`);

  // 逐项复用 updateIssue，保持状态机与权限校验一致；单项失败记录原因不中断
  const succeeded = [];
  const failed = [];
  let firstErr = null;
  for (const id of ids) {
    try {
      updateIssue(db, user, id, patch);
      succeeded.push(id);
    } catch (err) {
      if (!firstErr) firstErr = err;
      failed.push({ id, code: err.code || 50000, message: err.message || '更新失败' });
    }
  }
  // 全部失败且是权限 / 资源不存在类错误时，直接抛出（保持 HTTP 语义）
  if (!succeeded.length && firstErr && (firstErr.status === 403 || firstErr.status === 404)) throw firstErr;
  return { total: ids.length, succeeded, failed };
}

module.exports = {
  listIssues, createIssue, getIssue, updateIssue, deleteIssue, listActivities, addComment, deleteComment, batchUpdate,
  projectReport, findIssueByKey, addIssueActivity,
};
