'use strict';

const path = require('node:path');
const { openDb } = require('./db');
const { seed } = require('./seed');
const { ok, fail, sendJson, readJson, parseQuery, serveStatic } = require('./http');
const { HttpError } = require('./errors');
const { now } = require('./util');
const { resolveUser } = require('./auth');
const auth = require('./handlers-auth');
const projects = require('./handlers-projects');
const issues = require('./handlers-issues');
const notify = require('./handlers-notify');
const integrations = require('./handlers-integrations');
const state = require('./state');

function createApp(opts = {}) {
  const dbFile = opts.dbFile || process.env.FLOWDESK_DB || path.join(__dirname, '..', 'data', 'flowdesk.db');
  const webRoot = opts.webRoot || path.join(__dirname, '..', '..', 'web');
  const { db } = openDb(dbFile);

  // 空库自动播种（便于本地首次启动）；测试传 opts.seed = false
  if (opts.seed !== false) {
    const n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    if (n === 0) seed(db);
  }

  /**
   * 写操作统一包装：幂等键缓存 + 统一响应包装
   * handler 返回数据对象 → { code: 0, data }；
   * 返回 { data, total, meta } 时透传 total/meta（如分页列表）
   */
  function execute(handler, ctx, idemKey) {
    let result;
    const run = () => handler(ctx);
    if (idemKey && ctx.user) {
      const cachePath = ctx.pathname;
      const hit = db.prepare(
        'SELECT response FROM idempotency_keys WHERE key = ? AND user_id = ? AND method = ? AND path = ?',
      ).get(idemKey, ctx.user.id, ctx.req.method, cachePath);
      if (hit) {
        const cached = JSON.parse(hit.response);
        ctx.res.setHeader('X-Idempotent-Replay', 'true');
        sendJson(ctx.res, 200, cached);
        return;
      }
      result = run();
      const payload = JSON.stringify({ code: 0, data: result });
      db.prepare(
        'INSERT OR REPLACE INTO idempotency_keys (key, user_id, method, path, response, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(idemKey, ctx.user.id, ctx.req.method, cachePath, payload, now());
      sendJson(ctx.res, 200, { code: 0, data: result });
      return;
    }
    result = run();
    if (result !== undefined) ok(ctx.res, result);
  }

  /**
   * 服务端定义的路由表：每条只有方法、路径与处理函数
   * 处理函数的 ctx = { db, req, res, user, body, query, m, pathname }
   */
  const routes = [
    // 认证
    { method: 'POST', re: /^\/v1\/auth\/login$/, auth: false, h: (c) => auth.login(c.db, c.req, c.res, c.body) },
    { method: 'POST', re: /^\/v1\/auth\/logout$/, auth: false, h: (c) => auth.logout(c.db, c.req, c.res) },
    { method: 'GET', re: /^\/v1\/auth\/me$/, h: (c) => auth.me(c.db, c.req, c.res, c.user) },
    { method: 'GET', re: /^\/v1\/users$/, h: (c) => auth.listUsers(c.db) },

    // 项目与成员
    { method: 'GET', re: /^\/v1\/projects$/, h: (c) => projects.listProjects(c.db, c.user) },
    { method: 'POST', re: /^\/v1\/projects$/, idem: true, h: (c) => projects.createProject(c.db, c.user, c.body) },
    { method: 'GET', re: /^\/v1\/projects\/(\d+)$/, h: (c) => projects.getProject(c.db, c.user, Number(c.m[1])) },
    { method: 'PATCH', re: /^\/v1\/projects\/(\d+)$/, h: (c) => projects.updateProject(c.db, c.user, Number(c.m[1]), c.body) },
    { method: 'DELETE', re: /^\/v1\/projects\/(\d+)$/, h: (c) => projects.deleteProject(c.db, c.user, Number(c.m[1])) },
    { method: 'GET', re: /^\/v1\/projects\/(\d+)\/report$/, h: (c) => issues.projectReport(c.db, c.user, Number(c.m[1])) },
    { method: 'GET', re: /^\/v1\/projects\/(\d+)\/integration$/, h: (c) => projects.getIntegration(c.db, c.user, Number(c.m[1]), `http://${c.req.headers.host || '127.0.0.1:3000'}`) },
    { method: 'POST', re: /^\/v1\/projects\/(\d+)\/integration\/reset$/, h: (c) => projects.resetWebhookSecret(c.db, c.user, Number(c.m[1])) },
    { method: 'GET', re: /^\/v1\/projects\/(\d+)\/members$/, h: (c) => projects.listMembers(c.db, c.user, Number(c.m[1])) },
    { method: 'POST', re: /^\/v1\/projects\/(\d+)\/members$/, h: (c) => projects.addMember(c.db, c.user, Number(c.m[1]), c.body) },
    { method: 'PATCH', re: /^\/v1\/projects\/(\d+)\/members\/(\d+)$/, h: (c) => projects.updateMember(c.db, c.user, Number(c.m[1]), Number(c.m[2]), c.body) },
    { method: 'DELETE', re: /^\/v1\/projects\/(\d+)\/members\/(\d+)$/, h: (c) => projects.removeMember(c.db, c.user, Number(c.m[1]), Number(c.m[2])) },

    // 工作项
    {
      method: 'GET', re: /^\/v1\/projects\/(\d+)\/issues$/,
      list: true,
      h: (c) => {
        const r = issues.listIssues(c.db, c.user, Number(c.m[1]), c.query);
        ok(c.res, r.data, r.total, r.meta);
      },
    },
    { method: 'POST', re: /^\/v1\/issues$/, idem: true, h: (c) => issues.createIssue(c.db, c.user, c.body) },
    { method: 'POST', re: /^\/v1\/issues\/batch$/, h: (c) => issues.batchUpdate(c.db, c.user, c.body) },
    { method: 'GET', re: /^\/v1\/issues\/(\d+)$/, h: (c) => issues.getIssue(c.db, c.user, Number(c.m[1])) },
    { method: 'PATCH', re: /^\/v1\/issues\/(\d+)$/, h: (c) => issues.updateIssue(c.db, c.user, Number(c.m[1]), c.body) },
    { method: 'DELETE', re: /^\/v1\/issues\/(\d+)$/, h: (c) => issues.deleteIssue(c.db, c.user, Number(c.m[1])) },
    { method: 'POST', re: /^\/v1\/issues\/(\d+)\/comments$/, h: (c) => issues.addComment(c.db, c.user, Number(c.m[1]), c.body) },
    { method: 'DELETE', re: /^\/v1\/issues\/(\d+)\/comments\/(\d+)$/, h: (c) => issues.deleteComment(c.db, c.user, Number(c.m[1]), Number(c.m[2])) },

    // 通知
    { method: 'GET', re: /^\/v1\/notifications$/, h: (c) => notify.listNotifications(c.db, c.user, c.query) },
    { method: 'POST', re: /^\/v1\/notifications\/read-all$/, h: (c) => notify.readAllNotifications(c.db, c.user) },
    { method: 'POST', re: /^\/v1\/notifications\/(\d+)\/read$/, h: (c) => notify.readNotification(c.db, c.user, Number(c.m[1])) },

    // 集成（GitHub / 通用 CI Webhook，鉴权由项目 webhook_secret 控制）
    { method: 'POST', re: /^\/v1\/integrations\/github\/(\d+)$/, auth: false, h: (c) => integrations.githubWebhook(c.db, Number(c.m[1]), c.req.headers, c.body) },
    { method: 'POST', re: /^\/v1\/integrations\/webhook\/(\d+)$/, auth: false, h: (c) => integrations.genericWebhook(c.db, Number(c.m[1]), c.req.headers, c.body) },

    // 活动流
    { method: 'GET', re: /^\/v1\/projects\/(\d+)\/activities$/, h: (c) => issues.listActivities(c.db, c.user, Number(c.m[1]), c.query) },

    // 元信息（状态机、字段枚举）
    {
      method: 'GET', re: /^\/v1\/meta$/, auth: false,
      h: (c) => ok(c.res, {
        states: state.STATES,
        stateLabel: state.STATE_LABEL,
        transitions: state.TRANSITIONS,
        types: state.TYPE_KEYS,
        priorities: state.PRIORITY_KEYS,
        roles: state.ROLES,
        allowedChildren: state.ALLOWED_CHILDREN,
      }),
    },
  ];

  /** 顶层处理：返回 true 表示已写回响应 */
  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    try {
      if (opts.log) res.on('finish', () => console.log(`${req.method} ${pathname} ${res.statusCode}`));

      if (req.method === 'GET' && !pathname.startsWith('/v1/')) {
        if (serveStatic(webRoot, req, res, pathname)) return;
        if (!pathname.includes('.') && serveStatic(webRoot, req, res, '/index.html')) return;
        fail(res, 404, 40400, '资源不存在');
        return;
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204, { Allow: 'GET, POST, PATCH, DELETE, OPTIONS' });
        res.end();
        return;
      }

      const route = routes.find((r) => r.method === req.method && r.re.test(pathname));
      if (!route) {
        fail(res, 404, 40400, `接口不存在：${req.method} ${pathname}`);
        return;
      }

      let user = null;
      if (route.auth !== false) {
        user = resolveUser(db, req);
        if (!user) {
          fail(res, 401, 40100, '未登录或登录已失效');
          return;
        }
      }

      const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJson(req) : {};
      const query = parseQuery(url);
      const m = route.re.exec(pathname);
      const idemKey = req.headers['idempotency-key'] ? String(req.headers['idempotency-key']) : null;

      const ctx = { db, req, res, user, body, query, m: [...m], pathname };
      if (route.list) {
        route.h(ctx); // 列表接口自行调用 ok()（带 total / meta）
        return;
      }
      execute(route.h, ctx, route.idem ? idemKey : null);
    } catch (err) {
      if (err instanceof HttpError) {
        fail(res, err.status, err.code, err.message, err.details);
      } else if (err && err.status && err.code) {
        fail(res, err.status, err.code, err.message, err.details);
      } else {
        console.error('[error]', pathname, err);
        fail(res, 500, 50000, '服务器内部错误');
      }
    }
  }

  return {
    db,
    handle,
    close() {
      try { db.close(); } catch { /* ignore */ }
    },
  };
}

module.exports = { createApp };
