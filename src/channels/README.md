# src/channels

## 目录职责
`channels` 目录实现多通道接入，并统一通过 `bus` 与 `agent` 交互。

## 核心功能
- 定义通道基类与多通道实现（`telegram/discord/feishu/whatsapp/mochat/dingtalk/slack/qq/wecom/matrix/email`）。
- 通过 `registry.ts` 提供统一通道发现入口，支持 `discoverAll()/discoverChannelNames()` 枚举和 `registerChannelAdapter()` 显式注册插件通道。
- 通过 `ChannelManager` 统一处理入站、allowFrom 校验、sessionKey 构建、出站分发。
- allowFrom 安全语义：deny-by-default（空列表拒绝），`["*"]` 才表示全量放行。
- 提供 `startAll()/stopAll()` 运行态生命周期，统一管理长连接/轮询任务启停。
- Telegram：HTTP 发送 + long polling 入站 + 请求层 proxy + 出站本地文件/远程 URL 媒体发送 + 远程媒体 URL SSRF 校验 + 媒体下载 + 语音转写（可选 Groq）+ `groupPolicy` 群聊 mention/reply gating + forum topic thread 透传。
- Discord：REST 发送 + Gateway 入站 + 附件下载 + 音频转写（可选 Groq）+ `groupPolicy` 群聊 mention/open 策略。
- Feishu：OpenAPI 发送 + 官方 Node SDK `WSClient` 长连接入站，补齐 post 富文本提取、card table 分片 helper、markdown text/post/interactive 分流、媒体上传、`replyToMessage` 回复 API、reply context 注入与 `_tool_hint` interactive card。
- WhatsApp：bridge WebSocket 入站/出站双向链路。
- DingTalk：Stream SDK 入站 + OpenAPI 出站，支持群聊 `group:` 路由、语音识别文本回退，以及 `file/picture/richText` 附件下载与路径注入。
- Email：IMAP 轮询入站 + SMTP 出站。
- Matrix：补齐 typing 保活、群策略、线程 metadata、媒体下载/上传、E2EE 附件路径与 Markdown HTML 清洗语义；真实 SDK 通过注入客户端接线。
- Slack：已补齐 outbound thread/media 发送语义，并同步 `reactEmoji`/`doneEmoji` reaction 状态；Socket Mode 入站细节后续继续对齐。
- QQ：已补齐 group/c2c chat 路由、消息去重、`msg_seq`、纯文本/Markdown 发送语义，兼容 legacy client；真实 SDK 连接后续继续对齐。
- WeCom：已补齐 WebSocket 事件注册、welcome 回包、媒体保存与 reply-stream 发送语义；真实 SDK 通过 injected client contract 接线。
- Mochat：当前为运行时包装器，已接入配置与调度入口，后续补齐协议细节。
- 对 Telegram/Discord 入站媒体执行统一内容归一化（附件与转写标记）。
- 媒体目录改为实例级 runtime 路径（随 config 路径变化），支持多实例隔离。
- 统一收敛为“收消息 -> agent -> 回消息”闭环。

## 关键类与函数
- `ChannelManager`
- `BaseChannelAdapter`
- `discoverAll()` / `discoverChannelNames()` / `registerChannelAdapter()` / `createChannelAdapter()`
- `TelegramChannel` / `DiscordChannel` / `FeishuChannel` / `WhatsAppChannel` / `MochatChannel`
- `DingTalkChannel` / `SlackChannel` / `QQChannel` / `EmailChannel`
- `WecomChannel`
- `MatrixChannel`
- `getChannelConfig()`

## Keywords
telegram, discord, feishu, whatsapp, mochat, dingtalk, slack, qq, wecom, matrix, email, channel registry, plugin discovery, long polling, websocket, imap, smtp, media pipeline, transcription, group policy, reply context, tool hint card, markdown outbound, voice recognition, allowFrom, channel manager, inbound outbound
