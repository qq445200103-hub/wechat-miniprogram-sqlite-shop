'use strict';
const fs = require('node:fs');
const http = require('node:http');
const password = fs.readFileSync(require('node:path').join(__dirname, '../server/admin-password.local.txt'), 'utf8').trim();
function get(method, path, body) {
  return new Promise(resolve => {
    const req = http.request({ hostname: '127.0.0.1', port: 8787, path, method, headers: { 'Content-Type': 'application/json' } }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    if (body) req.write(body);
    req.end();
  });
}
(async () => {
  const admin = await get('GET', '/admin');
  const health = await get('GET', '/api/health');
  const login = await get('POST', '/api/admin/login', JSON.stringify({ password }));
  if (admin.status !== 200 || !admin.data.includes('小茶灵商品管理')) process.exit(1);
  if (!health.data.includes('"products":25')) process.exit(1);
  if (login.status !== 200) process.exit(1);
  console.log('ADMIN_SMOKE_OK');
})();
