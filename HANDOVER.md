# 小茶灵微信小程序 V1.2.2 交接

项目路径：`/path/to/workspace\Documents\Codex\2026-11-29\new-chat-3\小茶灵_1129体验工程`

小程序名称：小茶灵AI。AppID：`wx_your_appid_here`。主体：示例产区菁品家庭农场(普通合伙)。这是原来的文化馆小程序，没有另起一套。

## 回滚

本地 Git 已建立，没有推送到任何远程仓库。

- `f38f149`：V1.1.30 文化馆，含已确认的 7 款商品。
- `53ae5e154cd7d44658afd088bdb4f1ffbd010d82`：V1.2.0 本机商品库、中文管理后台、购物车到售后的未支付流程。
- `dbc80dc`：记录开发版 1.2.0 已上传、未提审。
- `dd57a65`：V1.2.1 支付检查。证书、私钥、APIv3 密钥、AppSecret 和管理员口令都没有进入提交。
- `d55c794`：V1.2.2 部署准备。没有改正式服务器或 DNS。
- 退回文化馆版本：`git checkout f38f149`。不要使用会改写历史的命令。
- 本机没有设置 Git 用户名。以往提交只用了当次命令的作者环境变量，没有改 Git 配置。

## 架构

继续使用本机 Node 与 SQLite，只监听 `localhost:8787`。没有替换文化馆界面，没有购买云开发，没有改 `example.com`。

2026-12-03 已登录 `ubuntu@YOUR_SERVER_IP`。磁盘剩余约 3.9 GB，可用内存约 866 MB，没有因为资源不足停下来，也没有安装新软件。原语音服务继续占用 8787。商城服务 `xiaochaling-shop` 只听 `localhost:8791`，开机自启。nginx 只新增 `shop.example.com`，原站点和原证书没换。重载后 `example.com` 与 `voice.example.com/health` 仍是 200。

公网 nginx 对 `/admin` 和 `/api/admin/` 返回 404。店主在自己电脑双击 `server/连接线上商品管理.cmd`，浏览器打开 `http://localhost:8788/admin`。这条 SSH 转发连到服务器上的商品库。管理员口令仍是本机 `server/admin-password.local.txt` 里原来的那一串，没有显示在日志里。

数据库每天 03:15 备份到服务器 `/var/backups/xiaochaling-shop`，保留 7 天。nginx 变更前的配置在 `/var/backups/nginx-before-shop-20261203.tgz`。回滚时停用 `xiaochaling-shop`，删掉 `sites-enabled/shop.example.com`，再执行 `nginx -t && systemctl reload nginx`。不要动其他站点文件。

2026-12-03 公网验收：`https://shop.example.com/api/health` 为 200，`/api/content` 返回 25 款且 268g 示例黑茶龙珠为 49900 分，`/admin` 和 `/api/admin/products` 为 404，未签名支付回调为 401。`example.com` 与 `voice.example.com/health` 仍为 200。`shopUrl` 是 `https://shop.example.com`，`contentUrl` 是 `https://shop.example.com/api/content`。

request 与 downloadFile 合法域名都是 `https://shop.example.com`。支付回调是 `https://shop.example.com/api/pay/notify`。线上管理后台通过 `server/连接线上商品管理.cmd` 打开 `http://localhost:8788/admin`，公网反代不转发 `/admin` 和 `/api/admin`。费用为 0。回滚时停用 `xiaochaling-shop`，删除 `sites-enabled/shop.example.com` 后重载 nginx，不要动 8787 上的语音服务。

商品从 `utils/data.js` 导入。7 款起始价仍是 V1.1.30 确认值。后台可以改价，并写入 `audit_log`。`price_locked` 标记保留，用来区分 `change-confirmed-price` 和 `change-price`。

## 怎么运行

双击 `server/启动商品管理.cmd`，或在项目目录执行 `node server/shop.cjs`。

后台地址：`http://localhost:8787/admin`

管理员口令写在 `server/admin-password.local.txt`。这个文件被 Git 忽略，不要发到别处。

后台可以改名称、图片、售价、规格、年份、库存、上下架和暂无货。改价会出现在「改价记录」。点「备份本机数据库」会复制到 `server/data/backups/`，不会上传。

## 支付

商户号 `1008744366`。收款主体与证书单位是青禾茶业示例有限公司。公钥编号 `PUB_KEY_ID_0111207154982026120300191683001601`。

证书在 `server/secrets/`：序列号 `4F3AD2F7026652A22580670EC0A8E0F47131FE85`，有效期至 2031-12-02，私钥与证书匹配。`server/secrets/`、`*.pem`、`*.p12` 和 `server/secrets.local.json` 都已忽略。不要把私钥、证书或密钥放进 Git、聊天或记忆中枢。

店主在后台输入三项，页面不会回显：

1. 重置后的 32 位 APIv3 密钥。曾经暴露过的那把必须先在商户平台作废。
2. 32 位十六进制 AppSecret。
3. https 支付回调地址，并勾选“已重置曾暴露的 APIv3 密钥”。

缺任何一项时，支付接口返回未支付，不向微信下单。配齐后，小程序用 `wx.login` 取 code，服务端换 openid 并按下单金额创建 JSAPI。`wx.requestPayment` 返回后，页面再请求 `/confirm`，由服务端查单。只有验签通过的回调，或查单结果为 `SUCCESS` 且金额一致，才会把订单改成已支付。金额不一致、伪造通知、未支付发货、没有 `SUCCESS` 的退款，都会被拒绝。

下单身份来自微信 `jscode2session`。服务端只把 openid 放进会话表，返回给手机的是随机会话号。没有有效会话不能访问购物车、地址和订单。另一个微信用户即使知道单号，付款、查单和退款也会得到 404。付款身份如果和下单身份不同，不会向微信下单。

`GET /api/content` 用数据库覆盖文化馆资料里的名称、规格、年份、售价、上下架和暂无货。服务器本机已返回 25 款，268g 示例黑茶龙珠为 49900 分。公网 HTTPS 还没有这个地址，所以手机地址仍为空，也还没有上传新的开发版。

测试：`node tests/shop.test.cjs` 结果为 `SHOP_TESTS_OK`。`node --test tests/pay.test.cjs` 3 项通过。2026-12-03 再次执行。测试没有访问 `api.mch.weixin.qq.com`。

2026-12-03 已上传开发版 1.2.2，包体 1910067 字节。服务端和密钥没有打进包。没有设为体验版，没有提交审核。

## 图片

2026-12-03 记忆中枢 MCP 在本轮没有完成工具发现，不能读取档案，也没有绕过授权。5 处仍未替换：200g 示例黑茶龙珠图上是 268g；1.9kg 茯砖图是贡赋1391 纸袋；1200g 双砖图上是 800g×2；192g 菁品芙蓉图上是 96g 和熠明贡茶；3.2kg 花生盒上看不到 3.2kg。没有生成或借用包装图。

## 还要老板处理

1. 登录微信公众平台 → 开发管理 → 开发设置 → 服务器域名。request 与 downloadFile 都填 `https://shop.example.com`。
2. 到商户平台重置曾暴露的 APIv3 密钥。
3. 双击 `server/连接线上商品管理.cmd`，打开 `http://localhost:8788/admin`，输入新密钥、AppSecret 和 `https://shop.example.com/api/pay/notify`，并勾选已重置。不要把密钥发到聊天、Git 或记忆中枢。
4. 打开记忆中枢 → AI 接入口 → Cursor 这一行 → 授权。一键接入不等于授权档案。
6. 在微信公众平台把新的开发版设为体验版并生成二维码。
7. 补食品经营许可或预包装食品备案、客服电话，并在公众平台填写隐私指引。
8. 核对跨主体经营、商品销售、结算和售后是否与示例产区菁品家庭农场(普通合伙)及青禾茶业示例有限公司的实际安排一致。
9. 不提交正式审核，不发布，不真实扣款，除非店主另行授权。
