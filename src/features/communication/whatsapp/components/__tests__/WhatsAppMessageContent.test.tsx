import assert from 'node:assert/strict';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test, vi } from 'vitest';
import { render } from '../../../../../testing-library/react';
import type { CommWhatsAppMessage } from '../../domain/types';
import { WhatsAppMessageBody } from '../WhatsAppMessageContent';

const mediaState = vi.hoisted(() => ({
  mediaUrl: null as string | null,
  loading: false,
  error: null as string | null,
  retryable: true,
  retryCalls: 0,
  retry: () => { mediaState.retryCalls += 1; },
}));

vi.mock('../../hooks/useResolvedMediaUrl', () => ({
  useResolvedMediaUrl: () => mediaState,
}));

const renderMessage = (messageType: string, interactive: Record<string, unknown>, direction: CommWhatsAppMessage['direction'] = 'inbound', metadata: Record<string, unknown> = { interactive }) => {
  const message: CommWhatsAppMessage = {
    id: 'message-1', chat_id: 'chat-1', channel_id: 'channel-1', external_message_id: 'external-1',
    direction, message_type: messageType, delivery_status: 'received', text_content: '[Lista]',
    message_at: '2026-10-01T12:00:00Z', created_at: '2026-10-01T12:00:00Z', metadata,
  };
  return renderToStaticMarkup(<WhatsAppMessageBody
    message={message} onOpenImage={vi.fn()} onOpenQuotedMessage={vi.fn()} onTranscribe={vi.fn()}
    onSelectInteractiveReply={vi.fn()} onOpenSharedContactChat={vi.fn()} onSaveSharedContact={vi.fn()}
    sharedContactActionKey={null} transcribing={false} mediaSending={false} mediaSendingProgress={null}
  />);
};

const renderMediaMessage = (messageType: string) => {
  const message: CommWhatsAppMessage = {
    id: `${messageType}-1`, chat_id: 'chat-1', channel_id: 'channel-1', external_message_id: `${messageType}-external-1`,
    direction: 'inbound', message_type: messageType, delivery_status: 'received', text_content: null,
    media_id: `${messageType}-media-1`, media_file_name: `arquivo.${messageType === 'video' ? 'mp4' : messageType === 'document' ? 'docx' : 'mp3'}`,
    media_mime_type: messageType === 'video' ? 'video/mp4' : messageType === 'document' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'audio/mpeg', metadata: {},
    message_at: '2026-10-01T12:00:00Z', created_at: '2026-10-01T12:00:00Z',
  };

  return render(<WhatsAppMessageBody
    message={message} onOpenImage={vi.fn()} onOpenQuotedMessage={vi.fn()} onTranscribe={vi.fn()}
    onSelectInteractiveReply={vi.fn()} onOpenSharedContactChat={vi.fn()} onSaveSharedContact={vi.fn()}
    sharedContactActionKey={null} transcribing={false} mediaSending={false} mediaSendingProgress={null}
  />);
};

test('alinha o texto das mensagens à esquerda sem esticar os espaços', () => {
  const markup = renderMessage('text', {}, 'outbound', {});

  assert.ok(markup.includes('text-left'));
  assert.ok(!markup.includes('text-justify'));
});

test('permite tentar carregar novamente uma imagem indisponível', () => {
  mediaState.mediaUrl = null;
  mediaState.loading = false;
  mediaState.error = 'Arquivo indisponível no momento.';
  mediaState.retryable = true;
  mediaState.retryCalls = 0;
  const imageMessage: CommWhatsAppMessage = {
    id: 'image-1', chat_id: 'chat-1', channel_id: 'channel-1', external_message_id: 'external-1',
    direction: 'inbound', message_type: 'image', delivery_status: 'received', text_content: null,
    media_id: 'media-1', message_at: '2026-10-01T12:00:00Z', created_at: '2026-10-01T12:00:00Z', metadata: {},
  };
  const view = render(<WhatsAppMessageBody
    message={imageMessage} onOpenImage={vi.fn()} onOpenQuotedMessage={vi.fn()} onTranscribe={vi.fn()}
    onSelectInteractiveReply={vi.fn()} onOpenSharedContactChat={vi.fn()} onSaveSharedContact={vi.fn()}
    sharedContactActionKey={null} transcribing={false} mediaSending={false} mediaSendingProgress={null}
  />);

  try {
    const retryButton = view.container.querySelector('button');
    assert.equal(retryButton?.textContent?.trim(), 'Tentar novamente');
    assert.ok(retryButton?.classList.contains('kds-inbox-inline-action'));
    assert.equal(retryButton?.getAttribute('aria-label'), 'Tentar carregar o arquivo novamente');
    act(() => retryButton?.click());
    assert.equal(mediaState.retryCalls, 1);
  } finally {
    view.unmount();
    mediaState.error = null;
  }
});

test('oferece uma nova tentativa quando a mídia ainda não foi carregada', () => {
  mediaState.mediaUrl = null;
  mediaState.loading = false;
  mediaState.error = 'Não foi possível carregar agora.';
  mediaState.retryable = true;
  const view = renderMediaMessage('image');

  try {
    assert.ok(view.container.textContent?.includes('Não foi possível carregar agora.'));
    assert.ok(Array.from(view.container.querySelectorAll('button'))
      .some((button) => button.textContent?.trim() === 'Tentar novamente'));
  } finally {
    view.unmount();
    mediaState.error = null;
    mediaState.retryable = true;
  }
});

for (const messageType of ['audio', 'voice']) {
  test(`mostra o formato do player enquanto carrega ${messageType}`, () => {
    mediaState.mediaUrl = null;
    mediaState.loading = true;
    mediaState.error = null;
    const view = renderMediaMessage(messageType);

    try {
      const player = view.container.querySelector('.kds-inbox-audio');
      assert.ok(player);
      assert.equal(player.querySelector('[role="status"]')?.textContent, 'Carregando áudio…');
      assert.ok(player.textContent?.includes(messageType === 'voice' ? 'Mensagem de voz' : 'arquivo.mp3'));
      assert.ok(player.querySelector('.kds-inbox-audio-wave span'));
      assert.equal(player.querySelectorAll('button:disabled').length, 3);
      assert.equal(view.container.querySelector('.kds-inbox-media-skeleton'), null);
      assert.equal(view.container.querySelector('audio'), null);
    } finally {
      view.unmount();
      mediaState.loading = false;
    }
  });
}

for (const messageType of ['video', 'audio', 'document']) {
  test(`permite tentar carregar novamente um arquivo de ${messageType} indisponível`, () => {
    mediaState.mediaUrl = null;
    mediaState.loading = false;
    mediaState.error = 'Arquivo indisponível no momento.';
    mediaState.retryable = true;
    mediaState.retryCalls = 0;
    const view = renderMediaMessage(messageType);

    try {
      const retryButton = Array.from(view.container.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === 'Tentar novamente');
      assert.ok(retryButton);
      act(() => retryButton.click());
      assert.equal(mediaState.retryCalls, 1);
    } finally {
      view.unmount();
      mediaState.error = null;
      mediaState.retryable = true;
    }
  });
}

for (const type of ['list', 'interactive']) {
test(`renders ${type} with section titles, option names and descriptions`, () => {
  const markup = renderMessage(type, {
    kind: 'list', header: 'Atendimento', body: 'Escolha uma opção', footer: 'Kifer Saúde',
    sections: [{ title: 'Planos', rows: [{ id: 'pme', title: 'PME', description: 'Empresarial' }] }],
  });
  for (const text of ['Atendimento', 'Escolha uma opção', 'Kifer Saúde', 'Planos', 'PME', 'Empresarial']) {
    assert.ok(markup.includes(text));
  }
  assert.ok(!markup.includes('[Lista]'));
  assert.ok(!markup.includes('disabled=""'));
});
}

test('outbound list options are disabled', () => {
  const markup = renderMessage('list', { kind: 'list', sections: [{ rows: [{ id: 'pme', title: 'PME' }] }] }, 'outbound');
  assert.ok(markup.includes('disabled=""'));
});

test('renders selected list replies', () => {
  const markup = renderMessage('reply', { kind: 'reply', selectedReply: { id: 'pme', title: 'PME' } });
  assert.ok(markup.includes('Opção selecionada'));
  assert.ok(markup.includes('PME'));
});

for (const direction of ['inbound', 'outbound'] as const) {
  test(`renders ${direction} location with address and a map link`, () => {
    const markup = renderMessage('location', {}, direction, {
      location: { latitude: -22.9, longitude: -43.2, name: 'Clínica', address: 'Rua A, 12' },
    });
    for (const text of ['Localização compartilhada', 'Clínica', 'Rua A, 12', 'Abrir no mapa', 'query=-22.9%2C-43.2', 'noopener noreferrer']) {
      assert.ok(markup.includes(text));
    }
    assert.ok(!markup.includes('[Lista]'));
    assert.ok(markup.includes('<iframe'));
    assert.ok(markup.includes('www.openstreetmap.org/export/embed.html?'));
    assert.ok(markup.includes('marker=-22.9%2C-43.2'));
    assert.ok(markup.includes('title="Mapa: Clínica"'));
    assert.ok(markup.includes('loading="lazy"'));
  });
}

test('renders historical locations without coordinates without an invalid map link', () => {
  const markup = renderMessage('location', {}, 'inbound', {});
  assert.ok(markup.includes('Coordenadas indisponíveis'));
  assert.ok(!markup.includes('href='));
  assert.ok(!markup.includes('<iframe'));
});

test('labels live locations as the last received position', () => {
  const markup = renderMessage('live_location', {}, 'inbound', { location: { latitude: 0, longitude: 0 } });
  assert.ok(markup.includes('Localização em tempo real'));
  assert.ok(markup.includes('Última posição recebida'));
  assert.ok(markup.includes('marker=0%2C0'));
});

for (const location of [
  { latitude: 91, longitude: -43.2 },
  { latitude: -22.9, longitude: -181 },
  { latitude: '', longitude: -43.2 },
  { latitude: -22.9 },
]) {
test(`does not embed a map for invalid coordinates: ${JSON.stringify(location)}`, () => {
  const markup = renderMessage('location', {}, 'inbound', { location });
  assert.ok(markup.includes('Coordenadas indisponíveis'));
  assert.ok(!markup.includes('<iframe'));
  assert.ok(!markup.includes('href='));
});
}


test('exibe PDF como card compacto sem iframe, mantendo nome, tamanho e ações', () => {
  mediaState.mediaUrl = 'https://example.test/contrato.pdf';
  mediaState.loading = false;
  mediaState.error = null;
  const message: CommWhatsAppMessage = {
    id: 'pdf-1', chat_id: 'chat-1', channel_id: 'channel-1', external_message_id: 'pdf-external-1',
    direction: 'inbound', message_type: 'document', delivery_status: 'received', text_content: null,
    media_id: 'pdf-media-1', media_file_name: 'Contrato.pdf', media_mime_type: 'application/pdf', media_size_bytes: 2048,
    message_at: '2026-10-01T12:00:00Z', created_at: '2026-10-01T12:00:00Z', metadata: {},
  };
  const view = render(<WhatsAppMessageBody
    message={message} onOpenImage={vi.fn()} onOpenQuotedMessage={vi.fn()} onTranscribe={vi.fn()}
    onSelectInteractiveReply={vi.fn()} onOpenSharedContactChat={vi.fn()} onSaveSharedContact={vi.fn()}
    sharedContactActionKey={null} transcribing={false} mediaSending={false} mediaSendingProgress={null}
  />);
  try {
    assert.equal(view.container.querySelector('iframe'), null);
    assert.equal(view.container.querySelector('.whatsapp-inbox-document-preview'), null);
    assert.ok(view.container.textContent?.includes('Contrato.pdf'));
    assert.ok(view.container.textContent?.includes('2 KB'));
    assert.ok(view.container.textContent?.includes('PDF'));
    assert.equal(view.container.querySelectorAll('a[href="https://example.test/contrato.pdf"]').length, 2);
  } finally {
    view.unmount();
    mediaState.mediaUrl = null;
  }
});

test('exibe PDF sem preview com opção de tentar novamente quando arquivo falha', () => {
  mediaState.mediaUrl = null;
  mediaState.loading = false;
  mediaState.error = 'Arquivo indisponível no momento.';
  mediaState.retryable = true;
  mediaState.retryCalls = 0;
  const message: CommWhatsAppMessage = {
    id: 'pdf-2', chat_id: 'chat-1', channel_id: 'channel-1', external_message_id: 'pdf-external-2',
    direction: 'inbound', message_type: 'document', delivery_status: 'received', text_content: null,
    media_id: 'pdf-media-2', media_file_name: 'Proposta.pdf', media_mime_type: 'application/pdf', media_size_bytes: 1024,
    message_at: '2026-10-01T12:00:00Z', created_at: '2026-10-01T12:00:00Z', metadata: {},
  };
  const view = render(<WhatsAppMessageBody
    message={message} onOpenImage={vi.fn()} onOpenQuotedMessage={vi.fn()} onTranscribe={vi.fn()}
    onSelectInteractiveReply={vi.fn()} onOpenSharedContactChat={vi.fn()} onSaveSharedContact={vi.fn()}
    sharedContactActionKey={null} transcribing={false} mediaSending={false} mediaSendingProgress={null}
  />);
  try {
    assert.equal(view.container.querySelector('iframe'), null);
    assert.equal(view.container.querySelector('.whatsapp-inbox-document-preview'), null);
    assert.ok(view.container.textContent?.includes('Proposta.pdf'));
    assert.ok(view.container.textContent?.includes('Arquivo indisponível no momento.'));
    const retryButton = Array.from(view.container.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Tentar novamente');
    assert.ok(retryButton);
    act(() => retryButton.click());
    assert.equal(mediaState.retryCalls, 1);
  } finally {
    view.unmount();
    mediaState.error = null;
    mediaState.retryable = true;
  }
});
