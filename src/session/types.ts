/**
 * 会话消息结构；与上游 JSONL 中的消息行字段保持一致。
 */
export interface SessionMessage {
  role: string;
  content: string;
  timestamp: string;
  [key: string]: unknown;
}

/**
 * 会话元数据行结构；存储在 JSONL 第一行。
 */
export interface SessionMetadataLine {
  _type: 'metadata';
  key?: string;
  created_at: string;
  updated_at: string;
  metadata: Record<string, unknown>;
  last_consolidated?: number;
}

/**
 * 列表模式下的会话摘要。
 */
export interface SessionSummary {
  key: string;
  created_at: string | undefined;
  updated_at: string | undefined;
  path: string;
}
