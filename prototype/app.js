/* ============================================================
 * 研效 PM · 技术原型 v0.1
 * 验证 PRD MVP 核心链路：创建项目 → 建任务 → 看板拖拽 → 状态流转
 * 数据持久化：localStorage（客户端模拟 PRD 第 6 章数据模型）
 * ============================================================ */

'use strict';

/* ---------- 状态机与元数据（对应 PRD 5.3） ---------- */
const STATES = [
  { key: 'todo',        label: '待办',   color: 'var(--todo)',     bg: 'var(--todo-bg)' },
  { key: 'in_progress', label: '进行中', color: 'var(--progress)', bg: 'var(--progress-bg)' },
  { key: 'review',      label: '待评审', color: 'var(--review)',   bg: 'var(--review-bg)' },
  { key: 'done',        label: '已完成', color: 'var(--done)',     bg: 'var(--done-bg)' }
];
// 合法转换；done -> in_progress 表示「重新打开」
const TRANSITIONS = {
  todo:        ['in_progress'],
  in_progress: ['todo', 'review'],
  review:      ['in_progress', 'done'],
  done:        ['in_progress']
};
const TYPES = {
  task:  { label: '任务', cls: 't-task',  glyph: 'T' },
  bug:   { label: '缺陷', cls: 't-bug',   glyph: 'B' },
  story: { label: '故事', cls: 't-story', glyph: 'S' },
  epic:  { label: '史诗', cls: 't-epic',  glyph: 'E' }
};
const PRIORITIES = {
  high: { label: '高', cls: 'p-high' },
  mid:  { label: '中', cls: 'p-mid' },
  low:  { label: '低', cls: 'p-low' }
};
const AVATAR_COLORS = ['#4f46e5', '#0e9384', '#d9820b', '#c1456b', '#2f6fed', '#7c4dcc', '#159c6f'];
const STORAGE_KEY = 'yanxiao_pm_prototype_v1';

/* ---------- 工具 ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const uid = () => Math.random().toString(36).slice(2, 9);
const now = () => Date.now();
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function stateMeta(key) { return STATES.find(s => s.key === key) || STATES[0]; }
function avatarColor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}
function timeAgo(ts) {
  const d = Math.floor((now() - ts) / 1000);
  if (d < 60) return '刚刚';
  if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
  if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
  return Math.floor(d / 86400) + ' 天前';
}

/* ---------- 数据层 ---------- */
let state = load();

function seed() {
  const pid = uid();
  const project = { id: pid, name: '客户管理系统', key: 'CRM', desc: 'MVP 演示项目：客户关系管理模块', createdAt: now() };
  const mk = (n, title, type, status, priority, assignee, points) => ({
    id: uid(), projectId: pid, key: `CRM-${n}`, title, type, status, priority,
    assignee, points, desc: '', createdAt: now() - (10 - n) * 3600000, updatedAt: now(), blocked: false
  });
  const issues = [
    mk(1, '搭建项目基础框架与数据库', 'task',  'done',        'high', '张伟', 5),
    mk(2, '设计客户信息的数据模型',   'story', 'done',        'mid',  '李娜', 3),
    mk(3, '实现客户列表分页查询接口', 'story', 'in_progress', 'high', '张伟', 5),
    mk(4, '修复登录态过期后跳转异常', 'bug',   'in_progress', 'high', '王强', 2),
    mk(5, '客户导入 CSV 功能',        'story', 'todo',        'mid',  '李娜', 8),
    mk(6, '编写接口自动化测试',       'task',  'todo',        'low',  '王强', 3),
    mk(7, '客户详情页面交互走查',     'task',  'review',      'mid',  '李娜', 2)
  ];
  return {
    projects: [project], currentProjectId: pid, issues,
    activities: [
      { id: uid(), text: '<b>李娜</b> 将 <b>CRM-7</b> 移至 待评审', ts: now() - 1800000 },
      { id: uid(), text: '<b>王强</b> 创建了缺陷 <b>CRM-4</b>', ts: now() - 3600000 },
      { id: uid(), text: '<b>张伟</b> 将 <b>CRM-3</b> 移至 进行中', ts: now() - 7200000 }
    ],
    seq: 8
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.projects)) return parsed;
    }
  } catch (e) { /* 数据损坏则重建 */ }
  return seed();
}
function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
  catch (e) { toast('本地存储不可用，数据仅保留在本次会话'); }
}
function currentProject() {
  return state.projects.find(p => p.id === state.currentProjectId) || state.projects[0];
}
function projectIssues() {
  return state.issues.filter(i => i.projectId === (currentProject() && currentProject().id));
}
function addActivity(text) {
  state.activities.unshift({ id: uid(), text, ts: now() });
  if (state.activities.length > 60) state.activities.length = 60;
}

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

/* ---------- 渲染 ---------- */
function renderProjectSelect() {
  const sel = $('#projectSelect');
  sel.innerHTML = state.projects.map(p =>
    `<option value="${p.id}" ${p.id === state.currentProjectId ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
}
function renderHeader() {
  const p = currentProject();
  if (!p) {
    $('#boardTitle').textContent = '暂无项目';
    $('#boardMeta').textContent = '点击右上角「新建项目」开始';
    $('#stats').innerHTML = '';
    return;
  }
  $('#boardTitle').textContent = p.name;
  const issues = projectIssues();
  $('#boardMeta').textContent = `${p.key} · ${issues.length} 个工作项 · 创建于 ${new Date(p.createdAt).toLocaleDateString('zh-CN')}`;
  $('#stats').innerHTML = STATES.map(s => {
    const n = issues.filter(i => i.status === s.key).length;
    return `<div class="stat"><div class="n" style="color:${s.color}">${n}</div><div class="l">${s.label}</div></div>`;
  }).join('');
}
function cardHTML(issue) {
  const t = TYPES[issue.type] || TYPES.task;
  const pr = PRIORITIES[issue.priority] || PRIORITIES.mid;
  const who = issue.assignee || '';
  const label = who || '未指派';
  const initials = who ? esc(who.slice(0, 1)) : '?';
  return `<article class="card" draggable="true" data-id="${issue.id}" title="点击编辑，拖拽流转状态">
    <div class="card-top">
      <span class="type-badge ${t.cls}" title="${t.label}">${t.glyph}</span>
      <span class="card-key">${esc(issue.key)}</span>
      <span class="card-prio ${pr.cls}">${pr.label}</span>
    </div>
    <div class="card-title">${esc(issue.title)}</div>
    <div class="card-foot">
      <span class="avatar" style="background:${who ? avatarColor(who) : 'var(--text-3)'}">${initials}</span>
      <span style="font-size:11px;color:var(--text-2)">${esc(label)}</span>
      <span class="points" style="margin-left:auto">${issue.points || 0} pt</span>
    </div>
    ${issue.blocked ? '<span class="blocked-tag">⛔ 阻塞</span>' : ''}
  </article>`;
}
function renderBoard() {
  const board = $('#board');
  if (!currentProject()) { board.innerHTML = ''; return; }
  const q = ($('#searchInput').value || '').trim().toLowerCase();
  let issues = projectIssues();
  if (q) issues = issues.filter(i => (i.title + ' ' + i.key + ' ' + (i.assignee || '')).toLowerCase().includes(q));
  board.innerHTML = STATES.map(s => {
    const items = issues.filter(i => i.status === s.key);
    return `<section class="col" data-state="${s.key}">
      <div class="col-head">
        <span class="col-bar" style="background:${s.color}"></span>
        <span class="col-title">${s.label}</span>
        <span class="col-count">${items.length}</span>
      </div>
      <div class="col-body">${items.length ? items.map(cardHTML).join('') : '<div class="empty">拖拽任务到此处</div>'}</div>
      <button class="col-add">＋ 添加任务</button>
    </section>`;
  }).join('');
  bindDnD();
}
function renderActivities() {
  const list = $('#activityList');
  if (!state.activities.length) { list.innerHTML = '<div class="empty">暂无活动记录</div>'; return; }
  list.innerHTML = state.activities.map(a =>
    `<div class="act"><span class="act-dot"></span><div><div class="act-text">${a.text}</div><div class="act-time">${timeAgo(a.ts)}</div></div></div>`
  ).join('');
}
function renderAll() {
  renderProjectSelect();
  renderHeader();
  renderBoard();
}

/* ---------- 状态流转（PRD 5.3 状态机） ---------- */
function transition(id, to) {
  const issue = state.issues.find(i => i.id === id);
  if (!issue || issue.status === to) return false;
  const allowed = TRANSITIONS[issue.status] || [];
  if (!allowed.includes(to)) {
    toast(`状态机拦截：「${stateMeta(issue.status).label}」不能直接流转到「${stateMeta(to).label}」`);
    renderBoard();
    return false;
  }
  const from = issue.status;
  let verb = '移至';
  if (from === 'done') verb = '重新打开至';
  else if (from === 'review' && to === 'in_progress') verb = '打回至';
  issue.status = to;
  issue.blocked = false;
  issue.updatedAt = now();
  addActivity(`<b>你</b> 将 <b>${esc(issue.key)}</b> ${verb} ${stateMeta(to).label}`);
  save();
  renderAll();
  toast(`${issue.key}：${stateMeta(from).label} → ${stateMeta(to).label}`);
  return true;
}

/* ---------- 拖拽 ---------- */
let dragId = null;
function bindDnD() {
  $('#board').querySelectorAll('.card').forEach(card => {
    card.addEventListener('dragstart', e => {
      dragId = card.dataset.id;
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', dragId); } catch (_) {}
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      dragId = null;
      document.querySelectorAll('.col').forEach(c => c.classList.remove('drag-over'));
    });
    card.addEventListener('click', () => openDetail(card.dataset.id));
  });
  $('#board').querySelectorAll('.col').forEach(col => {
    col.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; col.classList.add('drag-over'); });
    col.addEventListener('dragleave', e => { if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over'); });
    col.addEventListener('drop', e => {
      e.preventDefault();
      col.classList.remove('drag-over');
      const id = dragId || e.dataTransfer.getData('text/plain');
      if (id) transition(id, col.dataset.state);
    });
    col.querySelector('.col-add').addEventListener('click', () => openCreate(col.dataset.state));
  });
}

/* ---------- 弹窗 ---------- */
const modal = $('#modal');
const modalBox = $('#modalBox');
function openModal(html) { modalBox.innerHTML = html; modal.classList.add('open'); }
function closeModal() { modal.classList.remove('open'); modalBox.innerHTML = ''; }
modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeModal(); closeDrawer(); } });

function fieldSelect(label, name, options, value) {
  return `<div class="field"><label>${label}</label><select name="${name}">${options.map(o =>
    `<option value="${o.v}" ${o.v === value ? 'selected' : ''}>${o.l}</option>`).join('')}</select></div>`;
}
const typeOptions = Object.entries(TYPES).map(([v, t]) => ({ v, l: t.label }));
const prioOptions = Object.entries(PRIORITIES).map(([v, p]) => ({ v, l: p.label }));
const stateOptions = STATES.map(s => ({ v: s.key, l: s.label }));

function openCreate(defaultStatus) {
  if (!currentProject()) { toast('请先创建一个项目'); openProjectModal(); return; }
  openModal(`<div class="modal-head"><h2>新建任务</h2><button class="icon-btn" data-close>✕</button></div>
    <form id="createForm"><div class="modal-body">
      <div class="field"><label>标题 *</label><input name="title" required placeholder="例如：实现客户列表导出"></div>
      <div class="grid2">
        ${fieldSelect('类型', 'type', typeOptions, 'task')}
        ${fieldSelect('优先级', 'priority', prioOptions, 'mid')}
      </div>
      <div class="grid2">
        <div class="field"><label>负责人</label><input name="assignee" placeholder="姓名"></div>
        <div class="field"><label>故事点</label><input name="points" type="number" min="0" value="0"></div>
      </div>
      ${fieldSelect('初始状态', 'status', stateOptions, defaultStatus)}
      <div class="field"><label>描述</label><textarea name="desc" placeholder="补充说明（可选）"></textarea></div>
    </div><div class="modal-foot">
      <button type="button" class="btn btn-ghost" data-close>取消</button>
      <button class="btn btn-primary" type="submit">创建任务</button>
    </div></form>`);
  modalBox.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
  $('#createForm').onsubmit = e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const p = currentProject();
    const issue = {
      id: uid(), projectId: p.id, key: `${p.key}-${state.seq++}`,
      title: (f.get('title') || '').trim(), type: f.get('type'), status: f.get('status'),
      priority: f.get('priority'), assignee: (f.get('assignee') || '').trim(),
      points: Number(f.get('points')) || 0, desc: (f.get('desc') || '').trim(),
      createdAt: now(), updatedAt: now(), blocked: false
    };
    state.issues.push(issue);
    addActivity(`<b>你</b> 创建了任务 <b>${esc(issue.key)}</b>`);
    save(); renderAll(); closeModal(); toast(`已创建 ${issue.key}`);
  };
}

function openDetail(id) {
  const issue = state.issues.find(i => i.id === id);
  if (!issue) return;
  const chips = STATES.map(s => {
    const allowed = s.key === issue.status || (TRANSITIONS[issue.status] || []).includes(s.key);
    return `<button type="button" class="status-chip ${s.key === issue.status ? 'active' : ''}"
      data-state="${s.key}" ${allowed ? '' : 'disabled'}
      style="color:${allowed ? s.color : 'var(--text-3)'};background:${s.bg};${allowed ? '' : 'opacity:.45;cursor:not-allowed'}">${s.label}</button>`;
  }).join('');
  openModal(`<div class="modal-head"><h2>${esc(issue.key)} · 任务详情</h2><button class="icon-btn" data-close>✕</button></div>
    <form id="detailForm"><div class="modal-body">
      <div class="field"><label>标题</label><input name="title" value="${esc(issue.title)}" required></div>
      <div style="font-size:12px;font-weight:600;color:var(--text-2);margin-bottom:8px">状态流转（点击切换，非法跳转会被拦截）</div>
      <div class="detail-status">${chips}</div>
      <div class="grid2">
        ${fieldSelect('类型', 'type', typeOptions, issue.type)}
        ${fieldSelect('优先级', 'priority', prioOptions, issue.priority)}
      </div>
      <div class="grid2">
        <div class="field"><label>负责人</label><input name="assignee" value="${esc(issue.assignee || '')}"></div>
        <div class="field"><label>故事点</label><input name="points" type="number" min="0" value="${issue.points || 0}"></div>
      </div>
      <div class="field"><label>描述</label><textarea name="desc">${esc(issue.desc || '')}</textarea></div>
    </div><div class="modal-foot">
      <button type="button" class="link-danger" id="deleteBtn" style="margin-right:auto">删除任务</button>
      <button type="button" class="btn btn-ghost" data-close>取消</button>
      <button class="btn btn-primary" type="submit">保存</button>
    </div></form>`);
  modalBox.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
  modalBox.querySelectorAll('.status-chip:not([disabled])').forEach(chip => {
    chip.onclick = () => {
      const to = chip.dataset.state;
      if (to !== issue.status) transition(issue.id, to);
      closeModal();
    };
  });
  $('#detailForm').onsubmit = e => {
    e.preventDefault();
    const f = new FormData(e.target);
    issue.title = (f.get('title') || '').trim();
    issue.type = f.get('type'); issue.priority = f.get('priority');
    issue.assignee = (f.get('assignee') || '').trim();
    issue.points = Number(f.get('points')) || 0;
    issue.desc = (f.get('desc') || '').trim();
    issue.updatedAt = now();
    addActivity(`<b>你</b> 更新了 <b>${esc(issue.key)}</b>`);
    save(); renderAll(); closeModal(); toast('已保存');
  };
  $('#deleteBtn').onclick = () => {
    if (!confirm(`确认删除 ${issue.key}？此操作不可撤销。`)) return;
    state.issues = state.issues.filter(i => i.id !== id);
    addActivity(`<b>你</b> 删除了 <b>${esc(issue.key)}</b>`);
    save(); renderAll(); closeModal(); toast('已删除');
  };
}

function openProjectModal() {
  openModal(`<div class="modal-head"><h2>新建项目</h2><button class="icon-btn" data-close>✕</button></div>
    <form id="projectForm"><div class="modal-body">
      <div class="field"><label>项目名称 *</label><input name="name" required placeholder="例如：订单中心"></div>
      <div class="field"><label>项目标识 Key *</label><input name="key" required maxlength="8" placeholder="例如：ORD" style="text-transform:uppercase"></div>
      <div class="field"><label>描述</label><textarea name="desc" placeholder="项目简介（可选）"></textarea></div>
    </div><div class="modal-foot">
      <button type="button" class="btn btn-ghost" data-close>取消</button>
      <button class="btn btn-primary" type="submit">创建项目</button>
    </div></form>`);
  modalBox.querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal);
  $('#projectForm').onsubmit = e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const key = (f.get('key') || '').trim().toUpperCase();
    if (state.projects.some(p => p.key === key)) { toast('项目 Key 已存在'); return; }
    const p = { id: uid(), name: (f.get('name') || '').trim(), key, desc: (f.get('desc') || '').trim(), createdAt: now() };
    state.projects.push(p);
    state.currentProjectId = p.id;
    addActivity(`<b>你</b> 创建了项目 <b>${esc(p.name)}</b>`);
    save(); renderAll(); closeModal(); toast(`项目「${p.name}」已创建`);
  };
}

/* ---------- 活动流抽屉 ---------- */
function openDrawer() { renderActivities(); $('#drawer').classList.add('open'); $('#overlay').classList.add('show'); }
function closeDrawer() { $('#drawer').classList.remove('open'); $('#overlay').classList.remove('show'); }
$('#activityBtn').addEventListener('click', openDrawer);
$('#closeDrawer').addEventListener('click', closeDrawer);
$('#overlay').addEventListener('click', closeDrawer);

/* ---------- 顶部事件 ---------- */
$('#projectSelect').addEventListener('change', e => { state.currentProjectId = e.target.value; save(); renderAll(); });
$('#newProjectBtn').addEventListener('click', openProjectModal);
$('#newTaskBtn').addEventListener('click', () => openCreate('todo'));
$('#searchInput').addEventListener('input', renderBoard);

/* ---------- 启动 ---------- */
save();
renderAll();
