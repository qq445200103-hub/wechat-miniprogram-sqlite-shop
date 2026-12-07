const C = require('../../utils/common');

Page(Object.assign({}, C.handlers, {
  data: {
    articles: C.articles(C.D.articles.slice(0, 3)),
    teaBreezeVisible: true
  },
  onShow() {
    this.refresh();
    C.syncContent().then(() => this.refresh());
  },
  onHide() {
    this.finishTeaBreeze();
  },
  finishTeaBreeze() {
    if (this.data.teaBreezeVisible) {
      this.setData({ teaBreezeVisible: false });
    }
  },
  refresh() {
    this.setData({
      products: C.products(C.D.products.slice(0, 4)),
      articles: C.articles(C.D.articles.slice(0, 3))
    });
  }
}));
