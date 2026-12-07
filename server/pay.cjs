'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const APPID = 'wx_your_appid_here';
const MCHID = '1008744366';
const PUB_KEY_ID = 'PUB_KEY_ID_0111207154982026120300191683001601';

function readText(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function certificateReport(dir) {
  const report = { certPresent: false, keyPresent: false, publicKeyPresent: false, keyMatchesCert: false, expired: true };
  const certPem = readText(path.join(dir, 'apiclient_cert.pem'));
  const keyPem = readText(path.join(dir, 'apiclient_key.pem'));
  const pubPem = readText(path.join(dir, 'pub_key.pem'));
  if (certPem.includes('BEGIN CERTIFICATE')) {
    const cert = new crypto.X509Certificate(certPem);
    report.certPresent = true;
    report.subject = cert.subject;
    report.issuer = cert.issuer;
    report.validFrom = cert.validFrom;
    report.validTo = cert.validTo;
    report.serial = cert.serialNumber;
    report.expired = new Date(cert.validTo).getTime() <= Date.now();
    if (keyPem.includes('BEGIN PRIVATE KEY') || keyPem.includes('BEGIN RSA PRIVATE KEY')) {
      const derived = crypto.createPublicKey(crypto.createPrivateKey(keyPem)).export({ type: 'spki', format: 'der' });
      const fromCert = cert.publicKey.export({ type: 'spki', format: 'der' });
      report.keyPresent = true;
      report.keyMatchesCert = derived.equals(fromCert);
    }
  }
  if (pubPem.includes('BEGIN PUBLIC KEY')) {
    const pub = crypto.createPublicKey(pubPem);
    report.publicKeyPresent = pub.asymmetricKeyType === 'rsa';
  }
  return report;
}

function loadSecrets(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

function assess(dir, file) {
  const certs = certificateReport(dir);
  const secrets = loadSecrets(file);
  const apiV3Key = typeof secrets.apiV3Key === 'string' ? secrets.apiV3Key : '';
  const appSecret = typeof secrets.appSecret === 'string' ? secrets.appSecret : '';
  const notifyUrl = typeof secrets.notifyUrl === 'string' ? secrets.notifyUrl : '';
  const reasons = [];
  if (!certs.certPresent || !certs.keyPresent || !certs.keyMatchesCert) reasons.push('商户证书或私钥不完整');
  if (certs.expired) reasons.push('商户证书不在有效期内');
  if (!certs.publicKeyPresent) reasons.push('没有微信支付公钥');
  if (apiV3Key.length !== 32) reasons.push('还没有在本机录入 32 位 APIv3 密钥');
  if (!/^[0-9a-f]{32}$/i.test(appSecret)) reasons.push('还没有在本机录入 AppSecret');
  if (secrets.keyResetConfirmed !== true) reasons.push('还没有确认已重置曾经暴露的 APIv3 密钥');
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/[A-Za-z0-9_./-]*$/.test(notifyUrl)) reasons.push('支付回调地址必须是 https');
  return {
    appId: APPID,
    mchId: MCHID,
    publicKeyId: PUB_KEY_ID,
    certs,
    apiV3KeySet: apiV3Key.length === 32,
    appSecretSet: /^[0-9a-f]{32}$/i.test(appSecret),
    keyResetConfirmed: secrets.keyResetConfirmed === true,
    notifyUrlSet: /^https:\/\//.test(notifyUrl),
    ready: reasons.length === 0,
    reasons
  };
}

function saveSecrets(file, input) {
  const current = loadSecrets(file);
  const next = {
    apiV3Key: typeof input.apiV3Key === 'string' && input.apiV3Key ? input.apiV3Key : current.apiV3Key || '',
    appSecret: typeof input.appSecret === 'string' && input.appSecret ? input.appSecret : current.appSecret || '',
    notifyUrl: typeof input.notifyUrl === 'string' ? input.notifyUrl.trim() : current.notifyUrl || '',
    keyResetConfirmed: input.keyResetConfirmed === true
  };
  if (next.apiV3Key && next.apiV3Key.length !== 32) {
    throw Object.assign(new Error('APIv3 密钥必须是 32 位'), { status: 400 });
  }
  if (next.appSecret && !/^[0-9a-f]{32}$/i.test(next.appSecret)) {
    throw Object.assign(new Error('AppSecret 格式不正确'), { status: 400 });
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function sign(privateKey, message) {
  return crypto.sign('RSA-SHA256', Buffer.from(message), privateKey).toString('base64');
}

function verify(publicKey, message, signature) {
  try {
    return crypto.verify('RSA-SHA256', Buffer.from(message), publicKey, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

function authorization({ method, urlPath, body, privateKey, serial, nonce, timestamp }) {
  const message = `${method}\n${urlPath}\n${timestamp}\n${nonce}\n${body}\n`;
  const signature = sign(privateKey, message);
  return `WECHATPAY2-SHA256-RSA2048 mchid="${MCHID}",nonce_str="${nonce}",signature="${signature}",timestamp="${timestamp}",serial_no="${serial}"`;
}

function miniPay({ appId, prepayId, privateKey, nonce, timestamp }) {
  const pack = `prepay_id=${prepayId}`;
  const message = `${appId}\n${timestamp}\n${nonce}\n${pack}\n`;
  return { timeStamp: timestamp, nonceStr: nonce, package: pack, signType: 'RSA', paySign: sign(privateKey, message) };
}

function decryptResource(apiV3Key, resource) {
  const key = Buffer.from(apiV3Key, 'utf8');
  if (key.length !== 32) throw Object.assign(new Error('APIv3 密钥长度不正确'), { status: 401 });
  const buf = Buffer.from(String(resource.ciphertext || ''), 'base64');
  if (buf.length <= 16) throw Object.assign(new Error('支付通知密文无效'), { status: 401 });
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(String(resource.nonce || ''), 'utf8'));
  if (resource.associated_data) decipher.setAAD(Buffer.from(String(resource.associated_data), 'utf8'));
  decipher.setAuthTag(buf.subarray(buf.length - 16));
  const plain = Buffer.concat([decipher.update(buf.subarray(0, buf.length - 16)), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

function verifyNotify({ headers, rawBody, publicKey, publicKeyId, apiV3Key, now = Date.now() }) {
  const serial = headers['wechatpay-serial'] || headers['Wechatpay-Serial'] || '';
  const timestamp = headers['wechatpay-timestamp'] || headers['Wechatpay-Timestamp'] || '';
  const nonce = headers['wechatpay-nonce'] || headers['Wechatpay-Nonce'] || '';
  const signature = headers['wechatpay-signature'] || headers['Wechatpay-Signature'] || '';
  if (serial !== publicKeyId) throw Object.assign(new Error('支付通知的公钥编号不匹配'), { status: 401 });
  const stamp = Number(timestamp);
  if (!Number.isFinite(stamp) || Math.abs(now - stamp * 1000) > 5 * 60 * 1000) {
    throw Object.assign(new Error('支付通知已过期'), { status: 401 });
  }
  const message = `${timestamp}\n${nonce}\n${rawBody}\n`;
  if (!verify(publicKey, message, signature)) throw Object.assign(new Error('支付通知签名未通过'), { status: 401 });
  const envelope = JSON.parse(rawBody);
  const payment = decryptResource(apiV3Key, envelope.resource || {});
  if (payment.mchid !== MCHID || payment.appid !== APPID) {
    throw Object.assign(new Error('支付通知的商户或小程序不匹配'), { status: 401 });
  }
  return payment;
}

function createPay(options = {}) {
  const dir = options.dir || path.join(__dirname, 'secrets');
  const file = options.file || path.join(__dirname, 'secrets.local.json');
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  function material() {
    const secrets = loadSecrets(file);
    const certs = certificateReport(dir);
    return {
      secrets,
      certs,
      privateKey: crypto.createPrivateKey(readText(path.join(dir, 'apiclient_key.pem'))),
      publicKey: crypto.createPublicKey(readText(path.join(dir, 'pub_key.pem')))
    };
  }
  async function requestWechat(method, urlPath, payload) {
    const { secrets, certs, privateKey } = material();
    const body = payload == null ? '' : JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomBytes(16).toString('hex');
    const response = await fetchImpl('https://api.mch.weixin.qq.com' + urlPath, {
      method,
      headers: {
        Authorization: authorization({ method, urlPath, body, privateKey, serial: certs.serial, nonce, timestamp }),
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Wechatpay-Serial': PUB_KEY_ID,
        'User-Agent': 'xiaochaling-shop/1.2.1'
      },
      body: body || undefined
    });
    const text = await response.text();
    const parsed = text ? JSON.parse(text) : {};
    if (!response.ok) {
      const error = new Error(parsed.message || '微信支付没有受理');
      error.status = 502;
      throw error;
    }
    return parsed;
  }
  return {
    appId: APPID,
    mchId: MCHID,
    assess: () => assess(dir, file),
    save(input) {
      saveSecrets(file, input);
      return assess(dir, file);
    },
    async exchangeCode(code) {
      const secrets = loadSecrets(file);
      if (!/^[0-9a-f]{32}$/i.test(secrets.appSecret || '')) {
        throw Object.assign(new Error('还没有录入 AppSecret，没有创建登录身份'), { status: 409 });
      }
      let response;
      try {
        response = await fetchImpl(`https://api.weixin.qq.com/sns/jscode2session?appid=${APPID}&secret=${encodeURIComponent(secrets.appSecret)}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`, { method: 'GET' });
      } catch {
        throw Object.assign(new Error('微信登录没有连上，没有创建身份'), { status: 502 });
      }
      const parsed = await response.json();
      if (!parsed || !parsed.openid) throw Object.assign(new Error('没有取得微信用户身份'), { status: 401 });
      return { openid: parsed.openid };
    },
    async createJsapi({ outTradeNo, amountCents, description, openid }) {
      const { secrets, privateKey } = material();
      const created = await requestWechat('POST', '/v3/pay/transactions/jsapi', {
        appid: APPID,
        mchid: MCHID,
        description: String(description || '小茶灵茶叶').slice(0, 120),
        out_trade_no: outTradeNo,
        notify_url: secrets.notifyUrl,
        amount: { total: amountCents, currency: 'CNY' },
        payer: { openid }
      });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const nonce = crypto.randomBytes(16).toString('hex');
      return { prepayId: created.prepay_id, payment: miniPay({ appId: APPID, prepayId: created.prepay_id, privateKey, nonce, timestamp }) };
    },
    verifyNotify({ headers, rawBody, now }) {
      const { secrets, publicKey } = material();
      return verifyNotify({ headers, rawBody, publicKey, publicKeyId: PUB_KEY_ID, apiV3Key: secrets.apiV3Key, now });
    },
    queryOrder(outTradeNo) {
      return requestWechat('GET', `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${MCHID}`, null);
    },
    refund(payload) {
      return requestWechat('POST', '/v3/refund/domestic/refunds', payload);
    },
    async uploadShipping({ transactionId, openid, trackingNo, carrier, description }) {
      const companies = { '顺丰': 'SF', '中通': 'ZTO', '圆通': 'YTO', '韵达': 'YD', '申通': 'STO', '极兔': 'JTSD', '邮政': 'YZPY', '京东': 'JD' };
      const express = companies[carrier] || (/^[A-Z0-9]{2,12}$/.test(carrier || '') ? carrier : '');
      if (!express || !trackingNo) throw Object.assign(new Error('请填写微信支持的快递公司和运单号'), { status: 400 });
      const { secrets } = material();
      const tokenResponse = await fetchImpl(`https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${APPID}&secret=${encodeURIComponent(secrets.appSecret)}`, { method: 'GET' });
      const tokenBody = await tokenResponse.json();
      if (!tokenBody.access_token) throw Object.assign(new Error('没有取得发货所需的微信调用凭证'), { status: 502 });
      const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().replace('Z', '+08:00');
      const uploaded = await fetchImpl('https://api.weixin.qq.com/wxa/sec/order/upload_shipping_info?access_token=' + encodeURIComponent(tokenBody.access_token), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_key: { order_number_type: 2, transaction_id: transactionId },
          logistics_type: 1,
          delivery_mode: 1,
          shipping_list: [{ tracking_no: trackingNo, express_company: express, item_desc: String(description || '茶叶').slice(0, 120) }],
          upload_time: shifted,
          payer: { openid }
        })
      });
      const parsed = await uploaded.json();
      if (parsed.errcode) throw Object.assign(new Error('微信发货管理没有接受这次发货'), { status: 502 });
      return { accepted: true };
    }
  };
}

module.exports = {
  APPID, MCHID, PUB_KEY_ID, certificateReport, assess, saveSecrets, authorization, miniPay,
  decryptResource, verifyNotify, createPay
};
