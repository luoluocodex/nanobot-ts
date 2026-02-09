# nanobot-ts

TypeScript migration project for `HKUDS/nanobot`.

## Runtime
- Node.js 20.x
- Linux preferred, Docker supported

## Build And Test
```bash
npm ci
npm run typecheck
npm test
npm run build
```

## Regression Scripts
```bash
npm run regression:linux
npm run regression:docker
npm run drift:check
```

## Docker Runtime
Build image:
```bash
docker build -t nanobot-ts:latest -f Dockerfile .
```

Run gateway with restart policy:
```bash
docker run -d --name nanobot-ts \
  --restart unless-stopped \
  -p 18790:18790 \
  nanobot-ts:latest gateway --host 0.0.0.0 --port 18790
```

Compose runtime example:
```bash
docker compose -f docker/compose.runtime.yml up -d --build
```
