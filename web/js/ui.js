/* ============================================================
 * FlowDesk PM · 纯函数与 UI 原语（不含业务状态）
 * ============================================================ */
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const AVATAR_COLORS = ['#4f46e5', '#0e9384', '#d9820b', '#c1456b', '#2f6fed', '#7c4dcc', '#159c6f'];
export function avatarColor(name) {
  const s = String(name || '?');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function timeAgo(iso) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const d = Math.floor((Date.now() - t) / 1000);
  if (d < 60) return '刚刚';
  if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
  if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
  return Math.floor(d / 86400) + ' 天前';
}

export function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('zh-CN');
}

/* ---------- 元数据（与 PRD 5.3 / 6.2 对齐；由 /v1/meta 覆盖） ---------- */
export let META = {};
export function setMeta(meta) { META = meta || {}; }

export const STATE_COLORS = {
  todo: 'var(--todo)', in_progress: 'var(--progress)', review: 'var(--review)', done: 'var(--done)',
};
export const STATE_LABEL = { todo: '待办', in_progress: '进行中', review: '待评审', done: '已完成' };
export const TYPE_META = {
  task: { label: '任务', cls: 't-task', glyph: 'T', kind: 'kind-task' },
  bug: { label: '缺陷', cls: 't-bug', glyph: 'B', kind: 'kind-bug' },
  story: { label: '故事', cls: 't-story', glyph: 'S', kind: 'kind-story' },
  epic: { label: '史诗', cls: 't-epic', glyph: 'E', kind: 'kind-epic' },
};
export const PRIORITY_META = {
  high: { label: '高', cls: 'p-high' },
  mid: { label: '中', cls: 'p-mid' },
  low: { label: '低', cls: 'p-low' },
};
export const ROLE_LABEL = { admin: '管理员', member: '成员', guest: '访客' };
export const TRANSITIONS = {
  todo: ['in_progress'], in_progress: ['todo', 'review'], review: ['in_progress', 'done'], done: ['in_progress'],
};
export const STATES = [
  { key: 'todo', label: '待办' }, { key: 'in_progress', label: '进行中' },
  { key: 'review', label: '待评审' }, { key: 'done', label: '已完成' },
];

export function stateLabel(k) { return (META.stateLabel && META.stateLabel[k]) || STATE_LABEL[k] || k; }
export function stateColor(k) { return STATE_COLORS[k] || 'var(--text-3)'; }
export function typeMeta(k) { return TYPE_META[k] || TYPE_META.task; }
export function prioMeta(k) { return PRIORITY_META[k] || PRIORITY_META.mid; }
export function transitionsOf(k) { return (META.transitions && META.transitions[k]) || TRANSITIONS[k] || []; }
export function canWrite(role) { return role === 'admin' || role === 'member'; }
export function canAdmin(role) { return role === 'admin'; }

/* ---------- Toast ---------- */
let toastTimer;
export function toast(msg, type = 'info') {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('error', type === 'error');
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

/* ---------- 弹窗原语 ---------- */
export function openModal(html) {
  const modal = $('#modal');
  const box = $('#modalBox');
  box.innerHTML = html;
  modal.classList.add('open');
  $$('[data-close]', box).forEach((b) => b.addEventListener('click', closeModal));
  return box;
}
export function closeModal() {
  const modal = $('#modal');
  const box = $('#modalBox');
  if (!modal) return;
  modal.classList.remove('open');
  box.innerHTML = '';
}

/* ---------- 下拉选项 ---------- */
export function optionList(pairs, value) {
  return pairs.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');
}
export function typeOptions() { return Object.entries(TYPE_META).map(([v, m]) => [v, `${m.label}`]); }
export function priorityOptions() { return Object.entries(PRIORITY_META).map(([v, m]) => [v, m.label]); }
export function stateOptions() { return STATES.map((s) => [s.key, s.label]); }
export function fieldSelect(label, name, pairs, value, extra = '') {
  return `<div class="field"><label>${esc(label)}</label><select name="${esc(name)}" ${extra}>${optionList(pairs, value)}</select></div>`;
}
