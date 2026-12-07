'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { createPay } = require('./pay.cjs');

const ROOT = path.join(__dirname, '..');
const DATA_FILE = path.join(ROOT, 'utils', 'data.js');
const MEDIA = path.join(__dirname, 'media');
const PASSWORD_FILE = path.join(__dirname, 'admin-password.local.txt');
const LOCKED = new Set([
  'longzhu',
  'ys-c6dce47aa-sea01',
  'ys-4bc9315bd-sea01',
  'ys-f5f6cc647-sea01',
  'ys-37ca246d7-sea01',
  'ys-508a1ed5b-sea01',
  'ys-71d372efd-sea01'
]);

function openDatabase(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      weight TEXT NOT NULL,
      category TEXT,
      series TEXT,
      image TEXT,
      description TEXT,
      sku TEXT,
      price_cents INTEGER,
      price_confirmed INTEGER NOT NULL DEFAULT 0,
      unavailable INTEGER NOT NULL DEFAULT 0,
      year TEXT,
      stock INTEGER,
      on_shelf INTEGER NOT NULL DEFAULT 1,
      price_locked INTEGER NOT NULL DEFAULT 0,
      source TEXT
    );
    CREATE TABLE IF NOT EXISTS devices (
      token TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS addresses (
      id TEXT PRIMARY KEY,
      device TEXT NOT NULL,
      receiver TEXT NOT NULL,
      phone TEXT NOT NULL,
      region TEXT NOT NULL,
      detail TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cart_items (
      device TEXT NOT NULL,
      product_id TEXT NOT NULL,
      qty INTEGER NOT NULL,
      PRIMARY KEY (device, product_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      device TEXT NOT NULL,
      status TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      items_json TEXT NOT NULL,
      address_json TEXT NOT NULL,
      carrier TEXT,
      tracking_no TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS refunds (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_sessions (
      token TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS buyer_sessions (
      token TEXT PRIMARY KEY,
      openid TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `);
  return db;
}

function migrate(db) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM products').get().n;
  if (count) return count;
  const catalog = require(DATA_FILE);
  const insert = db.prepare(`INSERT INTO products
    (id,name,weight,category,series,image,description,sku,price_cents,price_confirmed,unavailable,year,stock,on_shelf,price_locked,source)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const item of catalog.products) {
    const price = Number.isInteger(item.priceCents) ? item.priceCents : null;
    const stock = Number.isInteger(item.draftStock) ? item.draftStock : null;
    insert.run(
      item.id,
      item.name,
      item.weight || '',
      item.category || '',
      item.series || '',
      item.image || '',
      item.desc || '',
      item.sku || '',
      price,
      item.priceConfirmed === true ? 1 : 0,
      item.unavailable === true ? 1 : 0,
      item.year || '',
      stock,
      1,
      LOCKED.has(item.id) ? 1 : 0,
      item.source || ''
    );
  }
  return catalog.products.length;
}

function publicProduct(row) {
  return {
    id: row.id,
    name: row.name,
    weight: row.weight,
    category: row.category,
    series: row.series,
    image: row.image,
    description: row.description,
    sku: row.sku,
    priceCents: row.price_cents,
    priceConfirmed: row.price_confirmed === 1,
    unavailable: row.unavailable === 1,
    year: row.year || '',
    stock: row.stock,
    onShelf: row.on_shelf === 1,
    priceLocked: row.price_locked === 1,
    source: row.source
  };
}

function sellable(row, qty) {
  if (!row || row.on_shelf !== 1) return '商品已下架';
  if (row.unavailable === 1) return '暂无货';
  if (!Number.isInteger(row.stock)) return '库存尚未确认，不能下单';
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) return '购买数量无效';
  if (row.stock < qty) return '库存不足';
  if (row.price_confirmed !== 1 || !Number.isInteger(row.price_cents) || row.price_cents < 0) return '价格尚未确认，不能下单';
  return '';
}

function quote(db, lines) {
  const priced = [];
  let amount = 0;
  for (const line of lines) {
    const row = db.prepare('SELECT * FROM products WHERE id=?').get(line.productId);
    const reason = sellable(row, line.qty);
    if (reason) {
      const error = new Error(reason);
      error.status = 409;
      throw error;
    }
    priced.push({
      productId: row.id,
      name: row.name,
      weight: row.weight,
      qty: line.qty,
      unitCents: row.price_cents
    });
    amount += row.price_cents * line.qty;
  }
  return { amountCents: amount, lines: priced };
}

function ensureColumns(db) {
  const names = table => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
  const orders = names('orders');
  if (!orders.has('transaction_id')) db.exec('ALTER TABLE orders ADD COLUMN transaction_id TEXT');
  if (!orders.has('payer_openid')) db.exec('ALTER TABLE orders ADD COLUMN payer_openid TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    product_id TEXT,
    before_cents INTEGER,
    after_cents INTEGER
  )`);
}

function readBuffer(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 2_500_000) {
        reject(Object.assign(new Error('请求过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 2_500_000) {
        reject(Object.assign(new Error('请求过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('请求格式不正确'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function token() {
  return crypto.randomBytes(24).toString('hex');
}

function adminToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7);
  const cookie = String(req.headers.cookie || '');
  const match = cookie.match(/(?:^|;\s*)shop_admin=([a-f0-9]{48})/);
  return match ? match[1] : '';
}

function isAdmin(db, req) {
  const value = adminToken(req);
  if (!value) return false;
  const row = db.prepare('SELECT expires_at FROM admin_sessions WHERE token=?').get(value);
  if (!row || row.expires_at < Date.now()) return false;
  return true;
}

function ensurePassword(db, explicit) {
  const existing = db.prepare("SELECT value FROM admin_meta WHERE key='password_hash'").get();
  if (existing) return;
  let password = explicit || process.env.SHOP_ADMIN_PASSWORD || '';
  if (!password) {
    if (fs.existsSync(PASSWORD_FILE)) password = fs.readFileSync(PASSWORD_FILE, 'utf8').trim();
  }
  if (!password) {
    password = crypto.randomBytes(9).toString('base64url');
    fs.writeFileSync(PASSWORD_FILE, password + '\n', { encoding: 'utf8', flag: 'wx' });
  }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  db.prepare("INSERT INTO admin_meta (key, value) VALUES ('password_hash', ?)").run(
    salt.toString('hex') + ':' + hash.toString('hex')
  );
}

function passwordMatches(db, password) {
  const row = db.prepare("SELECT value FROM admin_meta WHERE key='password_hash'").get();
  if (!row || typeof password !== 'string' || password.length < 8 || password.length > 80) return false;
  const [saltHex, hashHex] = row.value.split(':');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 32);
  const expected = Buffer.from(hashHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function imageName(value) {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*\.(jpg|jpeg|png|webp)$/.test(value || '') ? value : '';
}

function saveImage(name, base64) {
  if (!imageName(name) && name) throw Object.assign(new Error('图片文件名无效'), { status: 400 });
  const buffer = Buffer.from(String(base64 || ''), 'base64');
  if (buffer.length < 32 || buffer.length > 1_800_000) throw Object.assign(new Error('图片大小不合适'), { status: 400 });
  const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
  const png = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (!jpeg && !png) throw Object.assign(new Error('只接收真实的 JPG 或 PNG 文件'), { status: 400 });
  const filename = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32) + (png ? '.png' : '.jpg');
  fs.mkdirSync(MEDIA, { recursive: true });
  fs.writeFileSync(path.join(MEDIA, filename), buffer);
  return '/media/' + filename;
}

function sessionOpenid(db, req) {
  const header = String(req.headers.authorization || '');
  const value = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!/^[a-f0-9]{48}$/.test(value)) return '';
  const row = db.prepare('SELECT openid, expires_at FROM buyer_sessions WHERE token=?').get(value);
  if (!row || row.expires_at < Date.now()) return '';
  return row.openid;
}

function ownedOrder(db, id, openid) {
  if (!openid) return null;
  return db.prepare('SELECT * FROM orders WHERE id=? AND device=?').get(id, openid);
}

function contentPayload(db) {
  const catalog = require(DATA_FILE);
  const rows = new Map(db.prepare('SELECT * FROM products').all().map(row => [row.id, row]));
  const products = [];
  for (const item of catalog.products) {
    const row = rows.get(item.id);
    if (row && row.on_shelf !== 1) continue;
    const next = Object.assign({}, item);
    if (row) {
      next.name = row.name;
      next.weight = row.weight;
      next.year = row.year || '';
      next.unavailable = row.unavailable === 1;
      next.priceCents = row.price_cents;
      next.priceConfirmed = row.price_confirmed === 1 && Number.isInteger(row.price_cents);
      if (typeof row.image === 'string' && (/^\/media\/[a-f0-9]{32}\.(jpg|png)$/.test(row.image) || /^[A-Za-z0-9][A-Za-z0-9_.-]*\.(jpg|jpeg|png|webp)$/.test(row.image))) next.image = row.image;
    }
    products.push(next);
  }
  for (const row of rows.values()) {
    if (products.some(item => item.id === row.id) || row.on_shelf !== 1) continue;
    if (!/^\/media\/[a-f0-9]{32}\.(jpg|png)$/.test(row.image || '')) continue;
    products.push({
      id: row.id,
      name: row.name,
      weight: row.weight,
      category: ['黑茶', '红茶', '绿茶', '白茶', '风物'].includes(row.category) ? row.category : '黑茶',
      image: row.image,
      desc: '',
      priceCents: row.price_cents,
      priceConfirmed: row.price_confirmed === 1 && Number.isInteger(row.price_cents),
      unavailable: row.unavailable === 1,
      year: row.year || ''
    });
  }
  return require(path.join(ROOT, 'utils', 'content-core.js')).validate({
    schemaVersion: 1,
    version: 'shop',
    updatedAt: new Date().toISOString(),
    data: { products, articles: catalog.articles }
  });
}

function applyPayment(db, payment) {
  if (!payment || payment.trade_state !== 'SUCCESS') {
    throw Object.assign(new Error('微信没有确认这笔订单已支付'), { status: 409 });
  }
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(payment.out_trade_no);
  if (!order) throw Object.assign(new Error('没有这张订单'), { status: 404 });
  if (!payment.amount || payment.amount.total !== order.amount_cents) {
    throw Object.assign(new Error('微信返回的金额与订单不一致，没有入账'), { status: 409 });
  }
  if (order.status === 'pending_payment') {
    db.prepare("UPDATE orders SET status='paid', transaction_id=?, payer_openid=? WHERE id=?")
      .run(payment.transaction_id || '', (payment.payer && payment.payer.openid) || order.payer_openid || '', order.id);
  }
  const saved = db.prepare('SELECT id, status, amount_cents AS amountCents FROM orders WHERE id=?').get(order.id);
  return { ...saved, paid: saved.status === 'paid' || saved.status === 'shipped' || saved.status === 'refund_requested' };
}

function createServer(options = {}) {
  const file = options.dbFile || path.join(__dirname, 'data', 'shop.sqlite');
  const db = openDatabase(file);
  db.exec('CREATE TABLE IF NOT EXISTS admin_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  ensureColumns(db);
  const imported = migrate(db);
  ensurePassword(db, options.password);
  const pay = options.pay || createPay();
  const login = options.login || (code => pay.exchangeCode(code));
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const notify = url.pathname === '/api/pay/notify' && req.method === 'POST';
      const raw = req.method === 'GET' || req.method === 'HEAD' ? Buffer.alloc(0) : await readBuffer(req);
      let body = {};
      if (!notify && raw.length) {
        try { body = JSON.parse(raw.toString('utf8')); }
        catch { throw Object.assign(new Error('请求格式不正确'), { status: 400 }); }
      }
      if (req.method === 'GET' && url.pathname === '/admin') {
        const html = fs.readFileSync(path.join(__dirname, 'admin.html'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        send(res, 200, {
          ok: true,
          products: imported,
          payment: pay.assess().ready ? '微信支付已配置。只有验签通过的回调或查单结果才会记成已支付。' : '微信支付还不能收款。',
          merchantConfigured: pay.assess().ready,
          paymentReady: pay.assess().ready,
          blocked: pay.assess().reasons
        });
        return;
      }
      const media = url.pathname.match(/^\/media\/([a-f0-9]{32}\.(jpg|png))$/);
      if (req.method === 'GET' && media) {
        const file = path.join(MEDIA, media[1]);
        if (!fs.existsSync(file)) return send(res, 404, { ok: false, error: '没有这张图片' });
        const body = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': media[1].endsWith('.png') ? 'image/png' : 'image/jpeg', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
        res.end(body);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/content') {
        send(res, 200, contentPayload(db));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/products') {
        const rows = db.prepare('SELECT * FROM products WHERE on_shelf=1 ORDER BY rowid').all();
        send(res, 200, { ok: true, products: rows.map(publicProduct) });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/session') {
        if (typeof body.code !== 'string' || body.code.length < 4 || body.code.length > 128) {
          return send(res, 400, { ok: false, error: '请先在微信里登录。' });
        }
        const identity = await login(body.code);
        if (!identity || !/^[\w-]{6,64}$/.test(identity.openid || '')) {
          return send(res, 401, { ok: false, error: '没有取得微信用户身份。' });
        }
        const value = token();
        db.prepare('INSERT INTO buyer_sessions (token, openid, expires_at) VALUES (?, ?, ?)').run(value, identity.openid, Date.now() + 7 * 24 * 60 * 60 * 1000);
        send(res, 200, { ok: true, token: value });
        return;
      }
      if (url.pathname === '/api/cart' && req.method === 'GET') {
        const owner = sessionOpenid(db, req);
        if (!owner) return send(res, 401, { ok: false, error: '请先完成微信登录。' });
        const rows = db.prepare('SELECT product_id AS productId, qty FROM cart_items WHERE device=?').all(owner);
        send(res, 200, { ok: true, ...quote(db, rows) });
        return;
      }
      if (url.pathname === '/api/cart' && req.method === 'POST') {
        const owner = sessionOpenid(db, req);
        if (!owner) return send(res, 401, { ok: false, paid: false, error: '请先完成微信登录。' });
        const row = db.prepare('SELECT * FROM products WHERE id=?').get(body.productId);
        const reason = sellable(row, body.qty);
        if (reason) return send(res, 409, { ok: false, paid: false, error: reason });
        db.prepare('INSERT INTO cart_items (device, product_id, qty) VALUES (?, ?, ?) ON CONFLICT(device, product_id) DO UPDATE SET qty=excluded.qty')
          .run(owner, body.productId, body.qty);
        const rows = db.prepare('SELECT product_id AS productId, qty FROM cart_items WHERE device=?').all(owner);
        send(res, 200, { ok: true, ...quote(db, rows) });
        return;
      }
      if (url.pathname === '/api/addresses' && req.method === 'POST') {
        const owner = sessionOpenid(db, req);
        if (!owner) return send(res, 401, { ok: false, error: '请先完成微信登录。' });
        const phone = String(body.phone || '');
        if (!/^1\d{10}$/.test(phone) || !body.receiver || !body.region || !body.detail) {
          return send(res, 400, { ok: false, error: '请填写收货人、11 位手机号、地区和详细地址' });
        }
        const id = token();
        db.prepare('INSERT INTO addresses (id, device, receiver, phone, region, detail) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, owner, String(body.receiver).slice(0, 40), phone, String(body.region).slice(0, 80), String(body.detail).slice(0, 120));
        send(res, 200, { ok: true, id });
        return;
      }
      if (url.pathname === '/api/addresses' && req.method === 'GET') {
        const owner = sessionOpenid(db, req);
        if (!owner) return send(res, 401, { ok: false, error: '请先完成微信登录。' });
        const rows = db.prepare('SELECT id, receiver, phone, region, detail FROM addresses WHERE device=?').all(owner);
        send(res, 200, { ok: true, addresses: rows });
        return;
      }
      if (url.pathname === '/api/orders' && req.method === 'POST') {
        const owner = sessionOpenid(db, req);
        if (!owner) return send(res, 401, { ok: false, paid: false, error: '请先完成微信登录。' });
        const cart = db.prepare('SELECT product_id AS productId, qty FROM cart_items WHERE device=?').all(owner);
        const priced = quote(db, cart);
        const address = db.prepare('SELECT receiver, phone, region, detail FROM addresses WHERE id=? AND device=?').get(body.addressId, owner);
        if (!address) return send(res, 400, { ok: false, paid: false, error: '请先选择收货地址' });
        if (!priced.lines.length) return send(res, 400, { ok: false, paid: false, error: '购物车是空的' });
        const id = 'YS' + Date.now().toString(36).toUpperCase();
        db.exec('BEGIN');
        try {
          db.prepare('INSERT INTO orders (id, device, status, amount_cents, items_json, address_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(id, owner, 'pending_payment', priced.amountCents, JSON.stringify(priced.lines), JSON.stringify(address), new Date().toISOString());
          for (const line of priced.lines) {
            const changed = db.prepare('UPDATE products SET stock=stock-? WHERE id=? AND stock>=?').run(line.qty, line.productId, line.qty);
            if (!changed.changes) throw Object.assign(new Error('库存不足'), { status: 409 });
          }
          db.prepare('DELETE FROM cart_items WHERE device=?').run(owner);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        send(res, 200, { ok: true, id, status: 'pending_payment', paid: false, amountCents: priced.amountCents });
        return;
      }
      if (url.pathname === '/api/orders' && req.method === 'GET') {
        const owner = sessionOpenid(db, req);
        if (!owner) return send(res, 401, { ok: false, error: '请先完成微信登录。' });
        const rows = db.prepare('SELECT id, status, amount_cents AS amountCents, created_at AS createdAt FROM orders WHERE device=? ORDER BY created_at DESC').all(owner);
        send(res, 200, { ok: true, orders: rows.map(row => ({ ...row, paid: row.status === 'paid' || row.status === 'shipped' || row.status === 'refund_requested' })) });
        return;
      }
      const payRoute = url.pathname.match(/^\/api\/orders\/([A-Za-z0-9]+)\/pay$/);
      if (payRoute && req.method === 'POST') {
        const order = ownedOrder(db, payRoute[1], sessionOpenid(db, req));
        if (!order) return send(res, sessionOpenid(db, req) ? 404 : 401, { ok: false, paid: false, error: sessionOpenid(db, req) ? '没有这张订单' : '请先完成微信登录。' });
        if (order.status === 'paid' || order.status === 'shipped') {
          return send(res, 200, { ok: true, paid: true, status: order.status, amountCents: order.amount_cents });
        }
        const gate = pay.assess();
        if (!gate.ready) {
          return send(res, 409, {
            ok: false,
            paid: false,
            status: order.status,
            amountCents: order.amount_cents,
            mode: 'merchant_missing',
            error: '微信支付还不能收款，没有向微信发起扣款。' + gate.reasons.join('；')
          });
        }
        if (!body.code) return send(res, 400, { ok: false, paid: false, error: '请先在微信里登录后再付款。订单仍是待支付。' });
        const identity = await pay.exchangeCode(String(body.code));
        if (identity.openid !== order.device) return send(res, 403, { ok: false, paid: false, error: '付款身份与下单身份不一致，没有发起扣款。' });
        db.prepare('UPDATE orders SET payer_openid=? WHERE id=?').run(identity.openid, order.id);
        const created = await pay.createJsapi({
          outTradeNo: order.id,
          amountCents: order.amount_cents,
          description: '小茶灵茶叶',
          openid: identity.openid
        });
        return send(res, 200, { ok: true, paid: false, status: 'pending_payment', amountCents: order.amount_cents, mode: 'jsapi', payment: created.payment });
      }
      const confirm = url.pathname.match(/^\/api\/orders\/([A-Za-z0-9]+)\/confirm$/);
      if (confirm && req.method === 'POST') {
        const confirmOwner = sessionOpenid(db, req);
        if (!confirmOwner) return send(res, 401, { ok: false, paid: false, error: '请先完成微信登录。' });
        if (!ownedOrder(db, confirm[1], confirmOwner)) return send(res, 404, { ok: false, paid: false, error: '没有这张订单' });
        const gate = pay.assess();
        if (!gate.ready) return send(res, 409, { ok: false, paid: false, error: '微信支付还不能查单，不能把收银台结果当成收款成功。' });
        const remote = await pay.queryOrder(confirm[1]);
        try {
          const saved = applyPayment(db, remote);
          return send(res, 200, { ok: true, ...saved });
        } catch (error) {
          return send(res, error.status || 409, { ok: false, paid: false, error: error.message });
        }
      }
      if (notify) {
        if (!pay.assess().ready) return send(res, 401, { ok: false, paid: false, error: '没有可用的微信支付验签材料，不能把通知当成付款成功。' });
        const payment = pay.verifyNotify({ headers: req.headers, rawBody: raw.toString('utf8') });
        applyPayment(db, payment);
        return send(res, 200, { code: 'SUCCESS', message: '成功' });
      }
      const refund = url.pathname.match(/^\/api\/orders\/([A-Za-z0-9]+)\/refund$/);
      if (refund && req.method === 'POST') {
        const refundOwner = sessionOpenid(db, req);
        if (!refundOwner) return send(res, 401, { ok: false, error: '请先完成微信登录。' });
        const order = db.prepare('SELECT id, status FROM orders WHERE id=? AND device=?').get(refund[1], refundOwner);
        if (!order) return send(res, 404, { ok: false, error: '没有这张订单' });
        if (order.status !== 'paid') return send(res, 409, { ok: false, paid: false, error: '订单没有完成真实支付，没有可退的款项。' });
        const id = token();
        db.prepare('INSERT INTO refunds (id, order_id, reason, status, created_at) VALUES (?, ?, ?, ?, ?)').run(id, order.id, String(body.reason || '').slice(0, 200), 'requested', new Date().toISOString());
        db.prepare("UPDATE orders SET status='refund_requested' WHERE id=?").run(order.id);
        send(res, 200, { ok: true, id, status: 'requested' });
        return;
      }
      if (url.pathname === '/api/admin/login' && req.method === 'POST') {
        if (!passwordMatches(db, body.password)) return send(res, 401, { ok: false, error: '管理员口令不正确' });
        const value = token();
        db.prepare('INSERT INTO admin_sessions (token, expires_at) VALUES (?, ?)').run(value, Date.now() + 12 * 60 * 60 * 1000);
        res.setHeader('Set-Cookie', `shop_admin=${value}; HttpOnly; Path=/; SameSite=Strict`);
        send(res, 200, { ok: true, token: value });
        return;
      }
      if (url.pathname.startsWith('/api/admin/')) {
        if (!isAdmin(db, req)) return send(res, 401, { ok: false, error: '需要管理员登录' });
      }
      if (url.pathname === '/api/admin/pay-status' && req.method === 'GET') {
        send(res, 200, { ok: true, ...pay.assess() });
        return;
      }
      if (url.pathname === '/api/admin/pay-config' && req.method === 'POST') {
        send(res, 200, { ok: true, ...pay.save(body) });
        return;
      }
      if (url.pathname === '/api/admin/audit' && req.method === 'GET') {
        send(res, 200, { ok: true, entries: db.prepare('SELECT at, actor, action, product_id AS productId, before_cents AS beforeCents, after_cents AS afterCents FROM audit_log ORDER BY id DESC LIMIT 50').all() });
        return;
      }
      if (url.pathname === '/api/admin/backup' && req.method === 'POST') {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const destDir = path.join(__dirname, 'data', 'backups');
        fs.mkdirSync(destDir, { recursive: true });
        const name = 'shop-' + stamp + '.sqlite';
        fs.copyFileSync(file, path.join(destDir, name));
        send(res, 200, { ok: true, file: name });
        return;
      }
      if (url.pathname === '/api/admin/products' && req.method === 'GET') {
        send(res, 200, { ok: true, products: db.prepare('SELECT * FROM products ORDER BY rowid').all().map(publicProduct) });
        return;
      }
      if (url.pathname === '/api/admin/products' && req.method === 'POST') {
        const id = 'new-' + token().slice(0, 12);
        const name = String(body.name || '').trim();
        const weight = String(body.weight || '').trim();
        const price = body.priceCents;
        if (!name || !weight || !Number.isInteger(price) || price < 0) return send(res, 400, { ok: false, error: '新商品需要名称、规格和整数价格（分）' });
        const image = body.imageBase64 ? saveImage(body.imageName, body.imageBase64) : '';
        db.prepare(`INSERT INTO products (id,name,weight,category,image,price_cents,price_confirmed,unavailable,year,stock,on_shelf,price_locked,source)
          VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, ?, 0, 0, '管理员新增')`).run(id, name.slice(0, 80), weight.slice(0, 40), String(body.category || '黑茶').slice(0, 20), image, price, String(body.year || '').slice(0, 4), Number.isInteger(body.stock) ? body.stock : 0);
        send(res, 200, { ok: true, id });
        return;
      }
      const edit = url.pathname.match(/^\/api\/admin\/products\/([A-Za-z0-9_-]+)$/);
      if (edit && req.method === 'PATCH') {
        const row = db.prepare('SELECT * FROM products WHERE id=?').get(edit[1]);
        if (!row) return send(res, 404, { ok: false, error: '没有这款商品' });
        let price = row.price_cents;
        if (Object.prototype.hasOwnProperty.call(body, 'priceCents')) {
          if (!Number.isInteger(body.priceCents) || body.priceCents < 0) return send(res, 400, { ok: false, error: '售价需要是不小于 0 的整数分' });
          if (body.priceCents !== row.price_cents) {
            db.prepare('INSERT INTO audit_log (at, actor, action, product_id, before_cents, after_cents) VALUES (?, ?, ?, ?, ?, ?)')
              .run(new Date().toISOString(), 'admin', row.price_locked === 1 ? 'change-confirmed-price' : 'change-price', row.id, row.price_cents, body.priceCents);
            price = body.priceCents;
          }
        }
        const next = {
          name: body.name != null ? String(body.name).slice(0, 80) : row.name,
          weight: body.weight != null ? String(body.weight).slice(0, 40) : row.weight,
          year: body.year != null ? String(body.year).slice(0, 4) : row.year,
          stock: Number.isInteger(body.stock) ? body.stock : row.stock,
          onShelf: body.onShelf === true || body.onShelf === false ? (body.onShelf ? 1 : 0) : row.on_shelf,
          unavailable: body.unavailable === true || body.unavailable === false ? (body.unavailable ? 1 : 0) : row.unavailable,
          price
        };
        let image = row.image;
        if (body.imageBase64) image = saveImage(body.imageName || row.image, body.imageBase64);
        db.prepare('UPDATE products SET name=?, weight=?, year=?, stock=?, on_shelf=?, unavailable=?, price_cents=?, image=? WHERE id=?')
          .run(next.name, next.weight, next.year, next.stock, next.onShelf, next.unavailable, next.price, image, row.id);
        send(res, 200, { ok: true, product: publicProduct(db.prepare('SELECT * FROM products WHERE id=?').get(row.id)) });
        return;
      }
      if (url.pathname === '/api/admin/orders' && req.method === 'GET') {
        const rows = db.prepare('SELECT id, status, amount_cents AS amountCents, carrier, tracking_no AS trackingNo, created_at AS createdAt, items_json, address_json FROM orders ORDER BY created_at DESC').all();
        send(res, 200, { ok: true, orders: rows.map(row => ({ ...row, paid: row.status === 'paid' || row.status === 'shipped' || row.status === 'refund_requested', items: JSON.parse(row.items_json), address: JSON.parse(row.address_json) })) });
        return;
      }
      const ship = url.pathname.match(/^\/api\/admin\/orders\/([A-Za-z0-9]+)\/ship$/);
      if (ship && req.method === 'POST') {
        const order = db.prepare('SELECT status FROM orders WHERE id=?').get(ship[1]);
        if (!order) return send(res, 404, { ok: false, error: '没有这张订单' });
        if (order.status !== 'paid') return send(res, 409, { ok: false, paid: false, error: '订单尚未真实支付，不能发货' });
        const carrier = String(body.carrier || '').slice(0, 40);
        const trackingNo = String(body.trackingNo || '').slice(0, 40);
        let wechatShipping = false;
        if (pay.assess().ready && typeof pay.uploadShipping === 'function') {
          const full = db.prepare('SELECT transaction_id, payer_openid, items_json FROM orders WHERE id=?').get(ship[1]);
          if (!full.transaction_id || !full.payer_openid) return send(res, 409, { ok: false, paid: true, error: '订单缺少微信支付单号，还不能同步发货。' });
          await pay.uploadShipping({ transactionId: full.transaction_id, openid: full.payer_openid, trackingNo, carrier, description: '小茶灵茶叶' });
          wechatShipping = true;
        }
        db.prepare("UPDATE orders SET status='shipped', carrier=?, tracking_no=? WHERE id=?").run(carrier, trackingNo, ship[1]);
        send(res, 200, { ok: true, wechatShipping, paid: true });
        return;
      }
      const decide = url.pathname.match(/^\/api\/admin\/refunds\/([a-f0-9]+)$/);
      if (decide && req.method === 'POST') {
        const row = db.prepare('SELECT * FROM refunds WHERE id=?').get(decide[1]);
        if (!row) return send(res, 404, { ok: false, error: '没有这条售后' });
        if (body.decision === 'reject') {
          db.prepare("UPDATE refunds SET status='rejected' WHERE id=?").run(row.id);
          db.prepare("UPDATE orders SET status='paid' WHERE id=? AND status='refund_requested'").run(row.order_id);
          return send(res, 200, { ok: true, status: 'rejected', paid: false });
        }
        if (!pay.assess().ready || typeof pay.refund !== 'function') return send(res, 409, { ok: false, paid: false, error: '没有微信退款回执，不能把售后标成已退款。' });
        const order = db.prepare('SELECT id, amount_cents FROM orders WHERE id=?').get(row.order_id);
        const remote = await pay.refund({ out_trade_no: order.id, out_refund_no: row.id, reason: row.reason, amount: { refund: order.amount_cents, total: order.amount_cents, currency: 'CNY' } });
        if (!remote || remote.status !== 'SUCCESS') return send(res, 409, { ok: false, paid: false, status: remote && remote.status || 'processing', error: '微信尚未确认退款成功，没有把售后标成已退款。' });
        db.prepare("UPDATE refunds SET status='refunded' WHERE id=?").run(row.id);
        db.prepare("UPDATE orders SET status='refunded' WHERE id=?").run(row.order_id);
        return send(res, 200, { ok: true, status: 'refunded', refunded: true });
      }
      send(res, 404, { ok: false, error: '没有这个接口' });
    } catch (error) {
      send(res, error.status || 500, { ok: false, paid: false, error: error.message || '服务异常' });
    }
  });
  return { server, db, imported };
}

if (require.main === module) {
  const { server, imported } = createServer();
  const port = Number(process.env.SHOP_PORT || 8787);
  server.listen(port, '127.0.0.1', () => {
    console.log(`商品服务已在 http://127.0.0.1:${port}/admin 启动，已导入 ${imported} 款。只监听本机。`);
    console.log('管理员口令在 server/admin-password.local.txt，该文件不进入 Git。');
    const gate = createPay().assess();
    console.log(gate.ready ? '微信支付已配置。客户端不能自行把订单改成已支付。' : '微信支付还不能收款：' + gate.reasons.join('；'));
  });
}

module.exports = { createServer, LOCKED };
