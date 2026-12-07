const Shop = require('../../utils/shop');
Page({
  data: { lines: [], amount: '', notice: '结算服务未连接。这里不会显示支付成功。' },
  onShow() {
    if (!Shop.enabled) return;
    Shop.request('/api/cart', 'GET').then(body => {
      this.setData({
        lines: body.lines,
        amount: (body.amountCents / 100).toFixed(2).replace(/\.00$/, ''),
        notice: '金额由服务端按商品库计算。支付回执到达前，订单保持待支付。'
      });
    }).catch(error => this.setData({ notice: error.message }));
  }
});
