/* ============================================================
 * FlowDesk PM · 前端入口（原生 ES Modules，对接后端 /v1 API）
 * 登录 → 看板 / 列表 → 任务详情（流转、评论、层级）→ 活动流 → 成员管理
 * ============================================================ */
import { api, getToken, setToken } from './api.js';
import {
  $, $$, esc, toast, closeModal, openModal, setMeta, typeOptions, priorityOptions,
  stateLabel, ROLE_LABEL, canWrite, canAdmin, timeAgo,
} from './ui.js';
import { renderBoard, renderList, renderHeader, renderProjectSelect, renderUserChip, renderActivities, clearListSelection } from './views-render.js';
import { openCreateModal, openDetailModal, openProjectModal, openEditProjectModal, openMembersModal, openIntegrationModal, openReportModal } from './views-modals.js';

/* ---------- 应用状态 ---------- */
const state = {
  me: null,
  meta: null,
  projects: [],
  project: null,
  role: 'guest',
  issues: [],
  members: [],
  allUsers: [],
  usersById: new Map(),
  view: localStorage.getItem('flowdesk_view') || 'board',
  filters: { search: '', type: '', priority: '', assignee: '' },
  drawer: null, // 'activity' | 'members' | null
};

/* ---------- 启动 ---------- */
async function boot() {
  bindGlobalEvents();
  try {
    state.meta = (await api.meta()).data;
    setMeta(state.meta);
    fillFilterOptions();
  } catch { /* 用内置元数据兜底 */ }
  if (getToken()) {
    try {
      const me = await api.me();
      state.me = me.data.user;
      state.allUsers = (await api.users()).data;
      state.usersById = new Map(state.allUsers.map((u) => [u.id, u]));
      showApp();
      await loadProjects(true);
      loadNotifications();
      return;
    } catch {
      setToken(null);
    }
  }
  showLogin();
}

function showLogin() {
  $('#loginView').hidden = false;
  $('#appView').hidden = true;
}
function showApp() {
  $('#loginView').hidden = true;
  $('#appView').hidden = false;
  renderUserChip(state.me);
}

/* ---------- 登录 / 退出 ---------- */
async function doLogin(username, password) {
  const errEl = $('#loginError');
  errEl.textContent = '';
  try {
    const r = await api.login(username, password);
    setToken(r.data.token);
    state.me = r.data.user;
    state.allUsers = (await api.users()).data;
    state.usersById = new Map(state.allUsers.map((u) => [u.id, u]));
    showApp();
    await loadProjects(true);
    loadNotifications();
  } catch (err) {
    errEl.textContent = err.message || '登录失败';
  }
}

async function doLogout() {
  try { await api.logout(); } catch { /* ignore */ }
  setToken(null);
  state.me = null; state.projects = []; state.project = null; state.issues = [];
  closeDrawer();
  closeModal();
  showLogin();
}

/* ---------- 数据加载 ---------- */
async function loadProjects(pickFirst = false) {
  const r = await api.listProjects();
  state.projects = r.data;
  if (pickFirst && state.projects.length) {
    const saved = Number(localStorage.getItem('flowdesk_project') || 0);
    const target = state.projects.find((p) => p.id === saved) || state.projects[0];
    await selectProject(target.id);
  } else if (!state.projects.length) {
    state.project = null; state.issues = []; state.members = []; state.role = 'guest';
    renderAll();
  } else {
    renderProjectSelect(state.projects, state.project && state.project.id);
  }
}

async function selectProject(id) {
  const project = state.projects.find((p) => p.id === id);
  if (!project) return;
  localStorage.setItem('flowdesk_project', String(id));
  clearListSelection();
  state.project = project;
  state.role = project.role;
  await refresh();
}

/** 刷新当前项目的数据并重绘 */
async function refresh() {
  if (!state.project) { renderAll(); return; }
  const pid = state.project.id;
  const [issuesRes, membersRes] = await Promise.all([
    api.listIssues(pid, { pageSize: 200 }),
    api.listMembers(pid),
  ]);
  state.issues = flatten(issuesRes.data);
  state.members = membersRes.data.members;
  state.role = membersRes.data.myRole || state.role;
  renderAll();
}

/** 列表接口返回顶层工作项 + children；展开成扁平数组并按 id 唯一 */
function flatten(list) {
  const map = new Map();
  for (const it of list) {
    map.set(it.id, it);
    for (const k of it.children || []) map.set(k.id, k);
  }
  return [...map.values()];
}

/* ---------- 渲染 ---------- */
function fillFilterOptions() {
  const typeSel = $('#filterType');
  const priSel = $('#filterPriority');
  if (typeSel.options.length <= 1) {
    for (const [v, l] of typeOptions()) typeSel.add(new Option(l, v));
  }
  if (priSel.options.length <= 1) {
    for (const [v, l] of priorityOptions()) priSel.add(new Option(l, v));
  }
  typeSel.value = state.filters.type;
  priSel.value = state.filters.priority;
}

function refreshAssigneeFilter() {
  const sel = $('#filterAssignee');
  const cur = state.filters.assignee;
  sel.innerHTML = '<option value="">全部负责人</option>' +
    state.members.map((m) => `<option value="${m.userId}">${esc(m.displayName)}</option>`).join('');
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  else { sel.value = ''; state.filters.assignee = ''; }
}

function renderAll() {
  renderProjectSelect(state.projects, state.project && state.project.id);
  renderHeader(state.project, state.issues, state.role);
  refreshAssigneeFilter();
  $('#emptyPage').hidden = !!state.project;
  $('#newTaskBtn').disabled = !state.project;
  if (!state.project) {
    $('#board').innerHTML = '';
    $('#listView').hidden = true;
    $('#listCount').textContent = '';
    return;
  }
  const ctx = { role: state.role, search: state.filters.search, filterType: state.filters.type, filterPriority: state.filters.priority, filterAssignee: state.filters.assignee };
  const opts = {
    ...ctx,
    members: state.members,
    onAdd: (status) => openCreateModal(getCtx(), status, { onSubmit: createIssue }),
    onEdit: (id) => openDetail(id),
    onBatch: async (ids, patch) => {
      const r = await api.batchUpdateIssues(ids, patch);
      await refresh();
      return r.data;
    },
  };
  const isBoard = state.view === 'board';
  $('#board').hidden = !isBoard;
  $('#listView').hidden = isBoard;
  if (isBoard) {
    const roots = renderBoard(state.issues, opts);
    $('#listCount').textContent = `当前显示 ${roots.length} 个工作项`;
  } else {
    renderList(state.issues, opts);
    $('#listCount').textContent = '';
  }
  $$('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === state.view));
  // 访客无写权限时给出提示
  $('#newTaskBtn').title = canWrite(state.role) ? '' : '访客（只读）不能新建工作项';
  $('#newTaskBtn').disabled = !canWrite(state.role);
  $('#reportBtn').disabled = !state.project;
  $('#integrationsBtn').disabled = !state.project || !canAdmin(state.role);
  $('#integrationsBtn').title = canAdmin(state.role) ? '集成设置（GitHub / CI Webhook）' : '仅项目管理员可配置集成';
}

/** 看板拖拽事件委托（只需在启动时绑定一次） */
function onMoveIssue(e) {
  const { id, to } = e.detail;
  const issue = state.issues.find((i) => i.id === id);
  if (!issue || issue.status === to) return;
  api.updateIssue(id, { status: to })
    .then(async () => {
      await refresh();
      toast(`${issue.key}：${stateLabel(issue.status)} → ${stateLabel(to)}`);
    })
    .catch((err) => {
      // 状态机拦截 / 权限不足：提示并重绘（回滚拖拽视觉）
      toast(err.message || '流转失败', 'error');
      renderAll();
    });
}

function getCtx() {
  return {
    project: state.project,
    role: state.role,
    me: state.me,
    members: state.members,
    issues: state.issues,
  };
}

/* ---------- 事件绑定 ---------- */
function bindGlobalEvents() {
  // 看板拖拽（事件委托，只绑定一次）
  $('#board').addEventListener('move-issue', onMoveIssue);
  window.addEventListener('flowdesk:rerender', () => renderAll());

  // 登录
  $('#loginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    doLogin(String(f.get('username') || '').trim(), String(f.get('password') || ''));
  });
  $$('.acct-chip').forEach((b) => b.addEventListener('click', () => {
    const form = $('#loginForm');
    form.username.value = b.dataset.acct;
    form.password.value = 'demo1234';
    doLogin(b.dataset.acct, 'demo1234');
  }));

  // 顶栏
  $('#logoutBtn').addEventListener('click', doLogout);
  $('#newProjectBtn').addEventListener('click', () => openProjectModal({ onSubmit: createProject }));
  $('#newTaskBtn').addEventListener('click', () => {
    if (!state.project) { toast('请先创建一个项目'); return; }
    if (!canWrite(state.role)) { toast('访客为只读权限，不能新建工作项', 'error'); return; }
    openCreateModal(getCtx(), 'todo', { onSubmit: createIssue });
  });
  $('#projectSelect').addEventListener('change', (e) => {
    selectProject(Number(e.target.value)).catch((err) => toast(err.message, 'error'));
  });
  $('#searchInput').addEventListener('input', (e) => {
    state.filters.search = e.target.value;
    renderAll();
  });
  $('#boardTitle').addEventListener('click', () => {
    if (!state.project || !canAdmin(state.role)) return;
    openEditProjectModal(state.project, { onSubmit: updateProject });
  });
  $('#activityBtn').addEventListener('click', openActivityDrawer);
  $('#membersBtn').addEventListener('click', openMembers);
  $('#reportBtn').addEventListener('click', openReport);
  $('#integrationsBtn').addEventListener('click', openIntegration);
  $('#notifyBtn').addEventListener('click', (e) => { e.stopPropagation(); toggleNotifyPanel(); });
  $('#closeDrawer').addEventListener('click', closeDrawer);
  $('#overlay').addEventListener('click', closeDrawer);

  // 视图切换与筛选
  $$('#viewSeg button').forEach((b) => b.addEventListener('click', () => {
    state.view = b.dataset.view;
    localStorage.setItem('flowdesk_view', state.view);
    renderAll();
  }));
  $('#filterType').addEventListener('change', (e) => { state.filters.type = e.target.value; renderAll(); });
  $('#filterPriority').addEventListener('change', (e) => { state.filters.priority = e.target.value; renderAll(); });
  $('#filterAssignee').addEventListener('change', (e) => { state.filters.assignee = e.target.value; renderAll(); });

  // 弹窗点击遮罩关闭 / Esc
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeModal(); closeDrawer(); }
  });
}

/* ---------- 业务动作 ---------- */
async function createProject(data) {
  const r = await api.createProject(data);
  toast(`项目「${r.data.name}」已创建`);
  await loadProjects(true);
  await selectProject(r.data.id);
}

async function updateProject(data) {
  const r = await api.updateProject(state.project.id, data);
  toast(`项目「${r.data.name}」已更新`);
  state.project = r.data;
  await loadProjects(false);
  await refresh();
}

async function createIssue(data) {
  const r = await api.createIssue(data);
  await refresh();
  toast(`已创建 ${r.data.key}`);
}

async function openDetail(id) {
  let detail;
  try {
    detail = (await api.getIssue(id)).data;
  } catch (err) {
    toast(err.message, 'error');
    return;
  }
  const writable = canWrite(state.role);
  openDetailModal(detail, getCtx(), {
    canWrite: writable,
    onOpenIssue: (kidId) => openDetail(kidId),
    onSave: async (data) => {
      await api.updateIssue(id, data);
      toast('已保存');
      await refresh();
      await openDetail(id);
    },
    onTransition: async (to) => {
      await api.updateIssue(id, { status: to });
      toast(`${detail.key}：${stateLabel(detail.status)} → ${stateLabel(to)}`);
      await refresh();
      await openDetail(id);
    },
    onComment: async (text) => {
      const mentions = [...text.matchAll(/@([a-zA-Z0-9_]+)/g)]
        .map((m) => state.allUsers.find((u) => u.username === m[1]))
        .filter(Boolean)
        .map((u) => u.id);
      await api.addComment(id, { body: text, mentions });
      await refresh();
      loadNotifications();
      await openDetail(id);
    },
    onDeleteComment: async (cid) => {
      await api.deleteComment(id, cid);
      await refresh();
      await openDetail(id);
    },
    onDelete: async () => {
      await api.deleteIssue(id);
      toast('已删除');
      closeModal();
      await refresh();
    },
  });
}

/* ---------- 活动流抽屉 ---------- */
function closeDrawer() {
  state.drawer = null;
  $('#drawer').classList.remove('open');
  $('#overlay').classList.remove('show');
  $('#activityBtn').classList.remove('active');
  $('#membersBtn').classList.remove('active');
}

async function openActivityDrawer() {
  if (!state.project) { toast('请先创建一个项目'); return; }
  let list = [];
  try {
    list = (await api.listActivities(state.project.id, { limit: 50 })).data;
  } catch (err) {
    toast(err.message, 'error');
  }
  state.drawer = 'activity';
  $('#drawerTitle').textContent = '活动流';
  renderActivities(list);
  $('#drawer').classList.add('open');
  $('#overlay').classList.add('show');
  $('#activityBtn').classList.add('active');
  $('#membersBtn').classList.remove('active');
}

/* ---------- 成员管理 ---------- */
async function openMembers() {
  if (!state.project) { toast('请先创建一个项目'); return; }
  try {
    const res = await api.listMembers(state.project.id);
    state.members = res.data.members;
    state.role = res.data.myRole || state.role;
  } catch (err) {
    toast(err.message, 'error');
    return;
  }
  openMembersModal({
    project: state.project,
    members: state.members,
    allUsers: state.allUsers,
    myRole: state.role,
    meId: state.me.id,
    onAdd: async (userId, role) => {
      await api.addMember(state.project.id, { userId, role });
      toast('已添加成员');
      await refresh();
      openMembers();
    },
    onRole: async (userId, role) => {
      await api.updateMember(state.project.id, userId, { role });
      toast(`角色已调整为 ${ROLE_LABEL[role]}`);
      await refresh();
      openMembers();
    },
    onRemove: async (userId) => {
      await api.removeMember(state.project.id, userId);
      toast('已移除成员');
      await refresh();
      openMembers();
    },
  });
}

/* ---------- 通知 ---------- */
state.notifications = { list: [], unread: 0, open: false };

async function loadNotifications() {
  try {
    const r = (await api.listNotifications({ limit: 30 })).data;
    state.notifications.list = r.list;
    state.notifications.unread = r.unread;
    renderNotifyBadge();
  } catch { /* 忽略，不打断主流程 */ }
}

function renderNotifyBadge() {
  const badge = $('#notifyCount');
  const n = state.notifications.unread;
  badge.hidden = !n;
  badge.textContent = n > 99 ? '99+' : String(n);
}

const NOTIFY_ICON = { mention: '@', assigned: '⌖', status: '⇄' };

function renderNotifyPanel() {
  const panel = $('#notifyPanel');
  const list = state.notifications.list;
  panel.innerHTML = `<div class="np-head"><b>通知</b>
      <span class="spacer" style="flex:1"></span>
      <button type="button" class="link-danger" id="readAllBtn" style="font-size:12px">全部标为已读</button>
    </div>
    <div class="np-list">${list.length ? list.map((n) => `
      <div class="np-item ${n.read ? '' : 'unread'}" data-nid="${n.id}" data-issue="${n.issueId || ''}">
        <span class="np-icon">${NOTIFY_ICON[n.kind] || '•'}</span>
        <div class="np-body">
          <div class="np-text">${esc(n.detail)}</div>
          <div class="np-meta">${n.issueKey ? `<b>${esc(n.issueKey)}</b> · ` : ''}${n.projectName ? esc(n.projectName) + ' · ' : ''}${timeAgo(n.createdAt)}</div>
        </div>
      </div>`).join('') : '<div class="empty" style="padding:20px 0">暂无通知</div>'}</div>`;
  const readAll = $('#readAllBtn', panel);
  if (readAll) readAll.onclick = async () => {
    try {
      await api.readAllNotifications();
      await loadNotifications();
      if (state.notifications.open) renderNotifyPanel();
    } catch (err) { toast(err.message, 'error'); }
  };
  $$('.np-item', panel).forEach((el) => {
    el.onclick = async () => {
      const nid = Number(el.dataset.nid);
      const issueId = Number(el.dataset.issue);
      try { await api.readNotification(nid); } catch { /* ignore */ }
      state.notifications.open = false;
      $('#notifyPanel').hidden = true;
      await loadNotifications();
      if (issueId) {
        const issue = state.issues.find((i) => i.id === issueId);
        if (issue && state.project && issue.projectId !== state.project.id) {
          await selectProject(issue.projectId);
          await openDetail(issueId);
        } else {
          await openDetail(issueId);
        }
      }
    };
  });
}

function toggleNotifyPanel() {
  const panel = $('#notifyPanel');
  state.notifications.open = !state.notifications.open;
  panel.hidden = !state.notifications.open;
  if (state.notifications.open) {
    loadNotifications().then(renderNotifyPanel);
  }
}
document.addEventListener('click', (e) => {
  const panel = $('#notifyPanel');
  if (!panel || panel.hidden) return;
  if (e.target.closest('#notifyPanel') || e.target.closest('#notifyBtn')) return;
  state.notifications.open = false;
  panel.hidden = true;
});

/* ---------- 统计报表 ---------- */
async function openReport() {
  if (!state.project) { toast('请先创建一个项目'); return; }
  try {
    const report = (await api.projectReport(state.project.id)).data;
    openReportModal(report, state.project);
  } catch (err) { toast(err.message, 'error'); }
}

/* ---------- 集成设置 ---------- */
async function openIntegration() {
  if (!state.project) { toast('请先创建一个项目'); return; }
  if (!canAdmin(state.role)) { toast('仅项目管理员可配置集成', 'error'); return; }
  try {
    const info = (await api.getIntegration(state.project.id)).data;
    openIntegrationModal(info, {
      onReset: async () => {
        await api.resetIntegration(state.project.id);
        toast('密钥已重置');
        await openIntegration();
      },
    });
  } catch (err) { toast(err.message, 'error'); }
}

boot().catch((err) => {
  console.error(err);
  toast('初始化失败：' + (err.message || err), 'error');
});
