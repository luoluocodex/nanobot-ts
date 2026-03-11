import { describe, expect, test } from 'vitest';

import { FeishuChannel } from '../../src/channels/feishu.js';

function markdown(content: string): Record<string, unknown> {
  return {
    tag: 'markdown',
    content,
  };
}

function table(value = 'v'): Record<string, unknown> {
  return {
    tag: 'table',
    columns: [{ tag: 'column', name: 'c0', display_name: 'A', width: 'auto' }],
    rows: [{ c0: value }],
    page_size: 2,
  };
}

describe('feishu table split compat', () => {
  test('empty list returns single empty group', () => {
    expect(FeishuChannel._splitElementsByTableLimit([])).toEqual([[]]);
  });

  test('no tables returns single group', () => {
    const elements = [markdown('hello'), markdown('world')];
    expect(FeishuChannel._splitElementsByTableLimit(elements)).toEqual([elements]);
  });

  test('single table stays in one group', () => {
    const elements = [markdown('intro'), table(), markdown('outro')];
    expect(FeishuChannel._splitElementsByTableLimit(elements)).toEqual([elements]);
  });

  test('two tables split into two groups', () => {
    const t1 = table('table-one');
    const t2 = {
      tag: 'table',
      columns: [{ tag: 'column', name: 'c0', display_name: 'B', width: 'auto' }],
      rows: [{ c0: 'table-two' }],
      page_size: 2,
    };
    const elements = [markdown('before'), t1, markdown('between'), t2, markdown('after')];
    const result = FeishuChannel._splitElementsByTableLimit(elements);

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual([markdown('before'), t1, markdown('between')]);
    expect(result[1]).toEqual([t2, markdown('after')]);
  });

  test('three tables split into three groups', () => {
    const tables = [table('t0'), table('t1'), table('t2')];
    const result = FeishuChannel._splitElementsByTableLimit(tables);
    expect(result).toHaveLength(3);
    expect(result[0]).toEqual([tables[0]]);
    expect(result[1]).toEqual([tables[1]]);
    expect(result[2]).toEqual([tables[2]]);
  });

  test('trailing markdown after second table stays in second group', () => {
    const t1 = table('t1');
    const t2 = table('t2');
    const tail = markdown('end');
    const result = FeishuChannel._splitElementsByTableLimit([t1, t2, tail]);

    expect(result).toEqual([[t1], [t2, tail]]);
  });
});
