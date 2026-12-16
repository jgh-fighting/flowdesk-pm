/* ============================================================
 * FlowDesk PM · 渲染层：看板 / 列表 / 子头部 / 顶栏 / 抽屉
 * 只读 state，不直接发请求；交互通过事件回调绑定
 * ============================================================ */
import {
  $, $$, esc, avatarColor, timeAgo, stateLabel, stateColor, typeMeta, prioMeta,
  canWrite, canAdmin, ROLE_LABEL, STATES, PRIORITY_META, stateOptions,
} from './ui.js';

/* ---------- 层级工具 ---------- */
export function parentMap(issues) {
  const map = new Map();
  for (const it of issues) map.set(it.id, it.parentId ?? null);
  return map;
}
/** 直接子项（来自 parentId；或来自父项 children，二者合并去重） */
export function childIdsOf(issue, issues) {
  const ids = new Set();
  for (const it of issues) if (it.parentId === issue.id) ids.add(it.id);
  for (const c of issue.children || []) if (c.parentId === issue.id) ids.add(c.id);
  return [...ids];
}
/** 进度汇总（FR-4.2-1）：基于所有后代工作项 */
export function progressOf(issue, issues) {
  const seen = new Set([issue.id]);
  const stack = [issue.id];
  let total = 0, done = 0;
  while (stack.length) {
    const cur = stack.pop();
    for (const it of issues) {
      if (it.id !== cur && it.parentId === cur && !seen.has(it.id)) {
        seen.add(it.id);
        stack.push(it.id);
        total++;
        if (it.status === 'done') done++;
      }
    }
  }
  return { total, done };
}

/* ---------- 看板卡片 ---------- */
export function cardHTML(issue, issues, opts = {}) {
  const { promoted = null } = opts;
  const t = typeMeta(issue.type);
  const pr = prioMeta(issue.priority);
  const who = issue.assignee || '';
  const kids = childIdsOf(issue, issues);
  const prog = progressOf(issue, issues);
  // 已被提升为顶层卡片显示的子项，不在父卡片子项列表里重复展示
  const shownKids = promoted ? (issue.children || []).filter((c) => !promoted.has(c.id)) : (issue.children || []);
  const collapsed = typeof localStorage !== 'undefined' && collapsedIds.has(issue.id);
  const childRows = (collapsed ? [] : shownKids).map((c) => `
    <div class="kid">
      <span class="dot" style="background:${stateColor(c.status)}"></span>
      <span class="kid-key">${esc(c.key)}</span>
      <span class="kid-title">${esc(c.title)}</span>
    </div>`).join('');
  const ciBadge = ciBadgeHTML(issue);
  const labelChips = (issue.labels || []).slice(0, 3).map((l) => `<span class="label-chip">${esc(l)}</span>`).join('');
  return `<article class="card${collapsed ? ' collapsed' : ''}" draggable="true" data-id="${issue.id}" title="点击查看详情，拖拽流转状态">
    <div class="card-top">
      <span class="type-badge ${t.cls}" title="类型：${t.label}">${t.glyph}</span>
      <span class="card-key">${esc(issue.key)}</span>
      ${issue.linkUrl ? `<a class="card-link" href="${esc(issue.linkUrl)}" target="_blank" rel="noopener" title="关联链接（GitHub）" onclick="event.stopPropagation()">↗</a>` : ''}
      ${ciBadge}
      <span class="card-prio ${pr.cls}">${pr.label}</span>
    </div>
    <div class="card-title">${esc(issue.title)}</div>
    ${labelChips ? `<div class="card-labels">${labelChips}</div>` : ''}
    <div class="card-foot">
      <span class="avatar" style="background:${who ? avatarColor(who) : 'var(--text-3)'}">${who ? esc(who.slice(0, 1).toUpperCase()) : '?'}</span>
      <span style="font-size:11px;color:var(--text-2)">${esc(who || '未指派')}</span>
      <span class="points" style="margin-left:auto">${issue.storyPoints || 0} pt</span>
    </div>
    ${kids.length && shownKids.length ? `<div class="card-kids-toggle" data-toggle="${issue.id}" title="折叠 / 展开子项"><span class="caret">${collapsed ? '▸' : '▾'}</span> 子项 ${shownKids.length}（进度 ${prog.done}/${prog.total}）</div>` : (kids.length ? `<div class="card-kids-toggle" data-toggle="${issue.id}"><span class="caret">${collapsed ? '▸' : '▾'}</span> 子项 ${kids.length}（进度 ${prog.done}/${prog.total}）</div>` : '')}
    ${childRows ? `<div class="card-kids">${childRows}</div>` : ''}
    ${prog.total ? `<div class="progress"><div class="bar"><i style="width:${Math.round(prog.done / prog.total * 100)}%"></i></div><span class="pct">${prog.done}/${prog.total}</span></div>` : ''}
  </article>`;
}

/* 已折叠的子项集合（持久化到 localStorage） */
function loadCollapsed() {
  try {
    const raw = localStorage.getItem('flowdesk_collapsed');
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.map(Number) : []);
  } catch { return new Set(); }
}
const collapsedIds = (typeof localStorage !== 'undefined') ? loadCollapsed() : new Set();
export function toggleCollapsed(id) {
  const n = Number(id);
  if (collapsedIds.has(n)) collapsedIds.delete(n); else collapsedIds.add(n);
  try { localStorage.setItem('flowdesk_collapsed', JSON.stringify([...collapsedIds])); } catch { /* ignore */ }
}

/* CI 状态徽标：success 绿 / failure 红 / pending 橙 */
function ciBadgeHTML(issue) {
  const map = {
    success: ['ci-success', '✓ CI 通过'],
    failure: ['ci-failure', '✕ CI 失败'],
    pending: ['ci-pending', '● CI 构建中'],
  };
  const m = map[issue.ciStatus];
  if (!m) return '';
  return `<span class="ci-badge ${m[0]}" title="CI 状态：${m[1]}">${m[1]}</span>`;
}

/** 看板：按状态列 + 当前筛选 + 父项标题中带子项（子项只在父卡片内展示） */
export function renderBoard(issues, { role, search, filterType, filterPriority, filterAssignee, onAdd, onEdit }) {
  const board = $('#board');
  const q = (search || '').trim().toLowerCase();
  const inView = (i) => {
    if (filterType && i.type !== filterType) return false;
    if (filterPriority && i.priority !== filterPriority) return false;
    if (filterAssignee && String(i.assigneeId ?? '') !== String(filterAssignee)) return false;
    if (q) {
      const hay = `${i.title} ${i.key} ${i.assignee || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };
  // 顶层展示：没有父项的工作项（子项由父项 children 携带）；带筛选时子项仍显示在父卡片内
  const roots = issues.filter((i) => i.parentId == null && inView(i));
  const filtering = Boolean(filterType || filterPriority || filterAssignee || q);
  const present = new Set(roots.map((i) => i.id));
  // 若某父项未被展示（被筛掉、父项已删除等）但它的子项命中筛选，则把命中子项提升为顶层显示
  const promoted = new Set();
  if (filtering) {
    for (const i of issues) {
      if (i.parentId == null || present.has(i.id)) continue;
      if (present.has(i.parentId)) continue; // 父项已作为卡片展示，子项归入父项 children
      if (inView(i)) { roots.push(i); present.add(i.id); promoted.add(i.id); }
    }
  }

  board.innerHTML = STATES.map((s) => {
    const items = roots.filter((i) => i.status === s.key);
    return `<section class="col" data-state="${s.key}">
      <div class="col-head">
        <span class="col-bar" style="background:${stateColor(s.key)}"></span>
        <span class="col-title">${s.label}</span>
        <span class="col-count">${items.length}</span>
      </div>
      <div class="col-body">${items.length ? items.map((i) => cardHTML(i, issues, { promoted })).join('') : '<div class="empty">拖拽任务到此处</div>'}</div>
      ${canWrite(role) ? `<button class="col-add" data-add="${s.key}">＋ 添加任务</button>` : ''}
    </section>`;
  }).join('');

  board.classList.toggle('locked', !canWrite(role));
  $$('#board .card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.card-kids-toggle') || e.target.closest('.card-link')) return;
      onEdit && onEdit(Number(card.dataset.id));
    });
  });
  $$('#board .card-kids-toggle').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleCollapsed(el.dataset.toggle);
      // 原地切换折叠状态，避免重绘整块看板
      const card = el.closest('.card');
      const kidsWrap = card.querySelector('.card-kids');
      const collapsedNow = card.classList.toggle('collapsed');
      if (collapsedNow) {
        if (kidsWrap) kidsWrap.style.display = 'none';
      } else if (kidsWrap) {
        kidsWrap.style.display = '';
      } else {
        // 折叠时子项行未渲染，简单重绘看板以展示
        window.dispatchEvent(new CustomEvent('flowdesk:rerender'));
      }
      const caret = el.querySelector('.caret');
      if (caret) caret.textContent = collapsedNow ? '▸' : '▾';
    });
  });
  $$('#board .col-add').forEach((btn) => {
    btn.addEventListener('click', () => onAdd && onAdd(btn.dataset.add));
  });
  bindDnD(issues, role);
  return roots;
}

/** 拖拽：只允许管理员/成员；非法流转走服务端校验并提示 */
function bindDnD(issues, role) {
  const board = $('#board');
  const cards = $$('.card', board);
  if (!canWrite(role)) {
    cards.forEach((c) => { c.draggable = false; c.classList.add('locked'); });
    return;
  }
  let dragId = null;
  cards.forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      dragId = card.dataset.id;
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', dragId); } catch { /* ignore */ }
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      dragId = null;
      $$('.col', board).forEach((c) => c.classList.remove('drag-over'));
    });
  });
  $$('.col', board).forEach((col) => {
    col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('drag-over'); });
    col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over'); });
    col.addEventListener('drop', (e) => {
      e.preventDefault();
      col.classList.remove('drag-over');
      const id = dragId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
      if (!id) return;
      board.dispatchEvent(new CustomEvent('move-issue', { detail: { id: Number(id), to: col.dataset.state }, bubbles: true }));
    });
  });
}

/* ---------- 列表视图 ---------- */
const selectedIds = new Set();
export function selectedListIds() { return [...selectedIds]; }
export function clearListSelection() { selectedIds.clear(); }

export function renderList(issues, { role, search, filterType, filterPriority, filterAssignee, onEdit, onBatch, members }) {
  const wrap = $('#listView');
  const q = (search || '').trim().toLowerCase();
  const writable = canWrite(role);
  const match = (i) => {
    if (filterType && i.type !== filterType) return false;
    if (filterPriority && i.priority !== filterPriority) return false;
    if (filterAssignee && String(i.assigneeId ?? '') !== String(filterAssignee)) return false;
    if (q) {
      const hay = `${i.title} ${i.key} ${i.assignee || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };
  const byParent = new Map();
  for (const it of issues) {
    if (it.parentId == null) continue;
    if (!byParent.has(it.parentId)) byParent.set(it.parentId, []);
    byParent.get(it.parentId).push(it);
  }
  const rows = [];
  const visited = new Set();
  const add = (it, depth) => {
    if (visited.has(it.id)) return;
    visited.add(it.id);
    rows.push({ it, depth });
    for (const kid of byParent.get(it.id) || []) add(kid, depth + 1);
  };
  const roots = issues.filter((i) => i.parentId == null).sort((a, b) => a.id - b.id);
  for (const r of roots) {
    const hit = match(r);
    const kids = byParent.get(r.id) || [];
    if (hit || kids.some(match)) add(r, 0);
  }
  // 命中筛选但父项不在列表中的孤立子项
  for (const i of issues) if (match(i) && !visited.has(i.id)) add(i, 0);
  // 清理已不在当前列表中的选中项
  const visibleIds = new Set(rows.map((r) => r.it.id));
  for (const id of [...selectedIds]) if (!visibleIds.has(id)) selectedIds.delete(id);

  if (!rows.length) {
    wrap.innerHTML = '<div class="empty">没有符合条件的工作项</div>';
    wrap.hidden = false;
    return;
  }
  const memberOpts = [['', '未指派'], ...(members || []).map((m) => [String(m.userId), m.displayName])];
  const selected = rows.filter((r) => selectedIds.has(r.it.id)).length;
  wrap.innerHTML = `
    ${writable ? `<div class="batch-bar" id="batchBar" style="${selected ? '' : 'opacity:.55'}">
      <label class="batch-check"><input type="checkbox" id="selectAll" ${selected && selected === rows.length ? 'checked' : ''}> 全选</label>
      <span class="batch-count">已选 ${selected} 项</span>
      <select id="batchField" aria-label="批量修改字段">
        <option value="">批量修改…</option>
        <option value="status">状态</option>
        <option value="priority">优先级</option>
        <option value="assigneeId">负责人</option>
      </select>
      <select id="batchValue" disabled aria-label="新值"></select>
      <button class="btn btn-primary btn-sm" id="batchApply" ${selected ? '' : 'disabled'}>应用到已选</button>
      <button class="btn btn-ghost btn-sm" id="batchClear" ${selected ? '' : 'disabled'}>清除选择</button>
    </div>` : ''}
    <table>
    <thead><tr>${writable ? '<th style="width:30px"></th>' : ''}<th>编号</th><th>标题</th><th>类型</th><th>状态</th><th>优先级</th><th>负责人</th><th>故事点</th><th>更新时间</th></tr></thead>
    <tbody>${rows.map(({ it, depth }) => {
      const t = typeMeta(it.type);
      const pr = prioMeta(it.priority);
      const checked = selectedIds.has(it.id);
      const ciMark = it.ciStatus === 'failure' ? ' <span class="ci-dot ci-failure" title="CI 失败">✕</span>'
        : it.ciStatus === 'success' ? ' <span class="ci-dot ci-success" title="CI 通过">✓</span>' : '';
      return `<tr data-id="${it.id}" class="${checked ? 'row-selected' : ''}">
        ${writable ? `<td><input type="checkbox" class="row-check" data-check="${it.id}" ${checked ? 'checked' : ''}></td>` : ''}
        <td class="card-key">${esc(it.key)}</td>
        <td class="t-title">${'<span class="indent">└</span>'.repeat(depth)}${esc(it.title)}${ciMark}</td>
        <td><span class="kind-tag ${t.kind}">${t.label}</span></td>
        <td><span class="state-tag state-${it.status}">${stateLabel(it.status)}</span></td>
        <td><span class="card-prio ${pr.cls}">${pr.label}</span></td>
        <td>${it.assignee ? esc(it.assignee) : '<span style="color:var(--text-3)">—</span>'}</td>
        <td>${it.storyPoints || 0}</td>
        <td style="color:var(--text-3)">${timeAgo(it.updatedAt)}</td>
      </tr>`;
    }).join('')}</tbody></table>`;
  wrap.hidden = false;

  $$('tbody tr', wrap).forEach((tr) => tr.addEventListener('click', (e) => {
    if (e.target.closest('.row-check')) return;
    onEdit && onEdit(Number(tr.dataset.id));
  }));
  if (!writable) return;
  $$('tbody .row-check', wrap).forEach((cb) => cb.addEventListener('click', (e) => e.stopPropagation()));
  $$('tbody .row-check', wrap).forEach((cb) => cb.addEventListener('change', () => {
    const id = Number(cb.dataset.check);
    if (cb.checked) selectedIds.add(id); else selectedIds.delete(id);
    renderList(issues, { role, search, filterType, filterPriority, filterAssignee, onEdit, onBatch, members });
  }));

  const selectAll = $('#selectAll', wrap);
  if (selectAll) selectAll.addEventListener('change', () => {
    if (selectAll.checked) for (const id of visibleIds) selectedIds.add(id); else selectedIds.clear();
    renderList(issues, { role, search, filterType, filterPriority, filterAssignee, onEdit, onBatch, members });
  });
  const fieldSel = $('#batchField', wrap);
  const valueSel = $('#batchValue', wrap);
  const applyBtn = $('#batchApply', wrap);
  const clearBtn = $('#batchClear', wrap);
  if (fieldSel) fieldSel.addEventListener('change', () => {
    const f = fieldSel.value;
    valueSel.disabled = !f;
    if (!f) { valueSel.innerHTML = ''; return; }
    let opts = [];
    if (f === 'status') opts = stateOptions();
    else if (f === 'priority') opts = Object.entries(PRIORITY_META).map(([v, m]) => [v, m.label]);
    else if (f === 'assigneeId') opts = memberOpts;
    valueSel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  });
  if (applyBtn) applyBtn.addEventListener('click', async () => {
    if (!fieldSel.value) { alert('请先选择要修改的字段'); return; }
    const patch = { [fieldSel.value]: fieldSel.value === 'assigneeId' && valueSel.value === '' ? null : valueSel.value };
    if (fieldSel.value === 'assigneeId' && valueSel.value !== '') patch.assigneeId = Number(valueSel.value);
    try {
      const r = await onBatch([...selectedIds], patch);
      if (r && r.failed && r.failed.length) {
        for (const f of r.failed) toast(`${f.message}`, 'error');
      }
      if (r && r.succeeded && r.succeeded.length) {
        toast(`已批量更新 ${r.succeeded.length} 个工作项`);
        selectedIds.clear();
      }
    } catch (err) { alert(err.message || '批量更新失败'); }
  });
  if (clearBtn) clearBtn.addEventListener('click', () => {
    selectedIds.clear();
    renderList(issues, { role, search, filterType, filterPriority, filterAssignee, onEdit, onBatch, members });
  });
}

/* ---------- 子头部 ---------- */
export function renderHeader(project, issues, role) {
  if (!project) {
    $('#boardTitle').textContent = '暂无项目';
    $('#boardMeta').textContent = '点击右上角「新建项目」开始';
    $('#stats').innerHTML = '';
    $('#readonlyTag').hidden = true;
    return;
  }
  $('#boardTitle').textContent = project.name;
  $('#boardTitle').title = canAdmin(role) ? '点击编辑项目信息' : '';
  $('#boardTitle').classList.toggle('editable', canAdmin(role));
  const roleText = ROLE_LABEL[role] || role;
  $('#boardMeta').textContent = `${project.key} · ${issues.length} 个工作项 · 我的角色：${roleText} · 创建于 ${new Date(project.createdAt).toLocaleDateString('zh-CN')}`;
  $('#stats').innerHTML = STATES.map((s) => {
    const n = issues.filter((i) => i.status === s.key).length;
    return `<div class="stat"><div class="n" style="color:${stateColor(s.key)}">${n}</div><div class="l">${s.label}</div></div>`;
  }).join('');
  $('#readonlyTag').hidden = canWrite(role);
}

export function renderProjectSelect(projects, currentId) {
  $('#projectSelect').innerHTML = projects.map((p) =>
    `<option value="${p.id}" ${p.id === currentId ? 'selected' : ''}>${esc(p.name)}（${esc(p.key)}）</option>`).join('');
}

export function renderUserChip(user) {
  const el = $('#userChip');
  if (!user) { el.innerHTML = ''; return; }
  el.innerHTML = `<span class="avatar" style="background:${avatarColor(user.displayName)}">${esc(user.displayName.slice(0, 1).toUpperCase())}</span>
    <span class="name">${esc(user.displayName)}${user.isAdmin ? ' · 系统管理员' : ''}</span>`;
}

/* ---------- 活动流 ---------- */
export function renderActivities(list) {
  const el = $('#activityList');
  if (!list.length) { el.innerHTML = '<div class="empty">暂无活动记录</div>'; return; }
  el.innerHTML = list.map((a) =>
    `<div class="act"><span class="act-dot"></span><div><div class="act-text"><b>${esc(a.actor || '系统')}</b> ${esc(a.detail)}</div><div class="act-time">${timeAgo(a.createdAt)}</div></div></div>`).join('');
}
