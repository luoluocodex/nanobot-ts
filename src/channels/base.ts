import { logInfo, logWarn } from '../utils/logger.js';
import type { InboundMessage, OutboundMessage } from '../bus/index.js';
import { getMediaDir } from '../config/paths.js';
import type { ChannelConfig, ChannelInboundPayload, ChannelRuntimeContext } from './types.js';

/**
 * 通道适配器基础类：封装 allowFrom、标准化入站和记录出站。
 *
 * 设计目标：
 * 1. 把所有通道共有逻辑（权限、消息标准化、运行态）沉淀到基类。
 * 2. 让具体通道实现只关注协议差异（HTTP、WebSocket、SDK 事件）。
 * 3. 保持与上游语义对齐：入站必须先归一化再进入 bus。
 */
export class BaseChannelAdapter<TConfig extends ChannelConfig = ChannelConfig> {
  readonly name: string;
  protected readonly config: TConfig;
  private readonly sentMessages: OutboundMessage[] = [];
  private warnedEmptyAllowFrom = false;
  protected runtimeContext: ChannelRuntimeContext | null = null;
  private running = false;

  /**
   * 创建通道适配器。
   *
   * @param name 通道名称（telegram/discord/feishu/...）
   * @param config 通道配置（含启用开关、allowFrom 等）
   */
  constructor(name: string, config: TConfig) {
    this.name = name;
    this.config = config;
  }

  /**
   * 返回通道默认配置。
   *
   * 说明：
   * 1. 上游最新基线把默认配置责任下沉到通道类。
   * 2. TS 侧仍以 schema 为主，但这里保留同名静态入口，供注册表和 onboard 统一调用。
   */
  static defaultConfig(): Record<string, unknown> {
    return {
      enabled: false,
      allowFrom: [],
    };
  }

  /**
   * 通道是否启用。
   * 该值来自配置文件，是调度层决定是否启动通道的基础条件。
   */
  isEnabled(): boolean {
    return this.config.enabled;
  }

  /**
   * 启动通道运行态。
   *
   * 说明：
   * 1. 只负责切换状态与注入运行上下文，不做具体网络连接。
   * 2. 具体通道可在子类中覆写并在前后调用 super.start()。
   */
  async start(runtimeContext?: ChannelRuntimeContext): Promise<void> {
    if (runtimeContext) {
      this.runtimeContext = runtimeContext;
    }
    this.running = true;
    logInfo({
      module: `channels.${this.name}`,
      action: 'runtime_started',
    });
  }

  /**
   * 停止通道运行态。
   *
   * 说明：关闭后会清理 runtimeContext，防止误发布入站消息。
   */
  async stop(): Promise<void> {
    this.running = false;
    this.runtimeContext = null;
    logInfo({
      module: `channels.${this.name}`,
      action: 'runtime_stopped',
    });
  }

  /**
   * 通道是否处于运行态。
   * 用于管理器健康检查、调试和测试断言。
   */
  isRunning(): boolean {
    return this.running;
  }

  /**
   * 是否允许给定 senderId 入站。
   *
   * 规则：
   * 1. allowFrom 为空：默认拒绝（deny-by-default）。
   * 2. allowFrom 包含 `*`：放行全部 sender。
   * 3. 其余场景仅允许精确命中，避免复合 ID 绕过 allowlist。
   */
  isAllowedSender(senderId: string): boolean {
    if (this.config.allowFrom.length === 0) {
      if (!this.warnedEmptyAllowFrom) {
        this.warnedEmptyAllowFrom = true;
        logWarn({
          module: `channels.${this.name}`,
          action: 'allow_from_empty_deny_all',
        });
      }
      return false;
    }
    if (this.config.allowFrom.includes('*')) {
      return true;
    }
    if (this.config.allowFrom.includes(senderId)) {
      return true;
    }
    return false;
  }

  /**
   * 标准化入站消息。
   *
   * 说明：
   * 1. 把通道私有 payload 转换为统一 InboundMessage。
   * 2. 统一补齐 timestamp，便于后续会话持久化与诊断追踪。
   */
  toInbound(payload: ChannelInboundPayload): InboundMessage {
    const inbound: InboundMessage = {
      channel: this.name,
      senderId: payload.senderId,
      chatId: payload.chatId,
      content: payload.content,
      timestamp: new Date().toISOString(),
      metadata: payload.metadata ?? {},
    };
    if (payload.media && payload.media.length > 0) {
      inbound.media = payload.media;
    }
    return inbound;
  }

  /**
   * 发送出站消息（默认实现）。
   *
   * 默认策略：
   * 1. 仅记录到内存并打日志，不主动连接外部平台。
   * 2. 真实通道（如 Telegram/Discord/Feishu）应在子类覆写此方法。
   */
  async send(message: OutboundMessage): Promise<void> {
    this.recordSentMessage(message);
    logInfo({
      module: `channels.${this.name}`,
      action: 'send_message',
      chatId: message.chatId,
      detail: `content_length=${message.content.length}`,
    });
  }

  /**
   * 获取已发送消息（用于测试与诊断）。
   * 返回副本，避免调用方直接修改内部状态。
   */
  getSentMessages(): OutboundMessage[] {
    return [...this.sentMessages];
  }

  /**
   * 获取通道 allowFrom 大小。
   * 主要用于测试与配置诊断。
   */
  getAllowFromCount(): number {
    return this.config.allowFrom.length;
  }

  /**
   * 记录出站消息（用于测试、诊断与 fallback 行为）。
   * 子类可复用该方法，保留观测能力。
   */
  protected recordSentMessage(message: OutboundMessage): void {
    this.sentMessages.push(message);
  }

  /**
   * 发布入站 payload 到统一总线。
   *
   * 安全边界：
   * 1. 未注入 runtimeContext 时直接丢弃并告警。
   * 2. 所有入站都必须经过 toInbound 归一化，防止协议碎片泄漏到上层。
   */
  protected async publishInbound(payload: ChannelInboundPayload): Promise<void> {
    if (!this.runtimeContext) {
      logWarn({
        module: `channels.${this.name}`,
        action: 'inbound_drop_no_runtime_context',
      });
      return;
    }
    await this.runtimeContext.publishInbound(this.toInbound(payload));
  }

  /**
   * 获取媒体目录根路径。
   * 由运行上下文注入；若缺失则回退到默认路径。
   */
  protected getMediaRootDir(): string {
    return this.runtimeContext?.mediaRootDir ?? getMediaDir();
  }

  /**
   * 获取语音转写 API Key（若存在）。
   * 通道在处理语音消息时可按需读取，避免直接耦合全局配置对象。
   */
  protected getGroqApiKey(): string {
    return this.runtimeContext?.groqApiKey ?? '';
  }
}
