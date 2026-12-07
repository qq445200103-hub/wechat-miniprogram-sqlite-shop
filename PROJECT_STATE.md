# 小茶灵微信小程序 · 项目状态

更新时间：2026-12-03。当前版本为 V1.2.2。`shop.example.com` 已解析到 `YOUR_SERVER_IP`，独立 HTTPS 证书有效期至 2027-03-03。没有提交正式审核，没有真实扣款，没有购买新服务。

## 项目路径

`/path/to/workspace\Documents\Codex\2026-11-29\new-chat-3\小茶灵_1129体验工程`

小程序名称：小茶灵AI。AppID：`wx_your_appid_here`。主体：示例产区菁品家庭农场(普通合伙)。界面仍是文化馆。商品原文仍在 `utils/data.js`，同时导入本机 SQLite。交接说明见 `HANDOVER.md`。

## 回滚

本地 Git 提交 `f38f149` 是 V1.1.30。`53ae5e1` 是 V1.2.0。`dbc80dc` 记录 1.2.0 已上传且未提审。`dd57a65` 是 V1.2.1，只含支付检查，不含密钥和证书。`d55c794` 是 V1.2.2 部署准备。没有远程仓库。

## 已确认的 7 款起始售价

`utils/data.js` 里的起始价没有改。导入数据库后仍是这些价格。管理后台现在可以改价，改动写入 `audit_log`，已确认款的动作是 `change-confirmed-price`。

| 商品 | 规格 | 起始状态 |
|---|---|---|
| 示例黑茶龙珠 `longzhu` | 200g | 暂无货 |
| 示例黑茶龙珠 `YS-C6DCE47AA-SEA01` | 268g | 499 元 |
| 茯砖 `YS-4BC9315BD-SEA01` | 1.9kg | 899 元 |
| 茯砖 `YS-F5F6CC647-SEA01` | 1200g（14年双砖） | 1391 元 |
| 菁品芙蓉（大叶种功夫红茶）`YS-37CA246D7-SEA01` | 192g | 599 元，暂无货 |
| 湘尖 `YS-508A1ED5B-SEA01` | 1kg | 899 元，2017 年 |
| 安化小籽花生 `YS-71D372EFD-SEA01` | 3.2kg | 168 元 |

## V1.2.1 已做

- 微信支付 APIv3 接在本机服务里：登录换 openid、JSAPI 下单、通知验签、查单、退款、发货同步。客户端不能把自己标成已支付。
- 商户号 `1008744366`，简称青禾茶业示例茶业，收款主体青禾茶业示例有限公司。公钥模式，公钥编号 `PUB_KEY_ID_0111207154982026120300191683001601`。
- 本机证书：序列号 `4F3AD2F7026652A22580670EC0A8E0F47131FE85`，2026-12-03 至 2031-12-02，私钥与证书匹配。证书和私钥在 `server/secrets/`，被 Git 忽略。
- 管理后台有密钥录入表。APIv3 密钥和 AppSecret 只由店主在 `http://localhost:8787/admin` 输入，页面不回显。未勾选“已重置曾暴露的密钥”、或回调不是 https 时，`ready` 为假，不会向微信发起扣款。
- 订单金额只按数据库计算。通知或查单必须是 `SUCCESS`，且金额与订单一致，才会记成已支付。退款只有微信返回 `SUCCESS` 才记成已退款。未支付不能发货。
- 后台可备份数据库到 `server/data/backups/`，该目录不进入 Git，也不上传。
- `utils/shop-config.js` 的 `shopUrl` 是 `https://shop.example.com`。客户端不能自行把订单改成已支付。
- 2026-12-03 已上传开发版 1.2.2（1910067 字节，AppID `wx_your_appid_here`）。没有设为体验版，没有提交审核。
- 2026-12-03 测试：`node tests/shop.test.cjs` 为 `SHOP_TESTS_OK`；`node --test tests/pay.test.cjs` 3 项通过。测试使用临时库和生成的密钥，没有调用微信支付，也没有读取商户私钥。

## 服务器

已用现有部署密钥登录 `ubuntu@YOUR_SERVER_IP`，主机名 `VM-0-12-ubuntu`。2 核，内存约 1.9 GB，部署前可用约 866 MB，根分区 40 GB、已用 90%、剩余约 3.9 GB。负载接近 0。没有安装新软件。

8787 端口是原有语音服务 `even-voice-bridge`，没有动它。商城改听 `localhost:8791`。部署后商城进程约 52 MB，可用内存仍约 950 MB。`https://example.com` 和 `voice.example.com/health` 在重载 nginx 后仍是 200。

nginx 原配置已打包到服务器 `/var/backups/nginx-before-shop-20261203.tgz`。新站点文件只有 `/etc/nginx/sites-available/shop.example.com`。原有证书没有替换。公网访问 `/admin` 和 `/api/admin/` 返回 404。本机 `localhost:8791/admin` 返回 200。

服务 `xiaochaling-shop` 已设为开机启动。数据库每天 03:15 备份到 `/var/backups/xiaochaling-shop`，保留 7 天。2026-12-03 已生成一份约 90 KB 的备份。证书自动续期要等独立证书签发后，由服务器上已经启用的 `certbot.timer` 接管。

## 公网域名

公共 DNS 里 `example.com` 是 `YOUR_SERVER_IP`。2026-12-03 公网 DNS 已生效：阿里、腾讯和谷歌的解析都是 `YOUR_SERVER_IP`。独立证书只包含 `DNS:shop.example.com`，到期日 2027-03-03，由已启用的 certbot 定时续期。原网站证书没有替换。

## 建议上线值

公网验收已通过，小程序里的 `shopUrl` 和 `contentUrl` 已写成下面的地址。微信公众平台的服务器域名仍要管理员登录后保存，开发工具不能代填。

| 项目 | 值 |
|---|---|
| request 合法域名 | `https://shop.example.com` |
| downloadFile 合法域名 | `https://shop.example.com` |
| shopUrl | `https://shop.example.com` |
| 商品同步 | `https://shop.example.com/api/content` |
| 支付回调 | `https://shop.example.com/api/pay/notify` |
| 管理后台 | 继续只走本机 `http://localhost:8787/admin`。公网反代不开放 `/admin` 和 `/api/admin` |
| 新增费用 | 0 元。复用现有服务器和 DNSPod，证书用 Let's Encrypt。不买新机器，不开 19.9 元云开发，不开按量付费 |

回滚时只删除 `shop` 的解析、独立站点配置和本机 8787 进程，不替换现有证书，不改 `example.com` 的站点。

## 本轮安全验收

订单身份改为微信登录码换 openid，再由服务端保存 7 天会话。客户端只保存会话号，不保存 openid。没有会话不能看购物车和订单；别人的会话即使知道单号也返回 404。付款时的微信身份必须和下单身份一致，否则不发起扣款。支付通知仍要验签，金额不一致不入账。

服务器本机 `GET /api/content` 返回 25 款，268g 示例黑茶龙珠仍是 49900 分。公网 HTTPS 同步还没验收。手机在两个地址为空时仍用包内资料。

2026-12-03：`node tests/shop.test.cjs` 为 `SHOP_TESTS_OK`，`node --test tests/pay.test.cjs` 3 项通过。没有调用微信支付，没有真实扣款。日志只写了“还不能收款”的原因，没有密钥原文。

## 费用

本机服务 0 元。没有购买微信云开发 19.9 元套餐，没有打开按量付费。

## 未完成

2026-12-03 记忆中枢 MCP 仍没有完成工具发现，不能读取档案。5 处图片或规格不符没有替换，也没有生成包装图。

食品经营许可、客服电话、微信公众平台隐私指引仍未写入小程序。小程序里的隐私页不是已审核的隐私政策。

跨主体：小程序主体是示例产区菁品家庭农场(普通合伙)，收款和证书主体是青禾茶业示例有限公司。店主已说明 AppID 关联和交易结算授权完成。正式售卖前仍要由店主核对食品许可、类目、售后电话和结算账户是否与实际上架主体一致。

## 下一步

需要店主确认后才能做的事：

1. 登录微信公众平台 → 开发管理 → 开发设置 → 服务器域名。request 合法域名和 downloadFile 合法域名都填 `https://shop.example.com`。开发工具不能代填。
2. 在微信商户平台重置曾暴露的 APIv3 密钥。然后双击 `server/连接线上商品管理.cmd`，打开 `http://localhost:8788/admin`，只在页面里输入新密钥、AppSecret 和 `https://shop.example.com/api/pay/notify`。
3. 打开记忆中枢 → AI 接入口 → Cursor → 授权。
4. 在版本管理把新的开发版设为体验版。不提交正式审核，不发布，不真实扣款。
