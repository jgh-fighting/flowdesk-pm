'use strict';

/** 轻量 HTTP 工具：响应封装、JSON body 读取、静态文件服务、Cookie 解析 */
const fs = require('node:fs');
const path = require('node:path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

/** 统一成功响应：{ code: 0, data: ..., total?, meta? } */
function ok(res, data, total, meta) {
  const body = { code: 0, data };
  if (total !== undefined) body.total = total;
  if (meta !== undefined) body.meta = meta;
  sendJson(res, 200, body);
}

/** 统一错误响应：{ code, message, details } */
function fail(res, status, code, message, details) {
  sendJson(res, status, { code, message, details: details === undefined ? null : details });
}

async function readJson(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('请求体过大'), { status: 413, code: 41300 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { status: 400, code: 40000 }));
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach((pair) => {
    const i = pair.indexOf('=');
    if (i < 0) return;
    out[pair.slice(0, i).trim()] = decodeURIComponent(pair.slice(i + 1).trim());
  });
  return out;
}

/** 解析查询串：?page=1&pageSize=20&q=foo&status=todo,todo2 */
function parseQuery(url) {
  const out = {};
  for (const [k, v] of url.searchParams) out[k] = v;
  return out;
}

function paginate(q) {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(q.pageSize, 10) || 50));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

/** 静态文件：路径越界保护 */
function serveStatic(root, req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(path.normalize(root))) {
    fail(res, 403, 40300, '禁止访问');
    return true;
  }
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
  return true;
}

module.exports = { sendJson, ok, fail, readJson, parseCookies, parseQuery, paginate, serveStatic };
