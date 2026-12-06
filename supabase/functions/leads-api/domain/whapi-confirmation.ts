// A timeout does not prove that a message was not sent. A unique, confirmed
// outbound API echo in the verified conversation can satisfy the intended
// text delivery; it is not proof of the underlying HTTP request's outcome.
export const INITIAL_CONFIRMATION_POLL_MS = 60_000;
export const INITIAL_CONFIRMATION_MAX_WAIT_MS = 10 * 60_000;
export const WHAPI_ECHO_WINDOW_MS = 2 * 60_000;

export type WhapiTextEcho = {
  external_message_id: string | null;
  direction: string | null;
  message_type: string | null;
  text_content: string | null;
  delivery_status: string | null;
  source: string | null;
  created_by: string | null;
  message_at: string;
  metadata: unknown;
};

export function selectConfirmedWhapiTextEcho(
  rows: WhapiTextEcho[],
  expectedText: string,
  startedAt: string,
): WhapiTextEcho | null {
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started) || !expectedText || rows.length !== 1) return null;
  const row = rows[0];
  const at = Date.parse(row.message_at);
  const metadata = row.metadata && typeof row.metadata === 'object'
    ? row.metadata as Record<string, unknown>
    : {};
  if (
    !Number.isFinite(at) ||
    at < Math.floor(started / 1000) * 1000 ||
    at > started + WHAPI_ECHO_WINDOW_MS ||
    row.direction !== 'outbound' ||
    row.message_type !== 'text' ||
    row.source !== 'api' ||
    row.created_by !== null ||
    metadata.from_me !== true ||
    (metadata.provider != null && metadata.provider !== 'whapi') ||
    row.text_content !== expectedText ||
    !row.external_message_id ||
    !['sent', 'delivered', 'read', 'played'].includes(row.delivery_status ?? '')
  ) return null;
  return row;
}

export function getInitialTextMessages(value: unknown): string[] | null {
  return Array.isArray(value) && value.length > 0 &&
    value.every((item) => typeof item === 'string' && item.trim().length > 0)
    ? value as string[]
    : null;
}

export function shouldWaitForInitialConfirmation(since: string, now: number): boolean {
  const start = Date.parse(since);
  return Number.isFinite(start) && now - start < INITIAL_CONFIRMATION_MAX_WAIT_MS;
}
