const D=require('./data');
const core=require('./content-core');
const config=require('./content-config');
let pending=null,last=0;
function apply(payload){D.products=payload.data.products;D.articles=payload.data.articles;}
function asset(name){if(/^https:\/\//.test(name||''))return name;if(/^\/media\//.test(name||'')){const match=config.contentUrl.match(/^(https:\/\/[^/]+)/);return match?match[1]+name:'';}return '/assets/'+name;}
function sync(force){if(!/^https:\/\//.test(config.contentUrl||''))return Promise.resolve(false);if(pending)return pending;if(!force&&Date.now()-last<(config.refreshSeconds||60)*1000)return Promise.resolve(false);pending=new Promise(resolve=>{wx.request({url:config.contentUrl,method:'GET',timeout:config.timeoutMs||8000,success(res){try{if(res.statusCode!==200)throw Error('not ready');const payload=core.validate(res.data);apply(payload);try{wx.setStorageSync('ys-v2-content-cache',{url:config.contentUrl,payload});}catch(_){}last=Date.now();resolve(true);}catch(_){resolve(false);}},fail(){resolve(false);},complete(){pending=null;}});});return pending;}
if(config.contentUrl){try{const cached=wx.getStorageSync('ys-v2-content-cache');if(cached&&cached.url===config.contentUrl)apply(core.validate(cached.payload));}catch(_){} }
module.exports={sync,asset,enabled:!!config.contentUrl};
