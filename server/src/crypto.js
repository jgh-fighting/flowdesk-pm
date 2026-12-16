'use strict';

const crypto = require('node:crypto');

/** 密码哈希：scrypt + 随机盐（PRD 8.2：密码使用强哈希算法） */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hash] = parts;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function token() {
  return crypto.randomBytes(24).toString('hex');
}

function sbToken() {
  return crypto.randomBytes(4).toString('hex').slice(0, 6);
}

module.exports = { hashPassword, verifyPassword, token, sbToken };
