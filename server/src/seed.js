'use strict';

const { hashPassword, token } = require('./crypto');
const { now } = require('./util');

/**
 * 种子数据：一个工作区（内部研发团队）+ 一个演示项目 + 4 个用户
 * 演示账号（密码均为 demo1234）：
 *   alice  系统管理员（可管理成员）
 *   bob    项目经理（团队负责人）
 *   carol  开发工程师
 *   dave   测试工程师（项目访客，只读）
 */
function seed(db) {
  const ts = now();
  const w = db.prepare('INSERT INTO workspaces (name, created_at) VALUES (?, ?)').run('内部研发团队', ts);
  const workspaceId = Number(w.lastInsertRowid);

  const mkUser = (username, displayName, isAdmin) =>
    Number(db.prepare(
      'INSERT INTO users (username, display_name, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(username, displayName, hashPassword('demo1234'), isAdmin ? 1 : 0, ts).lastInsertRowid);

  const alice = mkUser('alice', 'Alice', 1);
  const bob = mkUser('bob', 'Bob', 0);
  const carol = mkUser('carol', 'Carol', 0);
  const dave = mkUser('dave', 'Dave', 0);

  for (const uid of [alice, bob]) {
    db.prepare('INSERT INTO tokens (token, user_id, created_at) VALUES (?, ?, ?)').run(token(), uid, ts);
  }

  const p = db.prepare(
    'INSERT INTO projects (workspace_id, name, key, description, visibility, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(workspaceId, '客户管理系统', 'CRM', 'MVP 演示项目：客户关系管理模块', 'private', alice, ts, ts);
  const projectId = Number(p.lastInsertRowid);

  // 成员与角色
  db.prepare('INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(projectId, alice, 'admin', ts);
  db.prepare('INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(projectId, bob, 'member', ts);
  db.prepare('INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(projectId, carol, 'member', ts);
  db.prepare('INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(projectId, dave, 'guest', ts);

  // 工作项：含 Epic → Story → Task 层级，用于验证父子进度汇总
  const ins = (n, title, type, status, priority, assignee, points, parentId) => {
    const r = db.prepare(
      `INSERT INTO issues (project_id, parent_id, key, title, issue_type, status, priority, assignee_id, story_points, description, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(projectId, parentId, `CRM-${n}`, title, type, status, priority, assignee, points, '', ts, ts, alice);
    return Number(r.lastInsertRowid);
  };

  const epic = ins(1, '客户信息管理', 'epic', 'in_progress', 'high', bob, 0, null);
  const s1 = ins(2, '搭建项目基础框架与数据库', 'story', 'done', 'high', carol, 5, epic);
  const s2 = ins(3, '设计客户信息的数据模型', 'story', 'done', 'mid', carol, 3, epic);
  const t1 = ins(4, '实现客户列表分页查询接口', 'task', 'in_progress', 'high', carol, 5, s2);
  ins(5, '修复登录态过期后跳转异常', 'bug', 'in_progress', 'high', carol, 2, null);
  ins(6, '客户导入 CSV 功能', 'story', 'todo', 'mid', bob, 8, epic);
  ins(7, '编写接口自动化测试', 'task', 'todo', 'low', dave, 3, null);
  ins(8, '客户详情页面交互走查', 'task', 'review', 'mid', bob, 2, null);

  db.prepare('INSERT INTO comments (issue_id, author_id, body, mentions, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(t1, bob, '接口联调时注意分页参数 pageSize 的默认值，@carol 跟进一下', JSON.stringify([carol]), ts);

  const act = (action, detail) => db.prepare(
    'INSERT INTO activities (project_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(projectId, bob, action, detail, ts);
  act('issue.status', '将 CRM-8 移至 待评审');
  act('issue.create', '创建了工作项 CRM-5');
  act('issue.status', '将 CRM-4 移至 进行中');
}

module.exports = { seed };
