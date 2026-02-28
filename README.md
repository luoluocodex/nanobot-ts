# nanobot-ts

`nanobot-ts` 是 `HKUDS/nanobot` 的 TypeScript 迁移项目。
这份 README 面向第一次接触该项目的同学，重点讲清楚：
- 这是什么
- 怎么快速跑起来
- 怎么接入飞书机器人

## 沟通与技术合作

<p align="center">
  <img src="./QR.png" alt="技术交流二维码" width="260" />
</p>
<p align="center">
  欢迎围绕 AI Agent、工程落地与系统迁移等方向交流。<br/>
  如果你有项目合作、技术咨询或联合研发需求，欢迎扫码联系。
</p>

## 1. 先看懂：你在运行什么

你可以把项目理解为一个“可接入飞书的 AI 机器人服务”。

它的工作方式很简单：
1. 你在飞书发消息
2. 机器人收到消息
3. 机器人调用你配置的 LLM
4. 把回复发回飞书

生产运行入口是：
- `gateway` 命令（不是 `channels status/simulate`）

---

## 2. 小白快速开始（推荐：Docker）

下面步骤默认你已经安装好 Docker。

### 2.1 拉起一个本地镜像（两种方式选一种）

方式 A：你自己构建
```bash
docker build -t nanobot-ts:local -f Dockerfile .
```

方式 B：使用已发布镜像（如果仓库已经发布）
```bash
docker pull ghcr.io/<github_owner>/nanobot-ts:latest
```

### 2.2 准备持久化目录（非常重要）

容器内配置在 `/root/.nanobot`，必须持久化，否则重启会丢配置。

本地 Docker volume 方式：
```bash
docker volume create nanobot_home_local
```

### 2.3 初始化配置（只需一次）

如果你用本地构建镜像：
```bash
docker run --rm \
  -v nanobot_home_local:/root/.nanobot \
  nanobot-ts:local \
  onboard
```

如果你用 GHCR 镜像：
```bash
docker run --rm \
  -v nanobot_home_local:/root/.nanobot \
  ghcr.io/<github_owner>/nanobot-ts:latest \
  onboard
```

---

## 3. 飞书机器人创建与接入（主线）

## 3.1 在飞书后台创建应用

路径（飞书开放平台）：
1. 进入 `https://open.feishu.cn/app`
2. 点击“创建企业自建应用”
3. 添加应用能力：`机器人`
4. 在“凭证与基础信息”记下：
- `App ID`
- `App Secret`
5. 在“事件与回调”中：
- 接收方式选择“长连接”
- 订阅事件：`im.message.receive_v1`
6. 在“权限管理”里开通消息收发相关权限
7. 在“版本管理与发布”里发布到测试范围

## 3.2 把飞书配置写入项目

需要修改配置文件：
- 容器内路径：`/root/.nanobot/config.json`
- 如果你用 volume：它在 Docker volume `nanobot_home_local` 中

建议直接用下面命令写入（把占位符换成你的值）：
```bash
docker run --rm \
  -e FEISHU_APP_ID='<YOUR_FEISHU_APP_ID>' \
  -e FEISHU_APP_SECRET='<YOUR_FEISHU_APP_SECRET>' \
  -v nanobot_home_local:/root/.nanobot \
  node:22-alpine sh -lc '
node << "EOF2"
const fs = require("fs");
const p = "/root/.nanobot/config.json";
const c = JSON.parse(fs.readFileSync(p, "utf8"));

c.channels.feishu = c.channels.feishu || {};
c.channels.feishu.enabled = true;
c.channels.feishu.appId = process.env.FEISHU_APP_ID;
c.channels.feishu.appSecret = process.env.FEISHU_APP_SECRET;
c.channels.feishu.encryptKey = c.channels.feishu.encryptKey || "";
c.channels.feishu.verificationToken = c.channels.feishu.verificationToken || "";

fs.writeFileSync(p, JSON.stringify(c, null, 2) + "\n");
console.log("feishu config updated");
EOF2
'
```

---

## 4. 配置 LLM（示例：Kimi）

你可以接入任意已支持 provider。这里给 Kimi 示例。

```bash
docker run --rm \
  -e MOONSHOT_API_KEY='<YOUR_KIMI_API_KEY>' \
  -v nanobot_home_local:/root/.nanobot \
  node:22-alpine sh -lc '
node << "EOF2"
const fs = require("fs");
const p = "/root/.nanobot/config.json";
const c = JSON.parse(fs.readFileSync(p, "utf8"));

c.agents.defaults.model = "kimi-k2-turbo-preview";
c.providers.moonshot = c.providers.moonshot || {};
c.providers.moonshot.apiKey = process.env.MOONSHOT_API_KEY;
c.providers.moonshot.apiBase = "https://api.moonshot.cn/v1";

fs.writeFileSync(p, JSON.stringify(c, null, 2) + "\n");
console.log("kimi config updated");
EOF2
'
```

安全提醒：
- 不要把 API Key 提交到 Git
- 一旦泄露，立即在平台后台重置

---

## 5. 启动服务（正式运行）

本地镜像：
```bash
docker rm -f nanobot-gateway-local >/dev/null 2>&1 || true

docker run -d \
  --name nanobot-gateway-local \
  --restart unless-stopped \
  -p 18790:18790 \
  -v nanobot_home_local:/root/.nanobot \
  nanobot-ts:local \
  gateway --host 0.0.0.0 --port 18790 --heartbeat-ms 15000
```

GHCR 镜像：
```bash
docker rm -f nanobot-gateway-local >/dev/null 2>&1 || true

docker run -d \
  --name nanobot-gateway-local \
  --restart unless-stopped \
  -p 18790:18790 \
  -v nanobot_home_local:/root/.nanobot \
  ghcr.io/<github_owner>/nanobot-ts:latest \
  gateway --host 0.0.0.0 --port 18790 --heartbeat-ms 15000
```

查看状态和日志：
```bash
docker ps --filter name=nanobot-gateway-local
docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' nanobot-gateway-local
docker logs -f nanobot-gateway-local
```

---

## 6. 如何验证“真的能用”

1. 飞书里给机器人发一条消息：`你好`
2. 查看日志是否出现：
- `module=channels.feishu action=inbound_processed`
- `module=channels.feishu action=send_message`
3. 如果有这两条，说明飞书链路打通

---

## 7. 常见问题（小白排错）

1. 机器人不回消息
- 检查飞书应用是否已发布到测试范围
- 检查是否订阅了 `im.message.receive_v1`
- 检查容器日志有没有 `missing_app_credentials`

2. 日志出现 `tenant_token_unavailable`
- `appId/appSecret` 填错或权限不足
- 飞书应用未完成发布/安装

3. LLM 不通
- 检查 `providers.*.apiKey` 是否生效
- 检查模型名是否正确
- 检查网络能否访问 provider API 地址

4. 重启后配置丢失
- 你没有挂载 `/root/.nanobot`
- 必须使用 volume 或 NAS 目录做持久化

---

## 8. Synology NAS（Docker 套件）特别说明

你可以把镜像导出成 `.tar` 再导入 DSM：

本地导出：
```bash
docker save -o nanobot-ts-local.tar nanobot-ts:local
```

DSM 导入路径：
1. Docker 套件 -> 映像
2. 新增 -> 从文件导入
3. 选择 `nanobot-ts-local.tar`
4. 用导入后的镜像创建容器
5. 挂载 NAS 目录到 `/root/.nanobot`

---

## 9. 给开发者的简化说明（后半部分）

常用验证：
```bash
npm run typecheck
npm test
npm run regression:linux
npm run regression:docker
npm run drift:check
```

治理与对齐文件：
- `Nanobot_TS_Migration_Plan.md`
- `AGENTS.md`
- `migration/baseline.json`
- `migration/file-map.yml`
- `migration/api-compat.spec.yml`

上游参考：
- `HKUDS/nanobot`
- <https://github.com/HKUDS/nanobot/blob/main/nanobot/README.md>
