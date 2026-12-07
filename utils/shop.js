const config = require('./shop-config');

function unavailable(message) {
  const error = new Error(message || '结算服务未连接。手机上不能把这张单当成已付款。');
  error.local = true;
  return error;
}

function raw(pathname, method, data, token) {
  if (!config.shopUrl) return Promise.reject(unavailable());
  return new Promise((resolve, reject) => {
    wx.request({
      url: config.shopUrl + pathname,
      method,
      data,
      timeout: 8000,
      header: token ? { Authorization: 'Bearer ' + token } : {},
      success(res) {
        const body = res.data || {};
        if (res.statusCode >= 200 && res.statusCode < 300 && body.ok !== false) resolve(body);
        else {
          const error = new Error(body.error || '结算没有完成');
          error.status = res.statusCode;
          reject(error);
        }
      },
      fail() { reject(unavailable('连不上结算服务')); }
    });
  });
}

function loginCode() {
  return new Promise((resolve, reject) => {
    if (typeof wx === 'undefined' || typeof wx.login !== 'function') {
      reject(unavailable('请在微信里打开后再继续'));
      return;
    }
    wx.login({
      success(res) { res.code ? resolve(res.code) : reject(new Error('微信没有返回登录码，没有创建身份。')); },
      fail() { reject(new Error('微信登录没有完成，没有创建身份。')); }
    });
  });
}

function session(force) {
  if (!force) {
    const saved = wx.getStorageSync('ys-shop-session');
    if (saved) return Promise.resolve(saved);
  }
  return loginCode().then(code => raw('/api/session', 'POST', { code })).then(body => {
    if (!body.token) throw new Error('服务器没有建立登录身份。');
    wx.setStorageSync('ys-shop-session', body.token);
    return body.token;
  });
}

function request(pathname, method, data, retried) {
  return session(retried).then(token => raw(pathname, method, data, token)).catch(error => {
    if (error.status === 401 && !retried) {
      try { wx.removeStorageSync('ys-shop-session'); } catch (ignore) {}
      return request(pathname, method, data, true);
    }
    throw error;
  });
}

function add(productId, qty) {
  return request('/api/cart', 'POST', { productId, qty });
}

module.exports = { request, session, add, loginCode, enabled: !!config.shopUrl };
