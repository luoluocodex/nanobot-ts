# nanobot-ts

`nanobot-ts` 是 `HKUDS/nanobot` 的 TypeScript 迁移工程。
项目目标是：在 Node.js/TypeScript 运行时下，保持与上游 Python 版本的模块映射和运行语义一致，并提供可直接部署的 Linux/Docker 运行路径。

## 项目是什么
- 上游对齐目标：`HKUDS/nanobot`（见 `migration/baseline.json`）
- 核心能力：Agent loop、tools、session/cron、gateway、多通道（含飞书）
- Provider 路线：原生优先 + OpenAI-compatible 兜底
- 默认运行环境：Node.js 22 + Linux + Docker

## 如何使用（本地开发）

### 1. 环境准备
- Node.js 22.x
- npm 10+

### 2. 安装与初始化
```bash
npm ci
npm run build
npm run onboard
```

### 3. 基础命令
```bash
# 查看配置与工作区状态
npm run start -- status

# 单轮对话
npm run start -- agent -m "Hello"

# 交互对话
npm run start -- agent

# 启动网关（会拉起通道运行时）
npm run start -- gateway --host 0.0.0.0 --port 18790 --heartbeat-ms 15000
```

说明：
- `channels status/simulate` 主要用于状态检查和模拟，不是生产运行入口。
- 生产运行入口是 `gateway` 命令。

## Docker 使用

### 1. 本地构建镜像
```bash
docker build -t nanobot-ts:latest -f Dockerfile .
```

### 2. 初始化配置（一次性）
```bash
docker run --rm \
  -v nanobot_home:/root/.nanobot \
  nanobot-ts:latest \
  onboard
```

### 3. 启动服务
```bash
docker run -d \
  --name nanobot-gateway \
  --restart unless-stopped \
  -p 18790:18790 \
  -v nanobot_home:/root/.nanobot \
  nanobot-ts:latest \
  gateway --host 0.0.0.0 --port 18790 --heartbeat-ms 15000
```

### 4. 健康检查与日志
```bash
docker logs -f nanobot-gateway
docker inspect --format '{{json .State.Health}}' nanobot-gateway
```

## Synology NAS（Docker 套件）部署
你当前使用的是 DSM 的 Docker 套件（支持导入镜像）。推荐两种方式：

### 方式 A：直接拉取已发布镜像（推荐）
本项目支持发布到 GHCR（GitHub Container Registry），在 NAS 上可直接 pull：
```bash
docker pull ghcr.io/<github_owner>/nanobot-ts:latest
```
然后按上面的 `docker run` 参数创建容器。

### 方式 B：导入离线镜像（免安装依赖）
适用于内网或离线场景。

1. 在构建机导出镜像：
```bash
docker save -o nanobot-ts-latest.tar nanobot-ts:latest
```
2. 在 Synology Docker 套件中进入「映像」->「新增」->「从文件导入」，选择 `nanobot-ts-latest.tar`。
3. 导入后创建容器，挂载 `/root/.nanobot` 持久化目录，并开放 `18790` 端口。

说明：
- `<github_owner>` 为仓库拥有者（个人或组织）。
- 如果仓库公开且镜像包设为 public，Synology 可直接拉取，无需额外安装依赖。
- 若镜像是 private，需要先在 NAS 执行 `docker login ghcr.io`。

## Kimi + 飞书 最小可用配置
编辑 `~/.nanobot/config.json`（容器内路径 `/root/.nanobot/config.json`）：

```json
{
  "agents": {
    "defaults": {
      "workspace": "/root/.nanobot/workspace",
      "model": "kimi-k2-turbo-preview",
      "maxTokens": 8192,
      "temperature": 0.7,
      "maxToolIterations": 20
    }
  },
  "providers": {
    "moonshot": {
      "apiKey": "YOUR_KIMI_API_KEY",
      "apiBase": "https://api.moonshot.cn/v1"
    }
  },
  "channels": {
    "feishu": {
      "enabled": true,
      "allowFrom": [],
      "appId": "YOUR_FEISHU_APP_ID",
      "appSecret": "YOUR_FEISHU_APP_SECRET",
      "encryptKey": "",
      "verificationToken": ""
    }
  },
  "gateway": {
    "host": "0.0.0.0",
    "port": 18790
  }
}
```

飞书侧需要：
1. 创建自建应用并启用机器人能力
2. 订阅事件 `im.message.receive_v1`
3. 开启长连接接收事件
4. 将机器人安装到企业并拉入测试会话

## 内测建议步骤
1. 配置检查：`nanobot status`
2. 启动网关：`nanobot gateway ...`
3. 飞书发送文本消息，确认机器人回包
4. 验证工具闭环（如让机器人创建文件）
5. 多账号并发测试、异常 key 测试、日志检索测试

## 测试与回归
```bash
npm run typecheck
npm test
npm run regression:linux
npm run regression:docker
npm run drift:check
```

## 镜像发布（维护者）
仓库内置发布工作流：`.github/workflows/docker-image.yml`

触发条件：
- push 到默认分支
- push tag（如 `v0.1.0`）
- 手动触发 `workflow_dispatch`

发布目标：
- `ghcr.io/<github_owner>/nanobot-ts`

常用 tag：
- `latest`（默认分支）
- `vX.Y.Z`（语义化版本 tag）
- `sha-xxxxxxx`（提交短 SHA）

## 迁移治理与对齐资料
- 迁移结果计划：`Nanobot_TS_Migration_Plan.md`
- 代理执行约束：`AGENTS.md`
- 上游基线：`migration/baseline.json`
- 文件映射：`migration/file-map.yml`
- 契约规范：`migration/api-compat.spec.yml`

## 上游参考
- 上游仓库：`HKUDS/nanobot`
- 上游 README：<https://github.com/HKUDS/nanobot/blob/main/nanobot/README.md>
