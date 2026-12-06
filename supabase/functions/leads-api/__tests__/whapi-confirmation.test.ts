import { describe, expect, it } from 'vitest';
import {
  getInitialTextMessages,
  selectConfirmedWhapiTextEcho,
  shouldWaitForInitialConfirmation,
  type WhapiTextEcho,
} from '../domain/whapi-confirmation.ts';

const start = '2026-12-01T12:00:00.500Z';
const text = 'Olá! Sou sua consultora.';
const echo: WhapiTextEcho = {
  external_message_id: 'example-message-id',
  direction: 'outbound',
  message_type: 'text',
  text_content: text,
  delivery_status: 'delivered',
  source: 'api',
  created_by: null,
  message_at: '2026-12-01T12:00:01Z',
  metadata: { from_me: true },
};

describe('initial text flow late confirmation', () => {
  it('accepts a unique confirmed API echo in the original attempt window', () => {
    expect(selectConfirmedWhapiTextEcho([echo], text, start)).toEqual(echo);
  });

  it('does not infer acceptance when the echo is pending or failed', () => {
    for (const delivery_status of ['pending', 'failed']) {
      expect(selectConfirmedWhapiTextEcho([{ ...echo, delivery_status }], text, start)).toBeNull();
    }
  });

  it('requires an exact, outgoing, provider-compatible text echo with an ID', () => {
    for (const changed of [
      { text_content: 'different text' },
      { direction: 'inbound' },
      { source: 'mcp' },
      { created_by: 'operator' },
      { metadata: { from_me: false } },
      { metadata: { from_me: true, provider: 'zapi' } },
      { external_message_id: null },
      { message_type: 'image' },
    ]) {
      expect(selectConfirmedWhapiTextEcho([{ ...echo, ...changed }], text, start)).toBeNull();
    }
  });

  it('does not use an old or later unrelated echo', () => {
    for (const message_at of ['2026-12-01T11:59:59Z', '2026-12-01T12:02:01Z']) {
      expect(selectConfirmedWhapiTextEcho([{ ...echo, message_at }], text, start)).toBeNull();
    }
  });

  it('holds ambiguous and missing evidence instead of treating it as success', () => {
    expect(selectConfirmedWhapiTextEcho([], text, start)).toBeNull();
    expect(selectConfirmedWhapiTextEcho([echo, { ...echo, external_message_id: 'other' }], text, start)).toBeNull();
  });

  it('reuses only a valid rendered text snapshot', () => {
    expect(getInitialTextMessages(['first', 'second', 'third'])).toEqual(['first', 'second', 'third']);
    for (const invalid of [null, [], [''], ['a', 5], ['a', { text: 'b' }]]) {
      expect(getInitialTextMessages(invalid)).toBeNull();
    }
  });

  it('allows a bounded reconciliation period without creating another send', () => {
    const t = Date.parse(start);
    expect(shouldWaitForInitialConfirmation(start, t + 23_000)).toBe(true);
    expect(shouldWaitForInitialConfirmation(start, t + 599_999)).toBe(true);
    expect(shouldWaitForInitialConfirmation(start, t + 600_000)).toBe(false);
    expect(shouldWaitForInitialConfirmation('invalid', t)).toBe(false);
  });
});
