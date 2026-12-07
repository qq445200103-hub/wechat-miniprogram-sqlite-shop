'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createServer } = require('../server/shop.cjs');
const { verifyNotify, saveSecrets, assess, APPID, MCHID, PUB_KEY_ID } = require('../server/pay.cjs');

function call(port, method, pathname, body, token) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({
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

function encrypt(apiV3Key, payment) {
  const nonce = '0123456789ab';
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(apiV3Key), Buffer.from(nonce));
  cipher.setAAD(Buffer.from('transaction'));
  const enc = Buffer.concat([cipher.update(JSON.stringify(payment), 'utf8'), cipher.final()]);
  return {
    ciphertext: Buffer.concat([enc, cipher.getAuthTag()]).toString('base64'),
    nonce,
    associated_data: 'transaction'
  };
}

test('forged notify is rejected and a matching signed notify decrypts', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const apiV3Key = '12345678901234567890123456789012';
  const payment = { mchid: MCHID, appid: APPID, out_trade_no: 'YS1', trade_state: 'SUCCESS', amount: { total: 99800 }, transaction_id: '420000' };
  const raw = JSON.stringify({ resource: encrypt(apiV3Key, payment) });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = 'nonce-test';
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${raw}\n`), privateKey).toString('base64');
  const headers = { 'wechatpay-serial': PUB_KEY_ID, 'wechatpay-timestamp': timestamp, 'wechatpay-nonce': nonce, 'wechatpay-signature': signature };
  const decoded = verifyNotify({ headers, rawBody: raw, publicKey, publicKeyId: PUB_KEY_ID, apiV3Key });
  assert.equal(decoded.amount.total, 99800);
  assert.throws(
    () => verifyNotify({ headers: { ...headers, 'wechatpay-signature': Buffer.from('forged-signature').toString('base64') }, rawBody: raw, publicKey, publicKeyId: PUB_KEY_ID, apiV3Key }),
    /签名未通过/
  );
});

test('reset not confirmed stays blocked and secrets are not echoed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-secret-'));
  const file = path.join(dir, 'secrets.local.json');
  const apiV3Key = '12345678901234567890123456789012';
  saveSecrets(file, { apiV3Key, appSecret: 'a'.repeat(32), notifyUrl: 'https://example.com/api/pay/notify', keyResetConfirmed: false });
  const status = assess(dir, file);
  assert.equal(status.ready, false);
  assert.equal(status.apiV3KeySet, true);
  assert.equal(JSON.stringify(status).includes(apiV3Key), false);
  assert.ok(status.reasons.some(item => item.includes('重置')));
});

test('client cannot mark an order paid', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-pay-shop-'));
  let queryTotal = 1;
  let orderId = '';
  const pay = {
    assess: () => ({ ready: true, reasons: [] }),
    async exchangeCode() { return { openid: 'oTEST-user' }; },
    async createJsapi(input) {
      assert.equal(input.amountCents, 99800);
      return { payment: { timeStamp: '1', nonceStr: 'n', package: 'prepay_id=wx', signType: 'RSA', paySign: 'sig' } };
    },
    async queryOrder(id) {
      assert.equal(id, orderId);
      return { out_trade_no: id, trade_state: 'SUCCESS', amount: { total: queryTotal }, transaction_id: '420000', payer: { openid: 'oTEST-user' } };
    },
    verifyNotify() { throw Object.assign(new Error('支付通知签名未通过'), { status: 401 }); }
  };
  const { server } = createServer({ dbFile: path.join(dir, 'shop.sqlite'), password: 'test-pass-88', pay });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const token = (await call(port, 'POST', '/api/session', { code: 'login-code' })).body.token;
    await call(port, 'POST', '/api/cart', { productId: 'ys-c6dce47aa-sea01', qty: 2, priceCents: 1, paid: true }, token);
    const address = await call(port, 'POST', '/api/addresses', { receiver: '测试', phone: '13800138000', region: '湖南安化', detail: '仙溪' }, token);
    const order = await call(port, 'POST', '/api/orders', { addressId: address.body.id, amountCents: 1, paid: true }, token);
    orderId = order.body.id;
    assert.equal(order.body.paid, false);
    assert.equal(order.body.amountCents, 99800);
    const started = await call(port, 'POST', `/api/orders/${orderId}/pay`, { paid: true, code: 'login-code' }, token);
    assert.equal(started.status, 200);
    assert.equal(started.body.paid, false);
    assert.equal(started.body.payment.package, 'prepay_id=wx');
    const forged = await call(port, 'POST', '/api/pay/notify', { paid: true, trade_state: 'SUCCESS' });
    assert.equal(forged.status, 401);
    const mismatch = await call(port, 'POST', `/api/orders/${orderId}/confirm`, { paid: true }, token);
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.paid, false);
    queryTotal = 99800;
    const confirmed = await call(port, 'POST', `/api/orders/${orderId}/confirm`, {}, token);
    assert.equal(confirmed.body.paid, true);
    assert.equal(confirmed.body.status, 'paid');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
