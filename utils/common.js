const D = require('./data');
const Source = require('./content-source');
const Core = require('./content-core');
const memory = {};
function read(key, fallback) { if(Object.prototype.hasOwnProperty.call(memory,key))return memory[key];try { const value=wx.getStorageSync('ys-v1-'+key);return value === '' || value === undefined ? fallback : value; } catch (_) { return fallback; } }
function write(key,value) { memory[key]=value;try {wx.setStorageSync('ys-v1-'+key,value);return true;}catch(_){return false;} }
function saved() { const list=read('saved',[]);return Array.isArray(list)?list.filter(id=>D.products.some(p=>p.id===id)):[]; }
function products(list) {const ids=saved();return list.map(p=>Object.assign({},p,{isSaved:ids.indexOf(p.id)>=0,imageUrl:Source.asset(p.image),priceLabel:Core.priceLabel(p),unavailable:p.unavailable===true,yearLabel:p.year?String(p.year):''}));}
function articles(list) {return list.map(a=>Object.assign({},a,{imageUrl:Source.asset(a.image),dateLabel:Core.dateLabel(a.publishedAt)}));}
function today(){const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
const tabs=['home','tea','culture','visit'];
const handlers={
  onPullDownRefresh(){Source.sync(true).then(()=>{if(this.refresh)this.refresh();wx.stopPullDownRefresh();});},
  go(e){const page=e.currentTarget.dataset.page; if(tabs.indexOf(page)>=0)wx.switchTab({url:'/pages/'+page+'/index'});else wx.navigateTo({url:'/pages/'+page+'/index'});},
  toggleSaved(e){const id=e.currentTarget.dataset.id;const product=D.products.find(p=>p.id===id);if(!product)return;if(product.unavailable===true&&saved().indexOf(id)<0){wx.showToast({title:'暂无货',icon:'none'});return;}const ids=saved();const at=ids.indexOf(id);if(at>=0)ids.splice(at,1);else ids.push(id);const ok=write('saved',ids);if(this.refresh)this.refresh();wx.showToast({title:ok?(at>=0?'已从茶单移除':'已加入茶单'):'仅本次打开保留',icon:'none'});},
  preview(e){const image=e.currentTarget.dataset.image;wx.previewImage({current:'/assets/'+image,urls:D.gallery.map(g=>'/assets/'+g.image)});}
};
module.exports={D,read,write,saved,products,articles,today,handlers,syncContent:Source.sync,contentEnabled:Source.enabled};
