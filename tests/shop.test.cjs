'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server/shop.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xcl-shop-'));
const { server } = createServer({
  dbFile: path.join(dir, 'shop.sqlite'),
  password: 'test-pass-88',
  login: async (code) => {
    if (code === 'test-code') return { openid: 'o-buyer' };
    if (code === 'other-code') return { openid: 'o-other' };
    throw Object.assign(new Error('没有取得微信用户身份'), { status: 401 });
  }
});

function call(port, method, pathname, body, token) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = require('node:http').request({
      hostname: '127.0.0.1', port, path: pathname, method,
      headers: {
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': payload.length } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {})
      }
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  let failed = 0;
  try {
    const health = await call(port, 'GET', '/api/health');
    assert.equal(health.body.products, 25);
    assert.equal(health.body.merchantConfigured, false);
    const catalog = await call(port, 'GET', '/api/products');
    const byId = Object.fromEntries(catalog.body.products.map(item => [item.id, item]));
    assert.equal(byId.longzhu.unavailable, true);
    assert.equal(byId['ys-c6dce47aa-sea01'].priceCents, 49900);
    assert.equal(byId['ys-4bc9315bd-sea01'].priceCents, 89900);
    assert.equal(byId['ys-f5f6cc647-sea01'].priceCents, 139100);
    assert.equal(byId['ys-37ca246d7-sea01'].unavailable, true);
    assert.equal(byId['ys-37ca246d7-sea01'].priceCents, 59900);
    assert.equal(byId['ys-508a1ed5b-sea01'].priceCents, 89900);
    assert.equal(byId['ys-508a1ed5b-sea01'].year, '2017');
    assert.equal(byId['ys-71d372efd-sea01'].priceCents, 16800);
    assert.equal(byId['ys-71d372efd-sea01'].weight, '3.2kg');
    assert.equal(byId['ys-de2fdc5db-sea01'].priceCents, 39900);
    assert.equal(byId['ys-6fa22583f-sea01'].priceCents, 39900);

    const anonymous = await call(port, 'POST', '/api/session', {});
    assert.equal(anonymous.status, 400);
    const session = await call(port, 'POST', '/api/session', { code: 'test-code' });
    assert.equal(typeof session.body.token, 'string');
    assert.equal(session.body.openid, undefined);
    const token = session.body.token;
    const other = (await call(port, 'POST', '/api/session', { code: 'other-code' })).body.token;
    const blocked = await call(port, 'POST', '/api/cart', { device: 'attacker', productId: 'longzhu', qty: 1, priceCents: 1 }, token);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.paid, false);

    const added = await call(port, 'POST', '/api/cart', { device: 'attacker', productId: 'ys-c6dce47aa-sea01', qty: 2, priceCents: 1 }, token);
    assert.equal(added.body.amountCents, 99800);
    const hidden = await call(port, 'GET', '/api/cart', null, other);
    assert.equal(hidden.body.lines.length, 0);
    const address = await call(port, 'POST', '/api/addresses', { receiver: '测试', phone: '13800138000', region: '湖南安化', detail: '仙溪' }, token);
    const order = await call(port, 'POST', '/api/orders', { addressId: address.body.id, amountCents: 1, paid: true }, token);
    assert.equal(order.body.paid, false);
    assert.equal(order.body.status, 'pending_payment');
    assert.equal(order.body.amountCents, 99800);
    const stranger = await call(port, 'POST', `/api/orders/${order.body.id}/pay`, { paid: true }, other);
    assert.equal(stranger.status, 404);
    assert.equal(stranger.body.paid, false);
    const pay = await call(port, 'POST', `/api/orders/${order.body.id}/pay`, { paid: true }, token);
    assert.equal(pay.status, 409);
    assert.equal(pay.body.paid, false);
    assert.equal(pay.body.status, 'pending_payment');
    const notify = await call(port, 'POST', '/api/pay/notify', { out_trade_no: order.body.id, trade_state: 'SUCCESS' });
    assert.equal(notify.status, 401);
    assert.equal(notify.body.paid, false);
    const refund = await call(port, 'POST', `/api/orders/${order.body.id}/refund`, { reason: '不想要了' }, token);
    assert.equal(refund.status, 409);
    const login = await call(port, 'POST', '/api/admin/login', { password: 'wrong-password' });
    assert.equal(login.status, 401);
    const admin = await call(port, 'POST', '/api/admin/login', { password: 'test-pass-88' });
    const changed = await call(port, 'PATCH', '/api/admin/products/ys-c6dce47aa-sea01', { priceCents: 100 }, admin.body.token);
    assert.equal(changed.status, 200);
    assert.equal(changed.body.product.priceCents, 100);
    const synced = await call(port, 'GET', '/api/content');
    assert.equal(synced.body.schemaVersion, 1);
    assert.equal(synced.body.data.products.find(item => item.id === 'ys-c6dce47aa-sea01').priceCents, 100);
    assert.equal(synced.body.data.articles.length > 0, true);
    const audit = await call(port, 'GET', '/api/admin/audit', null, admin.body.token);
    assert.equal(audit.body.entries[0].action, 'change-confirmed-price');
    assert.equal(audit.body.entries[0].beforeCents, 49900);
    assert.equal(audit.body.entries[0].afterCents, 100);
    const restored = await call(port, 'PATCH', '/api/admin/products/ys-c6dce47aa-sea01', { priceCents: 49900 }, admin.body.token);
    assert.equal(restored.body.product.priceCents, 49900);
    const ship = await call(port, 'POST', `/api/admin/orders/${order.body.id}/ship`, { carrier: '顺丰', trackingNo: 'SF1' }, admin.body.token);
    assert.equal(ship.status, 409);
    const editable = await call(port, 'PATCH', '/api/admin/products/ys-6fa22583f-sea01', { stock: 7, onShelf: false }, admin.body.token);
    assert.equal(editable.body.product.stock, 7);
    assert.equal(editable.body.product.onShelf, false);
    const afterShelf = await call(port, 'GET', '/api/content');
    assert.equal(afterShelf.body.data.products.some(item => item.id === 'ys-6fa22583f-sea01'), false);
    assert.equal(editable.body.product.priceCents, 39900);
    console.log('SHOP_TESTS_OK');
  } catch (error) {
    failed = 1;
    console.error(error);
  } finally {
    server.close();
    process.exit(failed);
  }
});
