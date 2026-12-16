'use strict';

/**
 * 集成（FR-4.8-1 / FR-4.8-2，V1.1 延伸能力）：
 * - POST /v1/integrations/github：接收 GitHub Webhook（push / pull_request / check_run）
 *   提交信息或 PR 标题/正文中按约定格式（#CRM-12 或 CRM-12）关联工作项，回写链接与 CI 状态。
 * - POST /v1/integrations/webhook：通用 CI Webhook，按 key 回写 ci_status。
 * 两个入口均由管理员在项目设置中配置，并共享一个可选密钥（项目字段 webhook_secret）。
 */
const { HttpError, badRequest, notFound, codes } = require('./errors');
const { now, trim } = require('./util');
const { findIssueByKey, addIssueActivity } = require('./handlers-issues');

const CI_PASS = ['success', 'passed', 'pass', 'green', 'ok'];
const CI_FAIL = ['failure', 'failed', 'fail', 'error', 'red', 'cancelled', 'canceled'];

function normalizeCi(conclusion) {
  const s = String(conclusion || '').toLowerCase();
  if (CI_PASS.includes(s)) return 'success';
  if (CI_FAIL.includes(s)) return 'failure';
  if (s === 'pending' || s === 'in_progress' || s === 'queued' || s === 'waiting') return 'pending';
  return null;
}

/** 从一段文本中解析关联的工作项 key（约定：#KEY-数字 或 裸 KEY-数字，不区分大小写） */
function parseKeys(db, projectKey, text) {
  const re = new RegExp(`(?:^|[^A-Za-z0-9])(${projectKey}-\\d+)`, 'gi');
  const found = new Set();
  for (const m of String(text || '').matchAll(re)) found.add(m[1].toUpperCase());
  return [...found];
}

function applyLink(db, projectId, keys, { linkUrl, ciStatus, ciUrl, detail }) {
  const matched = [];
  const missed = [];
  const ts = now();
  for (const key of keys) {
    const issue = findIssueByKey(db, projectId, key);
    if (!issue) { missed.push(key); continue; }
    const patches = [];
    const args = [];
    if (linkUrl) { patches.push('link_url = ?'); args.push(linkUrl); }
    if (ciStatus) { patches.push('ci_status = ?'); args.push(ciStatus); }
    if (ciUrl) { patches.push('ci_url = ?'); args.push(ciUrl); }
    if (!patches.length) continue;
    args.push(ts, issue.id);
    db.prepare(`UPDATE issues SET ${patches.join(', ')}, updated_at = ? WHERE id = ?`).run(...args);
    addIssueActivity(db, projectId, issue.id, null, 'integration', `${detail}（${key}）`);
    matched.push({ id: issue.id, key: issue.key });
  }
  return { matched, missed };
}

/** POST /v1/integrations/github —— GitHub Webhook 载荷 */
function githubWebhook(db, projectId, headers, body) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) throw notFound('项目不存在');
  const secret = project.webhook_secret || '';
  if (secret && String(headers['x-flowdesk-token'] || '') !== secret) {
    throw new HttpError(401, 40100, 'Webhook 密钥不正确');
  }
  const event = String(headers['x-github-event'] || body.event || '').toLowerCase();
  const payload = body.payload && typeof body.payload === 'object' ? body.payload : body;

  if (event === 'ping') return { ok: true, event, matched: [], missed: [] };

  if (event === 'push') {
    const commits = Array.isArray(payload.commits) ? payload.commits : [];
    const ref = payload.ref || '';
    const repo = payload.repository && payload.repository.html_url ? payload.repository.html_url : '';
    const commitKeys = new Set();
    for (const c of commits) for (const k of parseKeys(db, project.key, `${c.message || ''}`)) commitKeys.add(k);
    const linkUrl = payload.compare || (commits[0] && commits[0].url) || repo || null;
    const detail = `关联提交 ${commits[0] && commits[0].id ? String(commits[0].id).slice(0, 7) : '更新'}${ref ? `（${ref.replace('refs/heads/', '')}）` : ''}`;
    const { matched, missed } = applyLink(db, projectId, [...commitKeys], { linkUrl, detail });
    return { ok: true, event, ref, matched, missed };
  }

  if (event === 'pull_request') {
    const pr = payload.pull_request || {};
    const keys = parseKeys(db, project.key, `${pr.title || ''} ${pr.body || ''} ${payload.head_commit ? payload.head_commit.message || '' : ''}`);
    const detail = `关联 PR #${payload.number || pr.number || ''}：${pr.title || ''}`.trim();
    const { matched, missed } = applyLink(db, projectId, keys, { linkUrl: pr.html_url || null, detail });
    return { ok: true, event, action: payload.action || null, matched, missed };
  }

  if (event === 'check_run' || event === 'check_suite') {
    const cr = payload.check_run || payload.check_suite || {};
    const conclusion = normalizeCi(cr.conclusion || cr.status || payload.state);
    const prs = Array.isArray(cr.pull_requests) ? cr.pull_requests : [];
    const pr = prs[0] || null;
    const head = cr.head_commit || {};
    const subject = `${pr ? `${pr.url || ''}` : ''} ${cr.name || ''} ${head.message || ''} ${payload.ref || ''}`;
    const keys = parseKeys(db, project.key, subject);
    const detail = conclusion === 'failure' ? `CI 构建失败：${cr.name || 'check'}` : `CI 状态更新：${cr.name || 'check'} → ${conclusion || 'unknown'}`;
    const { matched, missed } = applyLink(db, projectId, keys, {
      ciStatus: conclusion,
      ciUrl: cr.details_url || cr.html_url || payload.target_url || null,
      detail,
    });
    return { ok: true, event, ciStatus: conclusion, matched, missed };
  }

  if (event === 'status') {
    const conclusion = normalizeCi(payload.state);
    const keys = parseKeys(db, project.key, `${payload.description || ''} ${payload.context || ''}`);
    const { matched, missed } = applyLink(db, projectId, keys, {
      ciStatus: conclusion, ciUrl: payload.target_url || null, detail: `CI 状态：${payload.context || 'status'} → ${payload.state || ''}`,
    });
    return { ok: true, event, ciStatus: conclusion, matched, missed };
  }

  return { ok: true, event, ignored: true, matched: [], missed: [] };
}

/**
 * POST /v1/integrations/webhook —— 通用 CI Webhook
 * 请求体：{ "keys": ["CRM-12"], "status": "success|failure|pending", "url": "可选构建链接", "note": "可选说明" }
 * 兼容 keys 为逗号分隔字符串或文本（从 text 中解析 key）。
 */
function genericWebhook(db, projectId, headers, body) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) throw notFound('项目不存在');
  const secret = project.webhook_secret || '';
  const token = String(headers['x-flowdesk-token'] || body.token || '');
  if (secret && token !== secret) throw new HttpError(401, 40100, 'Webhook 密钥不正确');

  const ciStatus = normalizeCi(body.status || body.state);
  if (!ciStatus) throw badRequest('status 必填：success / failure / pending');
  let keys = [];
  if (Array.isArray(body.keys)) keys = body.keys.map((k) => String(k).trim().toUpperCase()).filter(Boolean);
  else if (typeof body.keys === 'string') keys = body.keys.split(',').map((k) => k.trim().toUpperCase()).filter(Boolean);
  if (body.text) for (const k of parseKeys(db, project.key, body.text)) if (!keys.includes(k)) keys.push(k);
  if (!keys.length) throw badRequest('keys 必填：需要回写的工作项编号，如 ["CRM-12"]');

  const note = body.note ? `（${trim(body.note)}）` : '';
  const label = ciStatus === 'success' ? 'CI 构建通过' : ciStatus === 'failure' ? 'CI 构建失败' : 'CI 构建中';
  const { matched, missed } = applyLink(db, projectId, keys, {
    ciStatus, ciUrl: body.url || null, detail: `${label}${note}`,
  });
  return { ok: true, ciStatus, matched, missed };
}

module.exports = { githubWebhook, genericWebhook, parseKeys, normalizeCi };
