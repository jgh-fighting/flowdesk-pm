/* ============================================================
 * FlowDesk PM · API 客户端（对接后端 /v1 REST 接口）
 * 约定：统一返回 { code, data, total?, meta? }；code != 0 或 HTTP 非 2xx 抛 ApiError
 * ============================================================ */
export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message || '请求失败');
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let token = localStorage.getItem('flowdesk_token') || null;

export function getToken() { return token; }
export function setToken(t) {
  token = t || null;
  if (t) localStorage.setItem('flowdesk_token', t);
  else localStorage.removeItem('flowdesk_token');
}

function newIdemKey() {
  return 'idem-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

async function request(method, path, { body, idem, query } = {}) {
  const url = new URL(path, location.origin);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(k, String(v));
    }
  }
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idem) headers['Idempotency-Key'] = newIdemKey();

  const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON 响应 */ }
  if (!res.ok || !json || json.code !== 0) {
    throw new ApiError(res.status, json ? json.code : res.status, json ? json.message : `请求失败（${res.status}）`, json ? json.details : null);
  }
  return json;
}

export const api = {
  // 认证
  login: (username, password) => request('POST', '/v1/auth/login', { body: { username, password } }),
  logout: () => request('POST', '/v1/auth/logout'),
  me: () => request('GET', '/v1/auth/me'),
  users: () => request('GET', '/v1/users'),
  meta: () => request('GET', '/v1/meta'),

  // 项目与成员
  listProjects: () => request('GET', '/v1/projects'),
  createProject: (data) => request('POST', '/v1/projects', { body: data, idem: true }),
  getProject: (id) => request('GET', `/v1/projects/${id}`),
  updateProject: (id, data) => request('PATCH', `/v1/projects/${id}`, { body: data }),
  listMembers: (id) => request('GET', `/v1/projects/${id}/members`),
  addMember: (id, data) => request('POST', `/v1/projects/${id}/members`, { body: data }),
  updateMember: (id, userId, data) => request('PATCH', `/v1/projects/${id}/members/${userId}`, { body: data }),
  removeMember: (id, userId) => request('DELETE', `/v1/projects/${id}/members/${userId}`),

  deleteProject: (id) => request('DELETE', `/v1/projects/${id}`),
  projectReport: (id) => request('GET', `/v1/projects/${id}/report`),
  getIntegration: (id) => request('GET', `/v1/projects/${id}/integration`),
  resetIntegration: (id) => request('POST', `/v1/projects/${id}/integration/reset`),

  // 工作项
  listIssues: (projectId, query) => request('GET', `/v1/projects/${projectId}/issues`, { query }),
  createIssue: (data) => request('POST', '/v1/issues', { body: data, idem: true }),
  batchUpdateIssues: (ids, patch) => request('POST', '/v1/issues/batch', { body: { ids, patch } }),
  getIssue: (id) => request('GET', `/v1/issues/${id}`),
  updateIssue: (id, data) => request('PATCH', `/v1/issues/${id}`, { body: data }),
  deleteIssue: (id) => request('DELETE', `/v1/issues/${id}`),
  addComment: (id, data) => request('POST', `/v1/issues/${id}/comments`, { body: data }),
  deleteComment: (issueId, cid) => request('DELETE', `/v1/issues/${issueId}/comments/${cid}`),

  // 通知
  listNotifications: (query) => request('GET', '/v1/notifications', { query }),
  readNotification: (id) => request('POST', `/v1/notifications/${id}/read`),
  readAllNotifications: () => request('POST', '/v1/notifications/read-all'),

  // 活动流
  listActivities: (projectId, query) => request('GET', `/v1/projects/${projectId}/activities`, { query }),
};
