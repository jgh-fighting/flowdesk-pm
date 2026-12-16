'use strict';

const http = require('node:http');
const path = require('node:path');
const { createApp } = require('./app');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

const app = createApp({ log: process.env.FLOWDESK_LOG === '1' });

const server = http.createServer((req, res) => {
  app.handle(req, res).catch((err) => {
    console.error('[fatal]', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ code: 50000, message: '服务器内部错误', details: null }));
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`FlowDesk PM 已启动：http://${HOST}:${PORT}`);
  console.log('演示账号（密码均为 demo1234）：alice(管理员) / bob(成员) / carol(成员) / dave(访客)');
});

function shutdown() {
  server.close(() => {
    app.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
