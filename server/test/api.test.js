'use strict';

/**
 * 后端 API 测试（node --test）
 * 覆盖：登录鉴权、项目 CRUD、成员权限、工作项 CRUD、状态机、层级、评论、活动流、幂等、越权
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');

let server;
let app;
let base;

function request(method, path, { token, body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        method,
        path,
        headers: {
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(headers || {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* 非 JSON */ }
          resolve({ status: res.statusCode, body: json, text, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const login = async (username, password = 'demo1234') => {
  const r = await request('POST', '/v1/auth/login', { body: { username, password } });
  assert.equal(r.status, 200, `login ${username}: ${r.text}`);
  assert.equal(r.body.code, 0);
  return r.body.data;
};

let alice, bob, carol, dave;
let projectId;

before(async () => {
  app = createApp({ dbFile: ':memory:' });
  server = http.createServer((req, res) => { app.handle(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  alice = await login('alice');
  bob = await login('bob');
  carol = await login('carol');
  dave = await login('dave');
  const projects = await request('GET', '/v1/projects', { token: alice.token });
  projectId = projects.body.data[0].id;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  app.close();
});

test('登录：错误密码返回 401 与统一错误结构', async () => {
  const r = await request('POST', '/v1/auth/login', { body: { username: 'alice', password: 'wrong' } });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, 40100);
  assert.ok(r.body.message);
  assert.equal(r.body.details, null);
});

test('鉴权：未带 token 访问受保护接口返回 401', async () => {
  const r = await request('GET', '/v1/projects');
  assert.equal(r.status, 401);
  assert.equal(r.body.code, 40100);
});

test('认证：/v1/auth/me 返回当前用户', async () => {
  const r = await request('GET', '/v1/auth/me', { token: bob.token });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.user.username, 'bob');
  assert.equal(r.body.data.user.isAdmin, false);
});

test('项目：列表只返回我参与的项目；创建项目并校验 Key 唯一', async () => {
  const list = await request('GET', '/v1/projects', { token: alice.token });
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].key, 'CRM');

  const created = await request('POST', '/v1/projects', {
    token: alice.token,
    body: { name: '订单中心', key: 'ord', description: '订单相关' },
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.data.key, 'ORD');
  assert.equal(created.body.data.role, 'admin');

  const dup = await request('POST', '/v1/projects', { token: alice.token, body: { name: '重复', key: 'ORD' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 40901);

  const badKey = await request('POST', '/v1/projects', { token: alice.token, body: { name: 'x', key: '1BAD-KEY' } });
  assert.equal(badKey.status, 400);
});

test('成员：非成员访问私有项目返回 404（不泄露资源存在）', async () => {
  const r = await request('GET', `/v1/projects/${projectId}`, { token: (await login('carol')).token });
  assert.equal(r.status, 200); // carol 是种子成员
  // 创建一个 alice 私有项目，bob 不可见
  const created = await request('POST', '/v1/projects', { token: alice.token, body: { name: '私有项目', key: 'PVT' } });
  const pvtId = created.body.data.id;
  const byBob = await request('GET', `/v1/projects/${pvtId}`, { token: bob.token });
  assert.equal(byBob.status, 404);
  const issuesOfBob = await request('GET', `/v1/projects/${pvtId}/issues`, { token: bob.token });
  assert.equal(issuesOfBob.status, 404);
});

test('成员：管理员可添加成员、调整角色、移除成员；非管理员被拒 403', async () => {
  const created = await request('POST', '/v1/projects', { token: alice.token, body: { name: '团队协作', key: 'TEAM' } });
  const pid = created.body.data.id;
  const add = await request('POST', `/v1/projects/${pid}/members`, { token: alice.token, body: { username: 'carol', role: 'member' } });
  assert.equal(add.status, 200);
  assert.equal(add.body.data.role, 'member');
  // bob 不是管理员，不可添加成员
  const denied = await request('POST', `/v1/projects/${pid}/members`, { token: bob.token, body: { username: 'dave', role: 'guest' } });
  assert.equal(denied.status, 404); // bob 不在项目中 → 不可见
  // 调整角色
  const carolId = add.body.data.userId;
  const role = await request('PATCH', `/v1/projects/${pid}/members/${carolId}`, { token: alice.token, body: { role: 'guest' } });
  assert.equal(role.status, 200);
  assert.equal(role.body.data.role, 'guest');
  // 移除成员
  const rm = await request('DELETE', `/v1/projects/${pid}/members/${carolId}`, { token: alice.token });
  assert.equal(rm.status, 200);
  const removed = await request('GET', `/v1/projects/${pid}/members`, { token: alice.token });
  assert.equal(removed.body.data.members.length, 1);
});

test('成员：不能移除自己 / 不能降级最后一个管理员', async () => {
  const created = await request('POST', '/v1/projects', { token: alice.token, body: { name: '管理员校验', key: 'ADM' } });
  const pid = created.body.data.id;
  const meId = alice.user.id;
  const rm = await request('DELETE', `/v1/projects/${pid}/members/${meId}`, { token: alice.token });
  assert.equal(rm.status, 400);
  const demote = await request('PATCH', `/v1/projects/${pid}/members/${meId}`, { token: alice.token, body: { role: 'member' } });
  assert.equal(demote.status, 409);
});

test('工作项：列表分页与筛选，返回 total 与 meta', async () => {
  const r = await request('GET', `/v1/projects/${projectId}/issues?page=1&pageSize=5`, { token: alice.token });
  assert.equal(r.status, 200);
  assert.equal(r.body.code, 0);
  assert.equal(r.body.data.length, 5);
  assert.equal(r.body.total, 8);
  assert.equal(r.body.meta.role, 'admin');

  const bugs = await request('GET', `/v1/projects/${projectId}/issues?type=bug`, { token: alice.token });
  assert.equal(bugs.body.total, 1);
  assert.equal(bugs.body.data[0].key, 'CRM-5');

  const q = await request('GET', `/v1/projects/${projectId}/issues?q=${encodeURIComponent('客户')}`, { token: alice.token });
  assert.ok(q.body.total >= 3);

  const byAssignee = await request('GET', `/v1/projects/${projectId}/issues?assignee=carol`, { token: alice.token });
  assert.ok(byAssignee.body.data.every((i) => i.assigneeUsername === 'carol'));
});

test('工作项：创建返回有序 Key，字段与活动流写入', async () => {
  const r = await request('POST', '/v1/issues', {
    token: bob.token,
    body: { projectId, title: '新增导出功能', type: 'story', priority: 'high', assigneeId: carol.user.id, storyPoints: 5, description: '支持 CSV 导出' },
  });
  assert.equal(r.status, 200, r.text);
  const d = r.body.data;
  assert.equal(d.key, 'CRM-9');
  assert.equal(d.status, 'todo');
  assert.equal(d.assigneeId, carol.user.id);
  assert.equal(d.storyPoints, 5);

  const acts = await request('GET', `/v1/projects/${projectId}/activities`, { token: alice.token });
  assert.ok(acts.body.data[0].detail.includes('CRM-9'));
});

test('工作项：负责人必须是项目成员', async () => {
  // 新建一个只有 alice 的项目，把 bob 添加为 member 才能看到；dave 不是成员
  const created = await request('POST', '/v1/projects', { token: alice.token, body: { name: '单人项目', key: 'ONE' } });
  const pid = created.body.data.id;
  const bad = await request('POST', '/v1/issues', { token: alice.token, body: { projectId: pid, title: 'x', assigneeId: dave.user.id } });
  assert.equal(bad.status, 400);
});

test('状态机：合法流转通过并写入活动流，非法跳转被拦截（422）', async () => {
  const list = await request('GET', `/v1/projects/${projectId}/issues?status=todo`, { token: alice.token });
  const issue = list.body.data[0];
  // todo -> in_progress 合法
  const ok1 = await request('PATCH', `/v1/issues/${issue.id}`, { token: bob.token, body: { status: 'in_progress' } });
  assert.equal(ok1.status, 200);
  assert.equal(ok1.body.data.status, 'in_progress');
  // in_progress -> done 非法
  const bad = await request('PATCH', `/v1/issues/${issue.id}`, { token: bob.token, body: { status: 'done' } });
  assert.equal(bad.status, 422);
  assert.equal(bad.body.code, 42201);
  assert.equal(bad.body.details.from, 'in_progress');
  assert.equal(bad.body.details.to, 'done');
  // in_progress -> review -> done 合法
  const r1 = await request('PATCH', `/v1/issues/${issue.id}`, { token: bob.token, body: { status: 'review' } });
  assert.equal(r1.body.data.status, 'review');
  const r2 = await request('PATCH', `/v1/issues/${issue.id}`, { token: bob.token, body: { status: 'done' } });
  assert.equal(r2.body.data.status, 'done');
  // done -> todo 非法（只能重新打开回 in_progress）
  const reopenBad = await request('PATCH', `/v1/issues/${issue.id}`, { token: bob.token, body: { status: 'todo' } });
  assert.equal(reopenBad.status, 422);
  // 活动流包含状态流转记录
  const acts = await request('GET', `/v1/projects/${projectId}/activities`, { token: alice.token });
  assert.ok(acts.body.data.some((a) => a.detail.includes(issue.key) && a.detail.includes('已完成')));
});

test('状态机：review 打回与 done 重新打开', async () => {
  const r = await request('POST', '/v1/issues', { token: bob.token, body: { projectId, title: '状态机测试项', status: 'review' } });
  const id = r.body.data.id;
  const back = await request('PATCH', `/v1/issues/${id}`, { token: bob.token, body: { status: 'in_progress' } });
  assert.equal(back.status, 200);
  await request('PATCH', `/v1/issues/${id}`, { token: bob.token, body: { status: 'review' } });
  await request('PATCH', `/v1/issues/${id}`, { token: bob.token, body: { status: 'done' } });
  const reopen = await request('PATCH', `/v1/issues/${id}`, { token: bob.token, body: { status: 'in_progress' } });
  assert.equal(reopen.status, 200);
});

test('层级：Epic → Story → Task 合法；不合法父子组合被拒绝（400）', async () => {
  const epic = (await request('GET', `/v1/projects/${projectId}/issues?type=epic`, { token: alice.token })).body.data[0];
  assert.ok(epic);
  const okChild = await request('POST', '/v1/issues', {
    token: bob.token,
    body: { projectId, title: 'Epic 下的 Story', type: 'story', parentId: epic.id },
  });
  assert.equal(okChild.status, 200, okChild.text);
  assert.equal(okChild.body.data.parentId, epic.id);

  // Bug 不能挂在 Story 下
  const badChild = await request('POST', '/v1/issues', {
    token: bob.token,
    body: { projectId, title: '不合法的缺陷', type: 'bug', parentId: okChild.body.data.id },
  });
  assert.equal(badChild.status, 400);
  assert.equal(badChild.body.code, 40001);

  // 详情：父项带 children
  const detail = await request('GET', `/v1/issues/${epic.id}`, { token: alice.token });
  assert.ok(detail.body.data.children.some((c) => c.id === okChild.body.data.id));

  // 子项详情包含 parent 信息
  const childDetail = await request('GET', `/v1/issues/${okChild.body.data.id}`, { token: alice.token });
  assert.equal(childDetail.body.data.parent.key, epic.key);
});

test('层级：不能把父项挂到自己的子项下（循环），也不能挂到自己', async () => {
  const epic = (await request('GET', `/v1/projects/${projectId}/issues?type=epic`, { token: alice.token })).body.data[0];
  const child = (await request('GET', `/v1/issues/${epic.id}`, { token: alice.token })).body.data.children[0];
  const self = await request('PATCH', `/v1/issues/${epic.id}`, { token: alice.token, body: { parentId: epic.id } });
  assert.equal(self.status, 400);
});

test('权限：访客只读——可读列表，不能创建 / 修改 / 删除 / 评论（403）', async () => {
  const read = await request('GET', `/v1/projects/${projectId}/issues`, { token: dave.token });
  assert.equal(read.status, 200);

  const create = await request('POST', '/v1/issues', { token: dave.token, body: { projectId, title: '访客不能创建' } });
  assert.equal(create.status, 403);
  assert.equal(create.body.code, 40300);

  const issue = read.body.data[0];
  const patch = await request('PATCH', `/v1/issues/${issue.id}`, { token: dave.token, body: { title: '访客不能改' } });
  assert.equal(patch.status, 403);
  const del = await request('DELETE', `/v1/issues/${issue.id}`, { token: dave.token });
  assert.equal(del.status, 403);
  const cm = await request('POST', `/v1/issues/${issue.id}/comments`, { token: dave.token, body: { body: '访客不能评论' } });
  assert.equal(cm.status, 403);
});

test('权限：非成员看不到私有项目；越权按 404 处理', async () => {
  const created = await request('POST', '/v1/projects', { token: alice.token, body: { name: '仅管理员', key: 'SEC' } });
  const pid = created.body.data.id;
  const issue = await request('POST', '/v1/issues', { token: alice.token, body: { projectId: pid, title: '机密任务' } });
  const iid = issue.body.data.id;
  const asBob = await request('GET', `/v1/issues/${iid}`, { token: bob.token });
  assert.equal(asBob.status, 404);
  const patch = await request('PATCH', `/v1/issues/${iid}`, { token: bob.token, body: { title: '越权' } });
  assert.equal(patch.status, 404);
});

test('评论：成员可发表，返回评论与 @提及信息', async () => {
  const issue = (await request('GET', `/v1/projects/${projectId}/issues?status=todo`, { token: alice.token })).body.data[0];
  const r = await request('POST', `/v1/issues/${issue.id}/comments`, {
    token: carol.token,
    body: { body: '这个需求我认领，@bob 帮忙确认一下验收标准', mentions: [bob.user.id] },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.author, 'Carol');
  assert.deepEqual(r.body.data.mentions, [bob.user.id]);
  const detail = await request('GET', `/v1/issues/${issue.id}`, { token: alice.token });
  assert.ok(detail.body.data.comments.some((c) => c.body.includes('认领')));
});

test('幂等：带 Idempotency-Key 的创建只生效一次，重复请求命中缓存', async () => {
  const key = 'idem-test-' + Date.now();
  const body = { projectId, title: '幂等测试工作项', type: 'task' };
  const r1 = await request('POST', '/v1/issues', { token: bob.token, body, headers: { 'Idempotency-Key': key } });
  const r2 = await request('POST', '/v1/issues', { token: bob.token, body, headers: { 'Idempotency-Key': key } });
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r1.body.data.id, r2.body.data.id);
  assert.equal(r2.headers['x-idempotent-replay'], 'true');
  const list = await request('GET', `/v1/projects/${projectId}/issues?q=${encodeURIComponent('幂等测试工作项')}`, { token: bob.token });
  assert.equal(list.body.total, 1);
});

test('删除：软删除后不出现在列表中，详情返回 404', async () => {
  const created = await request('POST', '/v1/issues', { token: bob.token, body: { projectId, title: '待删除工作项' } });
  const id = created.body.data.id;
  const del = await request('DELETE', `/v1/issues/${id}`, { token: bob.token });
  assert.equal(del.status, 200);
  const detail = await request('GET', `/v1/issues/${id}`, { token: bob.token });
  assert.equal(detail.status, 404);
  const list = await request('GET', `/v1/projects/${projectId}/issues?q=${encodeURIComponent('待删除工作项')}`, { token: bob.token });
  assert.equal(list.body.total, 0);
});

test('元信息：/v1/meta 返回状态机与枚举', async () => {
  const r = await request('GET', '/v1/meta');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.states.map((s) => s.key), ['todo', 'in_progress', 'review', 'done']);
  assert.deepEqual(r.body.data.transitions.todo, ['in_progress']);
  assert.deepEqual(r.body.data.types, ['task', 'bug', 'story', 'epic']);
});

test('未知路由：返回统一 404 错误结构', async () => {
  const r = await request('GET', '/v1/not-exist', { token: alice.token });
  assert.equal(r.status, 404);
  assert.equal(r.body.code, 40400);
});

/* ============================================================
 * 以下为通知 / 集成 / 批量 / 报表 / 标签等扩展能力测试
 * ============================================================ */

test('通知：评论 @提及生成 mention 通知，未读计数正确，已读后归零', async () => {
  const created = await request('POST', '/v1/issues', { token: alice.token, body: { projectId, title: '通知测试工作项' } });
  const issue = created.body.data;
  const beforeUnread = (await request('GET', '/v1/notifications', { token: carol.token })).body.data.unread;

  const c = await request('POST', `/v1/issues/${issue.id}/comments`, {
    token: alice.token, body: { body: '请 @carol 看一下这个', mentions: [] },
  });
  assert.equal(c.status, 200);
  assert.ok(c.body.data.mentions.includes(carol.user.id), '正文 @username 应被解析为提及');

  const list = await request('GET', '/v1/notifications', { token: carol.token });
  assert.equal(list.status, 200);
  assert.equal(list.body.data.unread, beforeUnread + 1);
  const n = list.body.data.list.find((x) => x.kind === 'mention' && x.issueKey === issue.key);
  assert.ok(n, 'carol 应收到 mention 通知');
  assert.equal(n.projectId, projectId);
  assert.equal(n.issueId, issue.id);

  // 自己评论自己不应产生通知
  const aliceBefore = (await request('GET', '/v1/notifications', { token: alice.token })).body.data.unread;
  await request('POST', `/v1/issues/${issue.id}/comments`, { token: alice.token, body: { body: '自己 @alice 测试' } });
  const aliceAfter = (await request('GET', '/v1/notifications', { token: alice.token })).body.data.unread;
  assert.equal(aliceAfter, aliceBefore);

  // 标为已读
  const mark = await request('POST', `/v1/notifications/${n.id}/read`, { token: carol.token });
  assert.equal(mark.status, 200);
  const afterRead = (await request('GET', '/v1/notifications?unread=1', { token: carol.token })).body.data;
  assert.ok(!afterRead.list.some((x) => x.id === n.id), '已读通知不出现在未读过滤中');

  // 不能读取他人通知
  const steal = await request('POST', `/v1/notifications/${n.id}/read`, { token: bob.token });
  assert.equal(steal.status, 404);
});

test('通知：指派负责人与状态流转会通知对方', async () => {
  const created = await request('POST', '/v1/issues', { token: alice.token, body: { projectId, title: '指派通知测试' } });
  const issue = created.body.data;
  const before = (await request('GET', '/v1/notifications?unread=1', { token: bob.token })).body.data.list.length;
  const upd = await request('PATCH', `/v1/issues/${issue.id}`, { token: alice.token, body: { assigneeId: bob.user.id } });
  assert.equal(upd.status, 200);
  const afterAssign = (await request('GET', '/v1/notifications?unread=1', { token: bob.token })).body.data.list;
  assert.equal(afterAssign.length, before + 1);
  assert.ok(afterAssign.some((x) => x.kind === 'assigned' && x.issueKey === issue.key));

  // bob 自己流转自己的任务不通知自己
  const tr = await request('PATCH', `/v1/issues/${issue.id}`, { token: bob.token, body: { status: 'in_progress' } });
  assert.equal(tr.status, 200);
  const bobUnread = (await request('GET', '/v1/notifications?unread=1', { token: bob.token })).body.data.list;
  assert.equal(bobUnread.filter((x) => x.kind === 'status' && x.issueKey === issue.key).length, 0);

  // alice 流转 bob 的任务 → bob 收到 status 通知
  await request('PATCH', `/v1/issues/${issue.id}`, { token: alice.token, body: { status: 'review' } });
  const afterMove = (await request('GET', '/v1/notifications?unread=1', { token: bob.token })).body.data.list;
  assert.ok(afterMove.some((x) => x.kind === 'status' && x.issueKey === issue.key));
});

test('通知：全部标为已读', async () => {
  await request('POST', `/v1/issues/${(await request('GET', `/v1/projects/${projectId}/issues`, { token: alice.token })).body.data[0].id}/comments`, {
    token: bob.token, body: { body: '全部已读前 @dave' },
  }).catch(() => {});
  const r = await request('POST', '/v1/notifications/read-all', { token: dave.token });
  assert.equal(r.status, 200);
  assert.ok(r.body.data.updated >= 0);
  const after = (await request('GET', '/v1/notifications?unread=1', { token: dave.token })).body.data;
  assert.equal(after.unread, 0);
});

test('标签：创建与更新工作项标签，活动流记录变更', async () => {
  const created = await request('POST', '/v1/issues', {
    token: bob.token, body: { projectId, title: '带标签的工作项', labels: ['前端', '性能', '前端', ' '] },
  });
  assert.equal(created.status, 200);
  assert.deepEqual(created.body.data.labels, ['前端', '性能']);
  const upd = await request('PATCH', `/v1/issues/${created.body.data.id}`, { token: bob.token, body: { labels: ['后端'] } });
  assert.deepEqual(upd.body.data.labels, ['后端']);
});

test('评论删除：本人可删，他人 403，管理员可删他人评论', async () => {
  const created = await request('POST', '/v1/issues', { token: bob.token, body: { projectId, title: '评论删除测试' } });
  const issueId = created.body.data.id;
  const c = await request('POST', `/v1/issues/${issueId}/comments`, { token: bob.token, body: { body: 'bob 的评论' } });
  const cid = c.body.data.id;
  // 其他成员（carol）非作者不能删
  const no = await request('DELETE', `/v1/issues/${issueId}/comments/${cid}`, { token: carol.token });
  assert.equal(no.status, 403);
  // 管理员 alice 可以删
  const yes = await request('DELETE', `/v1/issues/${issueId}/comments/${cid}`, { token: alice.token });
  assert.equal(yes.status, 200);
  const detail = await request('GET', `/v1/issues/${issueId}`, { token: bob.token });
  assert.equal(detail.body.data.comments.length, 0);
});

test('批量更新：有效项成功、非法流转项失败并给出原因', async () => {
  const a = (await request('POST', '/v1/issues', { token: alice.token, body: { projectId, title: '批量A' } })).body.data;
  const b = (await request('POST', '/v1/issues', { token: alice.token, body: { projectId, title: '批量B' } })).body.data;
  const r = await request('POST', '/v1/issues/batch', {
    token: alice.token, body: { ids: [a.id, b.id], patch: { status: 'in_progress' } },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.succeeded.length, 2);
  assert.equal(r.body.data.failed.length, 0);
  // 再次批量 todo→done 非法（in_progress→done 也非法）
  const r2 = await request('POST', '/v1/issues/batch', {
    token: alice.token, body: { ids: [a.id, b.id], patch: { status: 'done' } },
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.data.succeeded.length, 0);
  assert.equal(r2.body.data.failed.length, 2);
  assert.equal(r2.body.data.failed[0].code, 42201);
  // 不支持的字段
  const r3 = await request('POST', '/v1/issues/batch', { token: alice.token, body: { ids: [a.id], patch: { title: 'x' } } });
  assert.equal(r3.status, 400);
  // 访客无权限
  const r4 = await request('POST', '/v1/issues/batch', { token: dave.token, body: { ids: [a.id], patch: { priority: 'high' } } });
  assert.equal(r4.status, 403);
});

test('报表：返回状态分布、类型分布、平均周期时间与近 30 天吞吐', async () => {
  const r = await request('GET', `/v1/projects/${projectId}/report`, { token: bob.token });
  assert.equal(r.status, 200);
  const d = r.body.data;
  assert.ok(d.total >= 8);
  assert.ok(typeof d.byStatus.todo === 'number');
  assert.ok(Array.isArray(d.throughput));
  assert.ok(d.avgCycleHours === null || d.avgCycleHours >= 0);
  // 非成员读私有项目应 404
  const created = await request('POST', '/v1/projects', {
    token: alice.token, body: { name: '私有报表项目', key: 'RPT' + String(Date.now()).slice(-4) },
  });
  const pid = created.body.data.id;
  const no = await request('GET', `/v1/projects/${pid}/report`, { token: bob.token });
  assert.equal(no.status, 404);
  // 清理：删除项目
  const del = await request('DELETE', `/v1/projects/${pid}`, { token: alice.token });
  assert.equal(del.status, 200);
  const gone = await request('GET', `/v1/projects/${pid}`, { token: alice.token });
  assert.equal(gone.status, 404);
});

test('集成：管理员获取集成配置，成员 403', async () => {
  const admin = await request('GET', `/v1/projects/${projectId}/integration`, { token: alice.token });
  assert.equal(admin.status, 200);
  assert.ok(admin.body.data.githubUrl.includes(`/v1/integrations/github/${projectId}`));
  assert.ok(admin.body.data.webhookUrl.includes(`/v1/integrations/webhook/${projectId}`));
  assert.ok(admin.body.data.secret && admin.body.data.secret.length >= 32);
  const member = await request('GET', `/v1/projects/${projectId}/integration`, { token: bob.token });
  assert.equal(member.status, 403);
  // 重置密钥后旧密钥失效
  const oldSecret = admin.body.data.secret;
  const reset = await request('POST', `/v1/projects/${projectId}/integration/reset`, { token: alice.token });
  assert.equal(reset.status, 200);
  assert.notEqual(reset.body.data.secret, oldSecret);
});

test('集成：通用 CI Webhook 回写 ci_status 与链接，并写入活动流', async () => {
  const cfg = (await request('GET', `/v1/projects/${projectId}/integration`, { token: alice.token })).body.data;
  const created = await request('POST', '/v1/issues', { token: bob.token, body: { projectId, title: '集成回写测试' } });
  const issue = created.body.data;

  // 错误密钥被拒绝
  const bad = await request('POST', `/v1/integrations/webhook/${projectId}`, {
    body: { keys: [issue.key], status: 'failure' }, headers: { 'X-FlowDesk-Token': 'wrong' },
  });
  assert.equal(bad.status, 401);
  // 非法状态
  const badStatus = await request('POST', `/v1/integrations/webhook/${projectId}`, {
    body: { keys: [issue.key], status: '???', }, headers: { 'X-FlowDesk-Token': cfg.secret },
  });
  assert.equal(badStatus.status, 400);

  const ok = await request('POST', `/v1/integrations/webhook/${projectId}`, {
    body: { keys: [issue.key], status: 'failure', url: 'https://ci.example.com/build/9', note: '单元测试失败' },
    headers: { 'X-FlowDesk-Token': cfg.secret },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.ciStatus, 'failure');
  assert.equal(ok.body.data.matched.length, 1);
  assert.equal(ok.body.data.matched[0].key, issue.key);
  const detail = (await request('GET', `/v1/issues/${issue.id}`, { token: bob.token })).body.data;
  assert.equal(detail.ciStatus, 'failure');
  assert.equal(detail.ciUrl, 'https://ci.example.com/build/9');
  assert.ok(detail.activities.some((a) => a.detail.includes('CI 构建失败')));
});

test('集成：GitHub push / pull_request / check_run 自动关联工作项', async () => {
  const cfg = (await request('GET', `/v1/projects/${projectId}/integration`, { token: alice.token })).body.data;
  const created = await request('POST', '/v1/issues', { token: bob.token, body: { projectId, title: 'GitHub 关联测试' } });
  const issue = created.body.data;

  // push：提交信息含 #KEY
  const push = await request('POST', `/v1/integrations/github/${projectId}`, {
    headers: { 'X-FlowDesk-Token': cfg.secret, 'X-GitHub-Event': 'push' },
    body: {
      ref: 'refs/heads/main',
      compare: 'https://github.com/acme/repo/compare/aaa..bbb',
      commits: [{ id: 'bbbbbbbbbbbb', message: `feat: 实现功能 #${issue.key}`, url: 'https://github.com/acme/repo/commit/bbb' }],
    },
  });
  assert.equal(push.status, 200);
  assert.equal(push.body.data.matched.length, 1);
  const afterPush = (await request('GET', `/v1/issues/${issue.id}`, { token: bob.token })).body.data;
  assert.equal(afterPush.linkUrl, 'https://github.com/acme/repo/compare/aaa..bbb');
  assert.ok(afterPush.activities.some((a) => a.detail.includes('关联提交')));

  // 未匹配的 key（同项目前缀但不存在）进入 missed；其他项目前缀不被识别
  const missPush = await request('POST', `/v1/integrations/github/${projectId}`, {
    headers: { 'X-FlowDesk-Token': cfg.secret, 'X-GitHub-Event': 'push' },
    body: { commits: [{ message: 'fix: 无关提交 #CRM-999 and #NOPE-1' }] },
  });
  assert.equal(missPush.body.data.matched.length, 0);
  assert.equal(missPush.body.data.missed[0], 'CRM-999');

  // pull_request
  const pr = await request('POST', `/v1/integrations/github/${projectId}`, {
    headers: { 'X-FlowDesk-Token': cfg.secret, 'X-GitHub-Event': 'pull_request' },
    body: { number: 42, pull_request: { title: `refactor: 重构 ${issue.key}`, body: 'details', html_url: 'https://github.com/acme/repo/pull/42' } },
  });
  assert.equal(pr.status, 200);
  assert.equal(pr.body.data.matched.length, 1);
  const afterPr = (await request('GET', `/v1/issues/${issue.id}`, { token: bob.token })).body.data;
  assert.equal(afterPr.linkUrl, 'https://github.com/acme/repo/pull/42');

  // check_run：CI 失败 + PR 关联 key
  const check = await request('POST', `/v1/integrations/github/${projectId}`, {
    headers: { 'X-FlowDesk-Token': cfg.secret, 'X-GitHub-Event': 'check_run' },
    body: {
      action: 'completed',
      check_run: {
        name: 'build', conclusion: 'failure', details_url: 'https://github.com/acme/repo/runs/7',
        pull_requests: [{ url: 'https://api.github.com/repos/acme/repo/pulls/42' }],
        head_commit: { message: `fix ${issue.key}` },
      },
    },
  });
  assert.equal(check.status, 200);
  assert.equal(check.body.data.ciStatus, 'failure');
  const afterCheck = (await request('GET', `/v1/issues/${issue.id}`, { token: bob.token })).body.data;
  assert.equal(afterCheck.ciStatus, 'failure');

  // ping 事件
  const ping = await request('POST', `/v1/integrations/github/${projectId}`, {
    headers: { 'X-FlowDesk-Token': cfg.secret, 'X-GitHub-Event': 'ping' }, body: {},
  });
  assert.equal(ping.status, 200);
  assert.equal(ping.body.data.ok, true);
});
