/** Canonical outgoing text rules shared by the browser and Edge Functions. */
export const WHATSAPP_MESSAGE_BREAK_DELIMITER = '---';
export const MAX_WHATSAPP_BUBBLE_LENGTH = 4096;

export function normalizeOutgoingText(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

/** Explicit separators take precedence over the legacy campaign line mode. */
export function previewOutgoingBubbles(text: string, legacySplitByLineBreaks = false): string[] {
  const lines = normalizeOutgoingText(text).split('\n');
  const isSeparator = (line: string) => line.trim() === WHATSAPP_MESSAGE_BREAK_DELIMITER;
  if (legacySplitByLineBreaks && !lines.some(isSeparator)) {
    return lines.map((line) => line.trim()).filter(Boolean);
  }
  const parts: string[] = [];
  let current: string[] = [];
  const flush = () => {
    const part = current.join('\n').trim();
    if (part) parts.push(part);
    current = [];
  };
  for (const line of lines) {
    if (isSeparator(line)) flush();
    else current.push(line);
  }
  flush();
  return parts;
}

export function splitIntoBubbles(text: string, legacySplitByLineBreaks = false): string[] {
  const parts = previewOutgoingBubbles(text, legacySplitByLineBreaks);
  for (const [index, part] of parts.entries()) {
    if (part.length > MAX_WHATSAPP_BUBBLE_LENGTH) {
      throw new Error(`O balão ${index + 1} excede o limite de ${MAX_WHATSAPP_BUBBLE_LENGTH} caracteres (${part.length}). Divida o texto em mais balões.`);
    }
  }
  return parts;
}
