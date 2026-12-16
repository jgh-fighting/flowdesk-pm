'use strict';

/** 领域常量与规则（对应 PRD 5.3 状态机、6.2 字段定义） */
const STATES = [
  { key: 'todo', label: '待办' },
  { key: 'in_progress', label: '进行中' },
  { key: 'review', label: '待评审' },
  { key: 'done', label: '已完成' },
];
const STATE_KEYS = STATES.map((s) => s.key);

// 合法转换（done -> in_progress 为「重新打开」，review -> in_progress 为「打回」）
const TRANSITIONS = {
  todo: ['in_progress'],
  in_progress: ['todo', 'review'],
  review: ['in_progress', 'done'],
  done: ['in_progress'],
};

const STATE_LABEL = Object.fromEntries(STATES.map((s) => [s.key, s.label]));
const TYPE_KEYS = ['task', 'bug', 'story', 'epic'];
const PRIORITY_KEYS = ['high', 'mid', 'low'];
const ROLES = ['admin', 'member', 'guest'];

// 父类型 -> 允许的子类型（PRD FR-4.2-1：Epic → Story → Task/Subtask，Bug 可独立）
const ALLOWED_CHILDREN = {
  epic: ['story', 'task', 'bug'],
  story: ['task'],
  task: ['task'],
  bug: [],
};

function canWrite(role) {
  return role === 'admin' || role === 'member';
}
function canAdmin(role) {
  return role === 'admin';
}
function canRead(role) {
  return ['admin', 'member', 'guest'].includes(role);
}

module.exports = {
  STATES, STATE_KEYS, STATE_LABEL, TRANSITIONS, TYPE_KEYS, PRIORITY_KEYS, ROLES, ALLOWED_CHILDREN,
  canWrite, canAdmin, canRead,
};
