import { describe, expect, test } from 'vitest';

import { FeishuChannel } from '../../src/channels/feishu.js';
import type { FeishuChannelConfig } from '../../src/channels/types.js';

function makeConfig(overrides: Partial<FeishuChannelConfig> = {}): FeishuChannelConfig {
  return {
    enabled: true,
    allowFrom: ['*'],
    appId: 'app',
    appSecret: 'secret',
    encryptKey: '',
    verificationToken: '',
    reactEmoji: 'THUMBSUP',
    groupPolicy: 'mention',
    replyToMessage: false,
    ...overrides,
  };
}

describe('feishu markdown rendering compat', () => {
  test('detects text/post/interactive formats', () => {
    const channel = FeishuChannel as unknown as {
      _detectMsgFormat: (content: string) => 'text' | 'post' | 'interactive';
      _markdownToPost: (content: string) => string;
    };

    expect(channel._detectMsgFormat('hello')).toBe('text');
    expect(channel._detectMsgFormat('hello [docs](https://example.com)')).toBe('post');
    expect(channel._detectMsgFormat('# Heading\n\nbody')).toBe('interactive');
    expect(channel._markdownToPost('hello [docs](https://example.com)')).toContain('"zh_cn"');
    expect(channel._markdownToPost('hello [docs](https://example.com)')).toContain('"href":"https://example.com"');
  });

  test('splits headings and tables into Feishu card elements', () => {
    const channel = new FeishuChannel(makeConfig());
    const elements = channel._splitHeadings(
      '# Daily\n\n| Name | Value |\n| --- | --- |\n| **Alice** | __42__ |\n\n```ts\nconsole.log("ok");\n```',
    );

    expect(elements[0]).toEqual({
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: '**Daily**',
      },
    });
    expect(elements[1]).toEqual({
      tag: 'table',
      columns: [
        { tag: 'column', name: 'c0', display_name: 'Name', width: 'auto' },
        { tag: 'column', name: 'c1', display_name: 'Value', width: 'auto' },
      ],
      rows: [
        { c0: 'Alice', c1: '42' },
      ],
      page_size: 1,
    });
    expect(elements[2]).toEqual({
      tag: 'markdown',
      content: '```ts\nconsole.log("ok");\n```',
    });
  });
});
