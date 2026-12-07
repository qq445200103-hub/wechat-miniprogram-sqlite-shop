const Shop = require('../../utils/shop');
Page({
  data: { orders: [], notice: '结算服务未连接。' },
  onLoad(query) { this.create = query.create === '1'; },
  onShow() {
    if (!Shop.enabled) return;
    const run = this.create
      ? Shop.request('/api/orders', 'POST', { addressId: wx.getStorageSync('ys-shop-address') }).then(() => {
        this.create = false;
        this.setData({ notice: '订单已生成，仍是待支付。点去支付后，只有服务器核对微信结果才会显示已支付。' });
      })
      : Promise.resolve();
    run.then(() => Shop.request('/api/orders', 'GET')).then(body => {
      this.setData({
        orders: body.orders.map(item => ({ ...item, yuan: (item.amountCents / 100).toFixed(2).replace(/\.00$/, ''), paidText: item.paid ? '已支付' : '待支付，未收款' })),
        notice: body.orders.some(item => item.paid) ? '' : '没有一张订单被确认为已支付。'
      });
    }).catch(error => this.setData({ notice: error.message }));
  },
  pay(e) {
    const id = e.currentTarget.dataset.id;
    Shop.loginCode().then(code => Shop.request('/api/orders/' + id + '/pay', 'POST', { code })).then(body => {
      if (!body.payment || typeof wx.requestPayment !== 'function') {
        this.setData({ notice: '没有拉起微信支付。订单仍是待支付。' });
        return;
      }
      wx.requestPayment({
        ...body.payment,
        success: () => {
          Shop.request('/api/orders/' + id + '/confirm', 'POST', {}).then(saved => {
            this.setData({ notice: saved.paid ? '服务器已核对微信支付结果。' : '收银台已返回，服务器尚未确认收款，订单仍是待支付。' });
            this.onShow();
          }).catch(error => this.setData({ notice: error.message }));
        },
        fail: () => this.setData({ notice: '付款没有完成。订单仍是待支付。' })
      });
    }).catch(error => this.setData({ notice: error.message }));
  },
  refund(e) {
    Shop.request('/api/orders/' + e.currentTarget.dataset.id + '/refund', 'POST', { reason: '申请售后' })
      .then(() => this.onShow())
      .catch(error => this.setData({ notice: error.message }));
  }
});
