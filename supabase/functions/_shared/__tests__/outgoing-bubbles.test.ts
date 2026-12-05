import { describe, expect, it } from 'vitest';
import { splitIntoBubbles, previewOutgoingBubbles } from '../outgoing-bubbles';

describe('outgoing WhatsApp bubbles', () => {
  it.each<[string, string[]]>([
    ['a', ['a']],
    ['a\n---\nb\n---\nc', ['a', 'b', 'c']],
    [' a \n \t--- \t\n b ', ['a', 'b']],
    ['a --- b', ['a --- b']],
    ['---\n---\na\n---\n---\n', ['a']],
    ['a\r\n---\r\nb', ['a', 'b']],
    ['a\n\nb\n---\nc', ['a\n\nb', 'c']],
    ['---\n---', []],
    ['   ', []],
  ])('splits %j', (input, expected) => {
    expect(splitIntoBubbles(input)).toEqual(expected);
  });

  it('validates every bubble without truncating it', () => {
    const max = 'x'.repeat(4096);
    expect(splitIntoBubbles(max + '\n---\n' + max)).toEqual([max, max]);
    expect(() => splitIntoBubbles('a\n---\n' + max + 'x')).toThrow(/balão 2.*4096/);
    expect(previewOutgoingBubbles(max + 'x')).toEqual([max + 'x']);
  });

  it('preserves the legacy campaign line mode unless an explicit separator is used', () => {
    expect(splitIntoBubbles('a\nb', true)).toEqual(['a', 'b']);
    expect(splitIntoBubbles('a\nb\n---\nc', true)).toEqual(['a\nb', 'c']);
  });
});
