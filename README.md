# <img src="assets/weatherkit-proxy.svg" width="32" height="32" align="center" alt="Weather Proxy 黑白图标"> WeatherKit-Proxy

这是一个对 [NSRingo/WeatherKit](https://github.com/NSRingo/WeatherKit) 进行重构与改造的项目，使其支持自主独立部署在 **Cloudflare Workers**、**Cloudflare Pages** 与 **Vercel**。项目移除了客户端本地 JS 重写逻辑，并提供独立部署与代理配置的动态下载。

代理替换的普通天气和空气质量数据有效期为 **5 分钟**，分钟降水为 **10 分钟**；预警保留 Apple 原事件及其有效期，匹配成功后摘要和原生详情沿用同一个事件 ID。数据有效期不等于 iOS 定时刷新承诺，也不会使手机已经保存的旧缓存立即失效。

有效的无雨、微量降水分钟预报同样保留在响应中，由天气客户端决定卡片呈现；代理不再因降水强度较低而主动删除该产品。

本项目包含对 NSRingo/WeatherKit 中 Apache-2.0 许可的源码及发布构建产物进行适配和修改的部分；其中 `wk2.js` 的上游来源为 v3.1.0 发布产物。具体来源与许可证信息请参阅 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。本项目为独立第三方项目，与 Apple Inc. 不存在官方关联、认可或赞助关系。

> 本项目不提供 Apple 服务、账号、授权凭证或数据访问权限。使用者应仅处理其依法且依约有权访问的数据，并自行遵守适用法律、相关服务条款及第三方数据源的使用要求。

服务支持 iOS 27.3 使用的 WeatherKit v3 接口。升级服务后，请重新下载或刷新客户端配置，使 `/api/v3/weather/` 请求也能经由代理转发。

---

## 🚀 部署指南

### 部署到 Cloudflare Workers

#### 方式 1：通过 Cloudflare 网页后台部署
1. 登录您的 [Cloudflare 仪表板](https://dash.cloudflare.com/)。
2. 依次进入 **Workers 和 Pages** -> **创建** -> **克隆 Git 存储库**。
3. 在 **Git 存储库 URL** 输入框中，直接填入本项目的 Git 地址：
   `https://github.com/meme-lau/weatherkit-proxy.git`
4. 点击 **下一步**，Cloudflare 将在云端自动完成打包构建并为您分配部署的 Workers 域名。

#### 方式 2：通过本地命令行部署（适合开发者）
##### 1. 准备工作
- 确保您本地已安装 [Node.js](https://nodejs.org/) 环境。
- 准备一个 Cloudflare 账号。

##### 2. 克隆项目与安装依赖
```bash
git clone https://github.com/meme-lau/weatherkit-proxy.git
cd weatherkit-proxy
npm install
```

##### 3. 登录并一键部署
```bash
# 登录您的 Cloudflare 账号
npx wrangler login

# 部署服务
npm run deploy:wrangler
```

---

### 部署到 Cloudflare Pages

项目已提供 Pages Functions 入口 `functions/[[route]].js`。安装依赖并登录 Cloudflare 后运行：

```bash
npm run deploy:pages
```

本地调试 Pages Functions 可运行 `npm run dev:pages`。

---

### 部署到 Vercel

#### 方式 1：通过 Vercel 网页后台部署

1. 登录您的 [Vercel 控制台](https://vercel.com/)。
2. 依次点击 **Add New** -> **Project**。
3. 导入您 Fork 或克隆的 GitHub 仓库。
4. Vercel 将会自动识别根目录下的 `vercel.json` 并应用配置（无需修改构建配置，框架默认选择 `Other` 即可）。
5. 点击 **Deploy** 进行部署，Vercel 将在云端自动完成打包构建并为您分配部署的 Vercel 域名。

#### 方式 2：通过本地命令行部署（适合开发者）

##### 1. 准备工作

- 确保您本地已安装 [Node.js](https://nodejs.org/) 环境。
- 准备一个 Vercel 账号。

##### 2. 克隆项目与安装依赖

```bash
git clone https://github.com/meme-lau/weatherkit-proxy.git
cd weatherkit-proxy
npm install
```

##### 3. 登录并一键部署

```bash
# 登录您的 Vercel 账号
npx vercel login

# 部署服务
npm run deploy:vercel
```

---

## 可选部署 · 并发查询和风与 iRingo 预警

在 Vercel 设置 `QWEATHER_IRINGO_FALLBACK=1` 并重新部署后，代理同时请求和风预警网页和 [iRingo 的公共 Pages 服务](https://github.com/NSRingo/WeatherKit/blob/febf3c753ad518cc61610e6be554e1f51d2f965f/modules/iRingo.WeatherKit.Rewrite.srmodule#L8-L9)，优先采用第一份能匹配全部 Apple 预警的结果，并取消另一路。**升级前已启用此开关的部署也会切换到并发模式，每次查询都会联系公共服务，无需等待和风返回 403。** 默认关闭，删除该变量并重新部署即可恢复仅查询和风。客户端设为 `WeatherKit` 可关闭预警补全。

- 公开服务会收到城市标识、归一化语言和根据地区编号确定的国家代码。代理只设置 JSON 接收头，不转发设备坐标、Apple 授权、Cookie、客户端配置、事件 ID 或自建服务密钥。运行平台可能附加网络和请求追踪信息。
- 两路共用 4 秒上限，各请求一次。先返回的来源只能匹配部分预警时，继续等待另一路。两路均已结束或时间用尽后，采用匹配数量更多的一份，数量相同时保留先返回的一份。公共服务仅接受与城市和和风来源网址相符的 JSON，拒绝跳转。两路都不可用时保留 Apple 原摘要和链接，原生详情为空。
- v2/v3 摘要只补全能唯一匹配的事件，全部匹配时才改写详情链接。通用标题会参考 Apple 提供的具体灾害名称。预警类型或解除状态冲突时保留原始信息。打开原生详情时重新并发查询，必须匹配全部原事件并沿用 Apple 事件 ID、过期时间和事件结束时间。旧链接和城市查询缺少时间时省略相应字段。普通天气、空气质量和降水不受影响。
- 在 Vercel 日志中检索 `WeatherAlerts.race`，查看耗时 `elapsedMs` 和结果 `winner`。`QWeather` 或 `iRingo` 表示采用的数据源，`none` 表示两路都没有可用结果，`timeout` 表示达到时间上限。
- 如设置了 `QWEATHER_PAGES_URL`，则只走下方的自建服务，不会调用公共端点。请勿把公共服务地址设为自建服务地址。

## 可选部署 · Vercel 通过自建 Pages 查询预警

当 Vercel 从和风预警网页收到 403 时，可以把预警网页的请求和解析放在独立的 [Pages Functions 服务](alert-pages/functions/api/alerts.js) 上。普通天气、空气质量、Apple 事件匹配和原生详情仍由 Vercel 处理。已有的客户端重写规则无需更改。这条路径不需要和风 API Key。

```text
手机 → Vercel → Apple WeatherKit
             ↳ 自建 Pages /api/alerts → 和风预警页
```

Vercel 只发送公开地区标识、网页语言和服务间鉴权头。Pages 只接受经过认证的 GET 请求，固定访问和风预警网址，拒绝重定向。请求不包含设备坐标、Apple 授权、Cookie、客户端配置或原始事件 ID。服务端日志只记录诊断信息，平台访问日志可能包含公开地区标识。

### 首次部署

1. 安装依赖并登录 Wrangler。在 `alert-pages/wrangler.jsonc` 中设置独立的 Pages 项目名。新建项目时把生产分支设成 `main`。如果已有同名项目，先确认归属和用途。
2. 生成独立随机密钥并保存在密码管理器中。建议用 32 个随机字节的十六进制表示。将它作为 `QWEATHER_PAGES_SECRET` 绑定到 Pages 生产环境。不要将密钥写到代码、URL 或客户端参数中。
3. 从仓库根目录部署独立服务。若使用自定义域名，在 Pages 项目中[绑定域名](https://developers.cloudflare.com/pages/configuration/custom-domains/)，等 HTTPS 验证通过再接入。

```bash
# 下列项目名与 alert-pages/wrangler.jsonc 保持一致
npx wrangler pages project create memestudio-weatherkit-alerts --production-branch main
npx wrangler pages secret put QWEATHER_PAGES_SECRET --project-name memestudio-weatherkit-alerts
npm run deploy:alerts -- --branch main
```

4. 在 Vercel 预览环境配置下表中的变量并重新部署。选取当前有预警的城市，验证 v2/v3 摘要与 v1 详情一致后，再在生产环境设置同样的变量并部署。原有 `deploy:pages` 命令部署的是完整代理，预警专用服务使用 `deploy:alerts`。

| Vercel 环境变量 | 内容 |
| --- | --- |
| `QWEATHER_PAGES_URL` | 自建 Pages 的 HTTPS 源地址，例如 `https://alerts.example.org`，不包含路径、查询参数或账号信息 |
| `QWEATHER_PAGES_SECRET` | 与 Pages 相同的密钥，设为敏感变量。使用 32 至 256 个字母、数字或 `._~-` 字符 |

### 验证与回滚

- 本地运行 `npm run dev:alerts`，默认端口为 8791。为 Wrangler 配置单独的本地测试密钥。用 `npm test` 检查鉴权、降级以及 v2/v3 到 v1 的事件匹配。
- 访问 `/api/alerts?region=shenzhen-101280601&lang=zh-CN` 必须发送 `Authorization: Bearer <共享密钥>`。缺少凭据返回 401，服务密钥未配置返回 503。网页确认无预警时返回 200 和空列表，和风返回 403 时中转返回 424，其他上游错误或无法识别网页返回 502，抓取超时返回 504。
- 开启后，Vercel 直接查询 Pages，最多等待 5 秒。Pages 请求和风最多等待 4 秒。Vercel 日志可检索 `WeatherAlerts.pages`，Pages 日志可检索 `QWeather.FetchWeatherAlertPage`。失败时保留 Apple 原摘要，详情请求只展示仍可匹配的原事件，不重试第三方数据源。
- 验收时需要用同一条仍在生效的预警测试 Vercel 正式部署和用户域名。仅预览成功或接口返回 200 空列表均不能证明补全正常。若上游返回 403，Pages 和 Vercel 会区分带 [Cloudflare 验证头](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/)的 `cloudflare-challenge` 和普通拒绝。Pages 对调用方返回 424（依赖服务拒绝请求），只有经过鉴权的调用会收到分类信息。保留 Apple 摘要，不解析验证页。
- 删除 Vercel 的 `QWEATHER_PAGES_URL` 并重新部署后，代理按上方的 iRingo 开关选择并发查询或仅直连和风。客户端将天气预警数据源设为 `WeatherKit` 可关闭补全。

---

## ⚙️ 可视化配置中心与一键导入

部署成功后，**直接在浏览器中访问您部署的服务根路径地址**即可打开专有的**无状态配置中心**：
`https://<your-deployed-host>/`

| 配置中心主页 | 自定义参数配置面板 |
| :---: | :---: |
| <img src="assets/3c8a01019ba9969d481fa773173e5c90.jpg" width="290" alt="配置中心主页" /> | <img src="assets/a32af4e4e75a677a6931c6b3bdc986df.jpg" width="290" alt="配置面板" /> |

### 🎨 核心功能特点

- ⚡ **极简客户端导入**：界面预整合了主流代理客户端卡片（**Shadowrocket、Surge、Loon、Stash、Egern**）。选中对应客户端，即可直接进行**一键拉起导入**、**一键复制订阅链接**或**直接下载配置文件**。
- ⚙️ **多预设参数配置 (Preset Panels)**：
  - **快速预设选项卡**：支持在 **“纯彩云配置”**、**“纯和风配置”** 与 **“高级配置”** 间无缝切换，快速设置彩云 Token 或和风 Token & Host。
  - **数据源深度定制**：在高级配置中，可独立选择并混合搭配天气、降水、空气指数、污染物等不同提供商，并控制是否启用网页预警补全。
  - **天气预警补全**：解析 Apple FlatBuffer 提供的和风灾害预警页面，不需要和风 API Key，仅补全 Apple 已有摘要。默认在网页不可用时保留 Apple 原始预警。自用 Vercel 部署可配置独立的 Pages 预警服务，也可选择 WeatherKit 完全关闭补全。
  - **内置算法与多国标准适配**：内置空气质量换算公式，支持中国国标 (HJ 633-2012 / 2025年草案)、美国 NowCast、欧盟 EAQI、德国 LQI 等；支持多达 18 种空气替换目标标准。
  - **性能与额外开关**：提供**边缘节点缓存 (EdgeCache)** 开关提升二次请求响应速度，并可自由开启逐日/逐小时预报数据源替换。
  - **部署域名分流**：可为自建 Cloudflare Workers / Pages 或 Vercel 域名单独填写客户端策略组；留空时保持 `DIRECT`。
- 💾 **一键分享与备份**：提供“备份/分享此配置页链接”按钮，点击后将当前全部配置状态编码打包进 URL 链接中。您可以通过该链接在其他设备上直接还原并同步您的所有设置。
  - **安全提示**：Base32 仅用于编码兼容，并非加密。自定义 Token 会随配置写入导入/分享 URL，可能进入浏览器历史和托管平台访问日志；请勿公开转发含 Token 的链接，若曾误发请及时轮换 Token。
