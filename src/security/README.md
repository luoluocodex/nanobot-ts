# src/security

## 目录职责
`security` 目录提供跨工具复用的网络安全校验能力，主要用于 SSRF 防护和私网 URL 检测。

## 核心功能
- 校验 `http/https` URL 的 hostname 与 DNS 解析结果，拒绝解析到内网/保留地址段的目标。
- 校验重定向后的最终 URL，避免 `web_fetch` 透过跳转访问内网资源。
- 扫描 shell 命令中的 URL，阻断指向内网或保留地址段的访问尝试。

## 关键函数
- `validateUrlTarget()`
- `validateResolvedUrl()`
- `containsInternalUrl()`

## Keywords
SSRF, network security, internal url detection, redirect validation, private address, web fetch, shell guard
