'use strict';

/** 通用工具 */
const now = () => new Date().toISOString();

function trim(s) {
  return String(s == null ? '' : s).trim();
}

function isInt(n) {
  return Number.isInteger(n) && n > 0;
}

function q(v) {
  return v === undefined ? null : v;
}

function body(obj) {
  return JSON.stringify(obj);
}

module.exports = { now, trim, isInt, q, body };
