'use strict';

/**
 * 统一错误模型（PRD 7.1：错误结构 { code, message, details }，HTTP 状态码语义化）
 */
class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details === undefined ? null : details;
  }
}

const badRequest = (message, details) => new HttpError(400, 40000, message || '请求参数错误', details);
const unauthorized = (message) => new HttpError(401, 40100, message || '未登录或登录已失效');
const forbidden = (message) => new HttpError(403, 40300, message || '无权执行此操作');
const notFound = (message) => new HttpError(404, 40400, message || '资源不存在');
const conflict = (message, details) => new HttpError(409, 40900, message || '资源冲突', details ?? null);

// 业务错误码（HTTP 200 + code != 0）供前端精确提示
const STATE_INVALID = 42201;      // 状态机不允许的流转
const VALIDATION = 40001;         // 字段校验失败
const FRONTEND_TOUCH = 40002;     // 不能编辑自己的角色 / 不能移除自己
const KEY_EXISTS = 40901;         // 标识键重复

module.exports = {
  HttpError,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  codes: { STATE_INVALID, VALIDATION, FRONTEND_TOUCH, KEY_EXISTS },
};
