const toTrimmedString = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

export const normalizePhoneDigits = (value: unknown): string =>
  toTrimmedString(value).replace(/\D/g, '');

export const normalizeCommWhatsAppPhone = (value: unknown): string => {
  const digits = normalizePhoneDigits(value);

  if (!digits) return '';
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) return digits;
  if (!digits.startsWith('55') && (digits.length === 10 || digits.length === 11)) return `55${digits}`;
  return digits;
};

export const getCommWhatsAppPhoneLookupKeys = (value: unknown): string[] => {
  const digits = normalizePhoneDigits(value);
  if (!digits) return [];

  const keys = new Set<string>();
  const appendKey = (candidate: string) => {
    const normalized = normalizePhoneDigits(candidate);
    if (normalized) keys.add(normalized);
  };
  const appendBrazilMobileVariants = (candidate: string) => {
    if (candidate.length === 10) {
      const mobilePrefix = candidate[2] ?? '';
      if (/[6-9]/.test(mobilePrefix)) appendKey(`${candidate.slice(0, 2)}9${candidate.slice(2)}`);
      return;
    }
    if (candidate.length === 11) {
      const ninthDigit = candidate[2] ?? '';
      const mobilePrefix = candidate[3] ?? '';
      if (ninthDigit === '9' && /[6-9]/.test(mobilePrefix)) appendKey(`${candidate.slice(0, 2)}${candidate.slice(3)}`);
    }
  };

  appendKey(digits);
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    const nationalDigits = digits.slice(2);
    appendKey(nationalDigits);
    appendBrazilMobileVariants(nationalDigits);
  } else if (!digits.startsWith('55') && (digits.length === 10 || digits.length === 11)) {
    appendKey(`55${digits}`);
    appendBrazilMobileVariants(digits);
  }

  for (const variant of Array.from(keys)) {
    if (!variant.startsWith('55') && (variant.length === 10 || variant.length === 11)) appendKey(`55${variant}`);
  }
  return Array.from(keys);
};

export const normalizeWhapiChatId = (value: unknown): string => {
  const raw = toTrimmedString(value);
  if (!raw) return '';

  if (/@c\.us$/i.test(raw) || /@s\.whatsapp\.net$/i.test(raw)) {
    const normalizedDomain = raw
      .replace(/@c\.us$/i, '@s.whatsapp.net')
      .replace(/(@s\.whatsapp\.net)+$/i, '@s.whatsapp.net');
    const phone = normalizeCommWhatsAppPhone(normalizedDomain.replace(/@s\.whatsapp\.net$/i, ''));
    return phone ? `${phone}@s.whatsapp.net` : normalizedDomain;
  }
  if (/@lid$/i.test(raw)) {
    const identifier = raw.replace(/@lid$/i, '').trim();
    return identifier ? `${identifier}@lid` : '';
  }
  if (raw.includes('@')) return raw;
  const phone = normalizeCommWhatsAppPhone(raw);
  return phone ? `${phone}@s.whatsapp.net` : raw;
};

/**
 * Group participant ids are provider identifiers, not direct-chat phone
 * identities. Whapi may return them as plain international digits, so do not
 * apply normalizeCommWhatsAppPhone here.
 */
export const normalizeWhapiParticipantId = (value: unknown): string => {
  const raw = toTrimmedString(value);
  if (!raw) return '';

  if (/@c\.us$/i.test(raw) || /@s\.whatsapp\.net$/i.test(raw)) {
    const identifier = normalizePhoneDigits(raw.replace(/@(?:c\.us|s\.whatsapp\.net)$/i, ''));
    return identifier ? `${identifier}@s.whatsapp.net` : '';
  }
  if (/@lid$/i.test(raw)) {
    const identifier = raw.replace(/@lid$/i, '').trim();
    return identifier ? `${identifier}@lid` : '';
  }
  if (raw.includes('@')) return raw;

  const digits = normalizePhoneDigits(raw);
  return digits || raw;
};

export const extractWhapiParticipantDigits = (value: unknown): string =>
  normalizePhoneDigits(normalizeWhapiParticipantId(value).split('@')[0]);

export const buildWhapiDirectChatId = (value: unknown): string => {
  const phone = normalizeCommWhatsAppPhone(value);
  return phone ? `${phone}@s.whatsapp.net` : '';
};

export const isWhapiPhoneDirectChatId = (value: unknown): boolean =>
  /@s\.whatsapp\.net$/i.test(normalizeWhapiChatId(value));

export const isWhapiLidChatId = (value: unknown): boolean =>
  /@lid$/i.test(normalizeWhapiChatId(value));

/** A WhatsApp group id is never a phone identity. Keep this separate from
 * direct chats so contact/lead resolution cannot accidentally run for a
 * group. */
export const isWhapiGroupChatId = (value: unknown): boolean =>
  /@g\.us$/i.test(normalizeWhapiChatId(value));

export const isDirectWhapiChatId = (value: unknown): boolean =>
  isWhapiPhoneDirectChatId(value) || isWhapiLidChatId(value);

export const isInboxWhapiChatId = (value: unknown): boolean =>
  isDirectWhapiChatId(value) || isWhapiGroupChatId(value);

export const extractPhoneFromChatId = (value: unknown): string => {
  const chatId = normalizeWhapiChatId(value);
  return isWhapiPhoneDirectChatId(chatId)
    ? chatId.replace(/@s\.whatsapp\.net$/i, '').replace(/\D/g, '')
    : '';
};

export const normalizeWhapiPhoneChatId = (value: unknown): string => {
  const raw = toTrimmedString(value);
  if (!raw || /@lid$/i.test(raw)) return '';
  const chatId = normalizeWhapiChatId(raw);
  if (!isWhapiPhoneDirectChatId(chatId)) return '';
  const phone = extractPhoneFromChatId(chatId);
  return phone.length >= 7 && phone.length <= 15 ? `${phone}@s.whatsapp.net` : '';
};

/** A provider sender is only a lookup hint, never proof for merging chats. */
export const getWhapiInboundPhoneHint = (messages: readonly {
  direction: string;
  sender_phone?: unknown;
  metadata?: unknown;
}[], ownPhoneNumber?: unknown): string => {
  const ownKeys = new Set(getCommWhatsAppPhoneLookupKeys(ownPhoneNumber));
  let candidate = '';
  let candidateKeys: Set<string> | null = null;
  for (const message of messages) {
    if (message.direction !== 'inbound') continue;
    const metadata = message.metadata && typeof message.metadata === 'object'
      ? message.metadata as Record<string, unknown> : {};
    for (const value of [message.sender_phone, metadata.from]) {
      const phoneChatId = normalizeWhapiPhoneChatId(value);
      if (!phoneChatId) continue;
      const keys = getCommWhatsAppPhoneLookupKeys(extractPhoneFromChatId(phoneChatId));
      if (keys.some((key) => ownKeys.has(key))) continue;
      if (candidateKeys && !keys.some((key) => candidateKeys?.has(key))) return '';
      candidate ||= phoneChatId;
      candidateKeys ??= new Set(keys);
    }
  }
  return candidate;
};

export const formatPhoneFromDigits = (digits: string): string => {
  if (digits.length === 13 && digits.startsWith('55')) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  if (digits.length === 12 && digits.startsWith('55')) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  return digits || 'Numero desconhecido';
};

export const formatPhoneLabel = (value: unknown): string =>
  formatPhoneFromDigits(normalizeCommWhatsAppPhone(value));

export type HistoricalTextMessage = {
  id: string;
  chat_id: string;
  direction: string;
  message_at: string;
  text_content: string | null;
};

/** Exact, multi-message overlap is a lookup hint, never merge proof. */
export function getWhapiHistoricalMatchCandidate(
  sourceChatId: string,
  source: readonly HistoricalTextMessage[],
  observed: readonly HistoricalTextMessage[],
): string {
  const key = (m: HistoricalTextMessage) => JSON.stringify([m.direction, m.message_at, m.text_content]);
  const eligible = (m: HistoricalTextMessage) =>
    (m.direction === 'inbound' || m.direction === 'outbound')
    && Boolean(m.message_at && m.text_content && m.text_content.trim().length >= 15);
  const sourceByKey = new Map(source.filter(m => m.chat_id === sourceChatId && eligible(m)).map(m => [key(m), m]));
  const matches = new Map<string, Map<string, HistoricalTextMessage>>();
  for (const row of observed) {
    if (!row.chat_id || row.chat_id === sourceChatId || !eligible(row)) continue;
    const original = sourceByKey.get(key(row));
    if (!original) continue;
    const hits = matches.get(row.chat_id) ?? new Map<string, HistoricalTextMessage>();
    hits.set(key(original), original);
    matches.set(row.chat_id, hits);
  }
  // Never choose the strongest candidate in an ambiguous history.
  if (matches.size !== 1) return '';
  const [chatId, hits] = [...matches.entries()][0];
  const rows = [...hits.values()];
  if (rows.filter(m => m.direction === 'inbound').length < 3
    || rows.filter(m => m.direction === 'outbound').length < 1
    || new Set(rows.map(m => m.message_at)).size < 4) return '';
  return chatId;
}
