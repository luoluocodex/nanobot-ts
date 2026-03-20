# nanobot-ts

`nanobot-ts` 是 `HKUDS/nanobot` 的 TypeScript 迁移工程，目标是把上游模块与文件命名尽量做到 1:1 对齐，并保持运行语义一致。

## 当前基线

- 上游仓库：`HKUDS/nanobot`
- 当前基线 commit：`214bf66a2939ff6315b78c63559514a2a56a2170`
- 治理文件：
  - `Nanobot_TS_Migration_Plan.md`
  - `migration/baseline.json`
  - `migration/file-map.yml`
  - `migration/api-compat.spec.yml`

## 迁移原则

- Node.js 22.x + TypeScript strict + Linux/Docker 优先。
- 1:1 映射优先，非 1:1 变更必须登记到 `migration/file-map.yml`。
- 配置、session、cron、gateway、provider resolve 和错误契约要保持兼容。
- 源码目录必须配套 `README.md`，并同步反映事实变化。

## 验证入口

```bash
npm run typecheck
npm test
npm run build
npm run regression:linux
npm run regression:docker
npm run drift:check
docker build -t nanobot-ts:local -f Dockerfile .
```

## 快速导航

- `src/`：核心源码
- `tests/compat/`：兼容性回归测试
- `migration/`：迁移基线、文件映射和兼容规范
