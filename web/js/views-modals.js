/* ============================================================
 * FlowDesk PM · 弹窗层：登录后的各种表单（新建/编辑任务、详情、项目、成员、编辑项目）
 * 回调约定：onSubmit(data) 返回 Promise；成功后由调用方刷新页面数据并关闭弹窗
 * ============================================================ */
import {
  $, $$, esc, avatarColor, fmtDate, timeAgo, toast, openModal, closeModal, optionList, fieldSelect,
  typeOptions, priorityOptions, stateOptions, stateLabel, stateColor, typeMeta, prioMeta,
  transitionsOf, ROLE_LABEL, canWrite, META,
} from './ui.js';

function memberPairs(members) {
  return [['', '未指派'], ...members.map((m) => [String(m.userId), m.displayName])];
}
function describeErr(err) {
  if (err && err.details && Array.isArray(err.details.allowed) && err.details.allowed.length) {
    return `${err.message}（允许流转到：${err.details.allowed.map(stateLabel).join('、')}）`;
  }
  return err && err.message ? err.message : '操作失败';
}

/* ---------- 新建任务 ---------- */
export function openCreateModal(ctx, defaultStatus, { onSubmit }) {
  const { project, members, issues, me } = ctx;
  const parentCandidates = issues.filter((i) => i.type === 'epic' || i.type === 'story');
  const parentPairs = [['', '无（作为顶层工作项）'], ...parentCandidates.map((i) => [String(i.id), `${i.key} · ${typeMeta(i.type).label} · ${i.title}`])];
  openModal(`<div class="modal-head"><h2>新建任务</h2><button class="icon-btn" data-close>✕</button></div>
    <form id="createForm"><div class="modal-body">
      <div class="field"><label>标题 *</label><input name="title" required placeholder="例如：实现客户列表导出"></div>
      <div class="grid2">
        ${fieldSelect('类型', 'type', typeOptions(), 'task')}
        ${fieldSelect('优先级', 'priority', priorityOptions(), 'mid')}
      </div>
      <div class="grid2">
        ${fieldSelect('负责人', 'assigneeId', memberPairs(members), String(me.id))}
        <div class="field"><label>故事点</label><input name="storyPoints" type="number" min="0" step="1" value="0"></div>
      </div>
      <div class="grid2">
        ${fieldSelect('初始状态', 'status', stateOptions(), defaultStatus || 'todo')}
        ${fieldSelect('父工作项（层级）', 'parentId', parentPairs, '')}
      </div>
      <div class="grid2">
        <div class="field"><label>截止日</label><input name="dueDate" type="date"></div>
        <div class="field"><label>标签（逗号分隔）</label><input name="labels" placeholder="如：前端, 性能"></div>
      </div>
      <div class="field"><label>描述</label><textarea name="desc" placeholder="补充说明（可选，可用 @用户名 提及同事）"></textarea></div>
    </div><div class="modal-foot">
      <button type="button" class="btn btn-ghost" data-close>取消</button>
      <button class="btn btn-primary" type="submit">创建任务</button>
    </div></form>`);
  const form = $('#createForm');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const data = {
      projectId: project.id,
      title: String(f.get('title') || '').trim(),
      type: f.get('type'), priority: f.get('priority'), status: f.get('status'),
      assigneeId: f.get('assigneeId') ? Number(f.get('assigneeId')) : null,
      storyPoints: Number(f.get('storyPoints')) || 0,
      parentId: f.get('parentId') ? Number(f.get('parentId')) : null,
      dueDate: f.get('dueDate') || null,
      description: String(f.get('desc') || '').trim(),
      labels: String(f.get('labels') || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    };
    try {
      await onSubmit(data);
      closeModal();
    } catch (err) {
      alert(describeErr(err));
    }
  };
}

/* ---------- 任务详情 ---------- */
export function openDetailModal(detail, ctx, handlers) {
  const { members, issues, me } = ctx;
  const { onSave, onTransition, onComment, onDelete, onDeleteComment, onOpenIssue, canWrite: writable } = handlers;
  const issue = detail;
  const t = typeMeta(issue.type);
  const readonly = !writable;
  const chips = ['todo', 'in_progress', 'review', 'done'].map((k) => {
    const active = k === issue.status;
    const allowed = active || transitionsOf(issue.status).includes(k);
    return `<button type="button" class="status-chip ${active ? 'active' : ''}" data-state="${k}"
      ${allowed && !readonly ? '' : 'disabled'}
      style="color:${allowed ? stateColor(k) : 'var(--text-3)'};background:${active ? 'var(--surface-2)' : 'transparent'};${allowed ? '' : 'opacity:.45;cursor:not-allowed'}">${stateLabel(k)}</button>`;
  }).join('');

  const parentOpts = [['', '无（作为顶层工作项）'], ...issues
    .filter((i) => i.id !== issue.id && (i.type === 'epic' || i.type === 'story'))
    .map((i) => [String(i.id), `${i.key} · ${typeMeta(i.type).label} · ${i.title}`])];

  const activityRows = (issue.activities || []).map((a) =>
    `<div class="act"><span class="act-dot"></span><div><div class="act-text"><b>${esc(a.actor || '系统')}</b> ${esc(a.detail)}</div><div class="act-time">${timeAgo(a.createdAt)}</div></div></div>`).join('');

  const commentRows = (issue.comments || []).map((c) => {
    const canDel = !readonly && (c.authorId === me.id || ctx.role === 'admin');
    return `<div class="comment">
      <span class="avatar" style="background:${avatarColor(c.author)};margin-top:2px">${esc((c.author || '?').slice(0, 1).toUpperCase())}</span>
      <div style="flex:1"><div class="c-meta"><b>${esc(c.author)}</b> · ${timeAgo(c.createdAt)}${canDel ? ` · <button type="button" class="link-danger" data-del-comment="${c.id}" style="font-size:11px">删除</button>` : ''}</div><div class="c-body">${esc(c.body)}</div></div>
    </div>`;
  }).join('') || '<div class="empty" style="padding:12px 0">暂无评论</div>';

  const ciBanner = issue.ciStatus === 'failure'
    ? `<div class="ci-banner ci-failure">✕ CI 构建失败${issue.ciUrl ? ` · <a href="${esc(issue.ciUrl)}" target="_blank" rel="noopener">查看构建日志 ↗</a>` : ''} —— 请修复后重新推送</div>`
    : issue.ciStatus === 'pending'
      ? `<div class="ci-banner ci-pending">● CI 构建中${issue.ciUrl ? ` · <a href="${esc(issue.ciUrl)}" target="_blank" rel="noopener">查看构建 ↗</a>` : ''}</div>`
      : issue.ciStatus === 'success'
        ? `<div class="ci-banner ci-success">✓ CI 构建通过${issue.ciUrl ? ` · <a href="${esc(issue.ciUrl)}" target="_blank" rel="noopener">查看构建 ↗</a>` : ''}</div>`
        : '';
  const linkRow = issue.linkUrl
    ? `<div class="link-line">关联链接：<a href="${esc(issue.linkUrl)}" target="_blank" rel="noopener">${esc(issue.linkUrl)} ↗</a></div>`
    : '';

  const kidsRows = (issue.children || []).map((c) =>
    `<div class="kid-row" data-kid="${c.id}">
      <span class="type-badge ${typeMeta(c.type).cls}">${typeMeta(c.type).glyph}</span>
      <b style="font-size:11px;color:var(--text-3)">${esc(c.key)}</b>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.title)}</span>
      <span class="state-tag state-${c.status}">${stateLabel(c.status)}</span>
    </div>`).join('');

  openModal(`<div class="modal-head">
      <h2><span class="type-badge ${t.cls}" style="display:inline-grid;vertical-align:-3px;margin-right:6px">${t.glyph}</span>${esc(issue.key)} · 任务详情</h2>
      <button class="icon-btn" data-close>✕</button>
    </div>
    <form id="detailForm"><div class="modal-body">
      ${ciBanner}
      ${linkRow}
      ${issue.parent ? `<div class="parent-line">父工作项：<a id="parentLink" data-id="${issue.parent.id}">${esc(issue.parent.key)} · ${esc(issue.parent.title)}</a></div>` : ''}
      <div class="field"><label>标题</label><input name="title" value="${esc(issue.title)}" required ${readonly ? 'disabled' : ''}></div>
      <div style="font-size:12px;font-weight:600;color:var(--text-2);margin-bottom:8px">状态流转（点击切换，非法跳转会被拦截）</div>
      <div class="detail-status">${chips}</div>
      ${readonly ? '<div class="hint-box">你当前是<b>访客（只读）</b>角色，不能编辑或流转此工作项。</div>' : ''}
      <div class="grid2">
        ${fieldSelect('类型', 'type', typeOptions(), issue.type, readonly ? 'disabled' : '')}
        ${fieldSelect('优先级', 'priority', priorityOptions(), issue.priority, readonly ? 'disabled' : '')}
      </div>
      <div class="grid2">
        ${fieldSelect('负责人', 'assigneeId', memberPairs(members), String(issue.assigneeId ?? ''), readonly ? 'disabled' : '')}
        <div class="field"><label>故事点</label><input name="storyPoints" type="number" min="0" value="${issue.storyPoints || 0}" ${readonly ? 'disabled' : ''}></div>
      </div>
      <div class="grid2">
        <div class="field"><label>截止日</label><input name="dueDate" type="date" value="${issue.dueDate ? esc(issue.dueDate) : ''}" ${readonly ? 'disabled' : ''}></div>
        ${fieldSelect('父工作项', 'parentId', parentOpts, issue.parentId != null ? String(issue.parentId) : '', readonly ? 'disabled' : '')}
      </div>
      <div class="field"><label>标签（逗号分隔，如：前端, 性能）</label><input name="labels" value="${esc((issue.labels || []).join(', '))}" placeholder="输入标签，用逗号分隔" ${readonly ? 'disabled' : ''}></div>
      <div class="field"><label>描述</label><textarea name="desc" ${readonly ? 'disabled' : ''}>${esc(issue.description || '')}</textarea></div>

      ${kidsRows ? `<div class="section-title">子工作项 <span class="n">${(issue.children || []).length}</span></div><div class="kids-list">${kidsRows}</div>` : ''}

      <div class="section-title">评论 <span class="n">${(issue.comments || []).length}</span></div>
      ${commentRows}
      ${readonly ? '' : `<div class="comment-form">
        <textarea id="commentInput" placeholder="写下评论…（输入 @用户名 提及成员，被提及者会收到通知）"></textarea>
        <button type="button" class="btn btn-ghost btn-sm" id="commentBtn">发表</button>
      </div>`}

      <div class="section-title">动态 <span class="n">${(issue.activities || []).length}</span></div>
      <div class="act-list">${activityRows || '<div class="empty" style="padding:12px 0">暂无动态</div>'}</div>
    </div>
    <div class="modal-foot">
      ${readonly ? '' : '<button type="button" class="link-danger" id="deleteBtn" style="margin-right:auto">删除任务</button>'}
      <button type="button" class="btn btn-ghost" data-close>关闭</button>
      ${readonly ? '' : '<button class="btn btn-primary" type="submit">保存</button>'}
    </div></form>`);

  const form = $('#detailForm');
  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (readonly) return;
      const f = new FormData(form);
      const data = {
        title: String(f.get('title') || '').trim(),
        type: f.get('type'), priority: f.get('priority'),
        assigneeId: f.get('assigneeId') ? Number(f.get('assigneeId')) : null,
        storyPoints: Number(f.get('storyPoints')) || 0,
        dueDate: f.get('dueDate') || null,
        parentId: f.get('parentId') ? Number(f.get('parentId')) : null,
        description: String(f.get('desc') || '').trim(),
        labels: String(f.get('labels') || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      };
      try { await onSave(data); } catch (err) { alert(describeErr(err)); }
    };
  }

  // 删除评论（本人或管理员）
  $$('[data-del-comment]', $('#modalBox')).forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm('确认删除这条评论？')) return;
      try { await handlers.onDeleteComment(Number(btn.dataset.delComment)); } catch (err) { alert(describeErr(err)); }
    };
  });

  $$('.status-chip:not([disabled])', $('#modalBox')).forEach((chip) => {
    chip.onclick = async () => {
      const to = chip.dataset.state;
      if (to === issue.status) return;
      try { await onTransition(to); } catch (err) { alert(describeErr(err)); }
    };
  });

  const commentBtn = $('#commentBtn');
  if (commentBtn) {
    commentBtn.onclick = async () => {
      const input = $('#commentInput');
      const text = (input.value || '').trim();
      if (!text) { input.focus(); return; }
      try { await onComment(text); } catch (err) { alert(describeErr(err)); }
    };
  }

  const del = $('#deleteBtn');
  if (del) {
    del.onclick = async () => {
      if (!confirm(`确认删除 ${issue.key}？此操作不可撤销。`)) return;
      try { await onDelete(); } catch (err) { alert(describeErr(err)); }
    };
  }
  $$('.kid-row', $('#modalBox')).forEach((row) => {
    row.onclick = () => onOpenIssue && onOpenIssue(Number(row.dataset.kid));
  });
  const pl = $('#parentLink');
  if (pl) pl.onclick = () => onOpenIssue && onOpenIssue(Number(pl.dataset.id));
}

/* ---------- 新建项目 ---------- */
export function openProjectModal({ onSubmit }) {
  openModal(`<div class="modal-head"><h2>新建项目</h2><button class="icon-btn" data-close>✕</button></div>
    <form id="projectForm"><div class="modal-body">
      <div class="field"><label>项目名称 *</label><input name="name" required placeholder="例如：订单中心"></div>
      <div class="field"><label>项目标识 Key *</label><input name="key" required maxlength="8" placeholder="例如：ORD" style="text-transform:uppercase" pattern="[A-Za-z][A-Za-z0-9]{1,7}" title="2–8 位大写字母或数字，且以字母开头"></div>
      <div class="field"><label>可见性</label><select name="visibility">
        <option value="private">私有（仅项目成员可见）</option>
        <option value="public">公开（所有登录用户可读）</option>
      </select></div>
      <div class="field"><label>描述</label><textarea name="desc" placeholder="项目简介（可选）"></textarea></div>
    </div><div class="modal-foot">
      <button type="button" class="btn btn-ghost" data-close>取消</button>
      <button class="btn btn-primary" type="submit">创建项目</button>
    </div></form>`);
  const form = $('#projectForm');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const key = String(f.get('key') || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{1,7}$/.test(key)) { alert('项目标识键需为 2–8 位大写字母或数字，且以字母开头'); return; }
    try {
      await onSubmit({ name: String(f.get('name') || '').trim(), key, description: String(f.get('desc') || '').trim(), visibility: f.get('visibility') });
      closeModal();
    } catch (err) { alert(describeErr(err)); }
  };
}

/* ---------- 编辑项目 ---------- */
export function openEditProjectModal(project, { onSubmit }) {
  openModal(`<div class="modal-head"><h2>编辑项目</h2><button class="icon-btn" data-close>✕</button></div>
    <form id="editProjectForm"><div class="modal-body">
      <div class="field"><label>项目名称 *</label><input name="name" required value="${esc(project.name)}"></div>
      <div class="field"><label>项目标识 Key</label><input value="${esc(project.key)}" disabled></div>
      <div class="field"><label>可见性</label><select name="visibility">
        <option value="private" ${project.visibility === 'private' ? 'selected' : ''}>私有（仅项目成员可见）</option>
        <option value="public" ${project.visibility === 'public' ? 'selected' : ''}>公开（所有登录用户可读）</option>
      </select></div>
      <div class="field"><label>描述</label><textarea name="desc">${esc(project.description || '')}</textarea></div>
    </div><div class="modal-foot">
      <button type="button" class="btn btn-ghost" data-close>取消</button>
      <button class="btn btn-primary" type="submit">保存</button>
    </div></form>`);
  const form = $('#editProjectForm');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    try {
      await onSubmit({ name: String(f.get('name') || '').trim(), description: String(f.get('desc') || '').trim(), visibility: f.get('visibility') });
      closeModal();
    } catch (err) { alert(describeErr(err)); }
  };
}

/* ---------- 集成设置（GitHub / 通用 CI Webhook） ---------- */
export function openIntegrationModal(info, { onReset, onClose }) {
  const copyBtn = (id, val) => `<button type="button" class="btn btn-ghost btn-sm" data-copy="${id}">复制</button>`;
  openModal(`<div class="modal-head"><h2>集成设置</h2><button class="icon-btn" data-close>✕</button></div>
    <div class="modal-body">
      <div class="hint-box">按约定格式在提交信息 / PR 标题中写入 <b>#${esc(info.projectKey)}-编号</b>（如 <b>#${esc(info.projectKey)}-1</b>），GitHub Webhook 会自动关联工作项；CI 构建状态可通过 GitHub <b>check_run</b> 事件或通用 Webhook 回写。</div>
      <div class="section-title">Webhook 入口</div>
      <div class="field"><label>GitHub Webhook 地址（POST，事件 push / pull_request / check_run / status）</label>
        <div class="copy-row"><input id="ghUrl" readonly value="${esc(info.githubUrl)}">${copyBtn('ghUrl', info.githubUrl)}</div>
      </div>
      <div class="field"><label>通用 CI Webhook 地址（POST JSON：{ keys, status, url, note }）</label>
        <div class="copy-row"><input id=whUrl readonly value="${esc(info.webhookUrl)}">${copyBtn('whUrl', info.webhookUrl)}</div>
      </div>
      <div class="field"><label>Webhook 密钥（请求头 X-FlowDesk-Token；如留空则不校验）</label>
        <div class="copy-row"><input id="whSecret" readonly value="${esc(info.secret)}">${copyBtn('whSecret', info.secret)}</div>
      </div>
      <div class="section-title">通用 Webhook 示例</div>
      <pre class="code-block">curl -X POST ${esc(info.webhookUrl)} \\
  -H "Content-Type: application/json" \\
  -H "X-FlowDesk-Token: ${esc(info.secret)}" \\
  -d '{"keys":["${esc(info.projectKey)}-1"],"status":"failure","url":"https://ci.example.com/build/42","note":"单元测试失败"}'</pre>
      <div class="field"><label>可回写状态</label>
        <div class="hint-box" style="margin-bottom:0">success（通过）/ failure（失败，工作项卡片与详情页会红色提示）/ pending（构建中）</div>
      </div>
    </div>
    <div class="modal-foot">
      <button type="button" class="link-danger" id="resetSecretBtn" style="margin-right:auto">重置密钥</button>
      <button type="button" class="btn btn-ghost" data-close>关闭</button>
    </div>`);
  const box = $('#modalBox');
  $$('[data-copy]', box).forEach((b) => {
    b.onclick = async () => {
      const input = $('#' + b.dataset.copy, box);
      try {
        await navigator.clipboard.writeText(input.value);
        toast('已复制到剪贴板');
      } catch {
        input.select(); document.execCommand && document.execCommand('copy'); toast('已复制');
      }
    };
  });
  const reset = $('#resetSecretBtn', box);
  if (reset) reset.onclick = async () => {
    if (!confirm('重置后旧密钥立即失效，确认继续？')) return;
    try { await onReset(); } catch (err) { alert(describeErr(err)); }
  };
}

/* ---------- 统计报表（周期时间与吞吐量） ---------- */
export function openReportModal(report, project) {
  const maxDay = Math.max(1, ...report.throughput.map((d) => d.n));
  const bars = report.throughput.length
    ? report.throughput.map((d) => `<div class="bar-col" title="${esc(d.day)}：${d.n} 个"><i style="height:${Math.max(6, Math.round(d.n / maxDay * 100))}%"></i><span>${esc(d.day.slice(5))}</span></div>`).join('')
    : '<div class="empty" style="padding:16px 0">近 30 天暂无完成记录</div>';
  const statusRows = Object.entries(report.byStatus).map(([k, n]) =>
    `<div class="r-row"><span class="state-tag state-${k}">${stateLabel(k)}</span><span class="spacer"></span><b>${n}</b></div>`).join('');
  const typeRows = Object.entries(report.byType).map(([k, n]) => {
    const t = typeMeta(k);
    return `<div class="r-row"><span class="kind-tag ${t.kind}">${t.label}</span><span class="spacer"></span><b>${n}</b></div>`;
  }).join('');
  openModal(`<div class="modal-head"><h2>${esc(project.name)} · 统计报表</h2><button class="icon-btn" data-close>✕</button></div>
    <div class="modal-body">
      <div class="report-cards">
        <div class="rcard"><div class="rc-n">${report.total}</div><div class="rc-l">工作项总数</div></div>
        <div class="rcard"><div class="rc-n">${report.doneCount}</div><div class="rc-l">已完成</div></div>
        <div class="rcard"><div class="rc-n">${report.avgCycleHours != null ? report.avgCycleHours + ' h' : '—'}</div><div class="rc-l">平均周期时间（创建→完成）</div></div>
      </div>
      <div class="section-title">近 30 天吞吐量（每日完成数）</div>
      <div class="throughput">${bars}</div>
      <div class="grid2" style="margin-top:14px">
        <div><div class="section-title">按状态分布</div>${statusRows}</div>
        <div><div class="section-title">按类型分布</div>${typeRows}</div>
      </div>
    </div>
    <div class="modal-foot"><button type="button" class="btn btn-ghost" data-close>关闭</button></div>`);
}

/* ---------- 成员与权限 ---------- */
export function openMembersModal({ project, members, allUsers, myRole, meId, onAdd, onRole, onRemove }) {
  const admin = myRole === 'admin';
  const memberIds = new Set(members.map((m) => m.userId));
  const candidates = allUsers.filter((u) => !memberIds.has(u.id));
  const rows = members.map((m) => `
    <div class="member-row">
      <span class="avatar" style="background:${avatarColor(m.displayName)}">${esc(m.displayName.slice(0, 1).toUpperCase())}</span>
      <div><div class="m-name">${esc(m.displayName)}</div><div class="m-sub">@${esc(m.username)}${m.isAdmin ? ' · 系统管理员' : ''}</div></div>
      <span class="spacer"></span>
      ${admin && m.userId !== meId
        ? `<select data-uid="${m.userId}">${optionList(Object.entries(ROLE_LABEL), m.role)}</select>
           <button class="link-danger" data-remove="${m.userId}">移除</button>`
        : `<span class="role-tag role-${m.role}">${ROLE_LABEL[m.role] || m.role}</span>`}
    </div>`).join('') || '<div class="empty">暂无成员</div>';

  openModal(`<div class="modal-head"><h2>成员与权限</h2><button class="icon-btn" data-close>✕</button></div>
    <div class="modal-body">
      <div class="hint-box">角色说明：<b>管理员</b> 可管理成员与项目；<b>成员</b> 可创建 / 编辑工作项与评论；<b>访客</b> 只读。</div>
      ${rows}
      ${admin ? `<div class="section-title">添加成员</div>
        <div style="display:flex;gap:8px">
          <select id="addMemberSelect" style="flex:1;border:1px solid var(--border-strong);border-radius:8px;padding:8px 10px">
            ${candidates.length ? candidates.map((u) => `<option value="${u.id}">${esc(u.displayName)}（@${esc(u.username)}）</option>`).join('') : '<option value="">没有可添加的用户</option>'}
          </select>
          <select id="addMemberRole" style="width:110px;border:1px solid var(--border-strong);border-radius:8px;padding:8px 10px">
            ${optionList(Object.entries(ROLE_LABEL), 'member')}
          </select>
          <button class="btn btn-primary btn-sm" id="addMemberBtn" ${candidates.length ? '' : 'disabled'}>添加</button>
        </div>` : ''}
    </div>`);

  const box = $('#modalBox');
  $$('select[data-uid]', box).forEach((sel) => {
    sel.onchange = async () => {
      try { await onRole(Number(sel.dataset.uid), sel.value); } catch (err) { alert(describeErr(err)); }
    };
  });
  $$('[data-remove]', box).forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm('确认将该成员移出项目？')) return;
      try { await onRemove(Number(btn.dataset.remove)); } catch (err) { alert(describeErr(err)); }
    };
  });
  const addBtn = $('#addMemberBtn', box);
  if (addBtn) {
    addBtn.onclick = async () => {
      const uid = Number($('#addMemberSelect', box).value);
      const role = $('#addMemberRole', box).value;
      if (!uid) return;
      try { await onAdd(uid, role); } catch (err) { alert(describeErr(err)); }
    };
  }
}
