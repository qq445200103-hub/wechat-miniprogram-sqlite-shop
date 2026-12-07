const Shop = require('../../utils/shop');
Page({
  data: { receiver: '', phone: '', region: '', detail: '', notice: '' },
  set(e) { this.setData({ [e.currentTarget.dataset.key]: e.detail.value }); },
  save() {
    if (!Shop.enabled) return this.setData({ notice: '结算服务未连接，地址只可在店主电脑联调时保存。' });
    Shop.request('/api/addresses', 'POST', {
      receiver: this.data.receiver, phone: this.data.phone, region: this.data.region, detail: this.data.detail
    }).then(body => {
      wx.setStorageSync('ys-shop-address', body.id);
      wx.navigateTo({ url: '/pages/orders/index?create=1' });
    }).catch(error => this.setData({ notice: error.message }));
  }
});
