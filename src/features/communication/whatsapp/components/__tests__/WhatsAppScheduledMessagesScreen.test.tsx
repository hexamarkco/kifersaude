import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  type AsyncMock<Result> = ((...args: unknown[]) => Promise<Result>) & {
    mockResolvedValue: (value: Result) => AsyncMock<Result>;
    mockReturnValueOnce: (value: Promise<Result>) => AsyncMock<Result>;
  };
  function createAsyncMock<Result>() {
    return vi.fn() as unknown as AsyncMock<Result>;
  }

  return {
    listScheduledMessages: createAsyncMock<unknown[]>(),
    listScheduledSequences: createAsyncMock<unknown[]>(),
    countScheduledMessages: createAsyncMock<number>(),
    countScheduledSequences: createAsyncMock<number>(),
    lookupSavedContactsByPhones: createAsyncMock<unknown[]>(),
    cancelScheduledMessage: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    deleteScheduledMessage: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    cancelScheduledSequence: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    retryScheduledSequence: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  };
});

vi.mock('../../data', () => ({
  commWhatsAppService: mocks,
  formatCommWhatsAppPhoneLabel: (value: string) => value,
}));

import WhatsAppScheduledMessagesScreen from '../WhatsAppScheduledMessagesScreen';

function getViewControl(role: 'tab' | 'radio', label: string) {
  const control = Array.from(document.querySelectorAll<HTMLButtonElement>(`[role="${role}"]`))
    .find((button) => button.textContent?.includes(label));
  assert.ok(control);
  return control;
}

const sequence = {
  id: 'sequence-old',
  channel_id: 'channel-1',
  chat_id: 'chat-1',
  phone_digits: '5521999999999',
  phone_number: '+55 21 99999-9999',
  display_name: 'Contato antigo',
  lead_id: null,
  contract_id: null,
  reminder_id: null,
  label: 'Sequência antiga',
  status: 'scheduled' as const,
  scheduled_at: '2026-09-28T12:00:00.000Z',
  current_step_index: 0,
  cancel_on_inbound_message: true,
  last_error: null,
  paused_at: null,
  cancelled_at: null,
  completed_at: null,
  created_at: '2026-09-27T12:00:00.000Z',
  updated_at: '2026-09-27T12:00:00.000Z',
  steps: [],
};

function configureSuccessfulCounts() {
  mocks.countScheduledMessages.mockResolvedValue(0);
  mocks.countScheduledSequences.mockResolvedValue(0);
  mocks.lookupSavedContactsByPhones.mockResolvedValue([]);
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });

  return { promise, resolve, reject };
}

test('mostra uma lista por aba e busca além da primeira página', async () => {
  configureSuccessfulCounts();
  mocks.listScheduledSequences.mockResolvedValue(Array.from({ length: 12 }, (_, index) => ({
    ...sequence, id: `sequence-${index}`, label: `Sequência ${index}`,
  })));
  mocks.listScheduledMessages.mockResolvedValue(Array.from({ length: 12 }, (_, index) => ({
    ...sequence, id: `message-${index}`, label: `Normal ${index}`,
    message_type: 'text', text_content: `Texto ${index}`, recurrence: 'none',
  })));

  const view = render(<MemoryRouter><WhatsAppScheduledMessagesScreen /></MemoryRouter>);
  await act(async () => { await Promise.resolve(); });

  assert.ok(view.container.querySelector('h1'));
  assert.equal(view.container.querySelector('[role="dialog"]'), null);
  assert.equal(view.container.querySelectorAll('table').length, 1);
  assert.ok(view.container.querySelector('table[aria-label="Mensagens"] .kds-badge'));
  assert.equal(view.container.querySelectorAll('tbody tr').length, 10);
  act(() => getViewControl('tab', 'Sequências').click());
  assert.equal(view.container.querySelector('table[aria-label="Mensagens"]'), null);
  assert.ok(view.container.querySelector('table[aria-label="Sequências"] .kds-badge'));
  const next = view.container.querySelector<HTMLButtonElement>('button[aria-label="Próxima página de Sequências"]');
  assert.ok(next);
  act(() => next.click());
  assert.equal(view.container.querySelectorAll('tbody tr').length, 2);

  act(() => getViewControl('tab', 'Mensagens').click());
  assert.equal(view.container.querySelectorAll('tbody tr').length, 10);
  const search = document.querySelector<HTMLInputElement>('#scheduled-messages-search');
  assert.ok(search);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'Normal 11');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.match(view.container.querySelector('tbody')?.textContent ?? '', /Normal 11/);
  assert.equal(view.container.querySelectorAll('tbody tr').length, 1);
  const clear = Array.from(view.container.querySelectorAll('button')).find((button) => button.textContent === 'Limpar filtros');
  assert.ok(clear);
  act(() => clear.click());
  assert.equal(view.container.querySelectorAll('tbody tr').length, 10);
  view.unmount();
});

test('permite abrir o histórico quando não há próximos agendamentos e sair de outra aba vazia', async () => {
  configureSuccessfulCounts();
  mocks.listScheduledMessages.mockResolvedValue([]);
  mocks.listScheduledSequences
    .mockReturnValueOnce(Promise.resolve([]))
    .mockReturnValueOnce(Promise.resolve([{ ...sequence, status: 'cancelled', label: 'Sequência do histórico' }]))
    .mockReturnValueOnce(Promise.resolve([]));

  const view = render(<MemoryRouter><WhatsAppScheduledMessagesScreen /></MemoryRouter>);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.match(document.body.textContent ?? '', /Nenhuma (mensagem|sequência) nesta situação/);
  assert.ok(document.querySelector('.kds-empty'), 'estado vazio deve usar o componente do design system');
  const selectTab = async (label: string) => {
    const tab = getViewControl('radio', label);
    await act(async () => {
      tab.click();
    });
  };
  act(() => getViewControl('tab', 'Sequências').click());
  await selectTab('Histórico');
  assert.match(document.body.textContent ?? '', /Sequência do histórico/);
  await selectTab('Atenção');
  assert.match(document.body.textContent ?? '', /Nenhuma (mensagem|sequência) nesta situação/);
  assert.equal(document.querySelectorAll('[role="radio"]').length, 4);
  view.unmount();
});

test('descarta sequências antigas quando uma nova carga parcial falha', async () => {
  configureSuccessfulCounts();
  const initialMessages = createDeferred<unknown[]>();
  const initialSequences = createDeferred<unknown[]>();
  const nextMessages = createDeferred<unknown[]>();
  const nextSequences = createDeferred<unknown[]>();
  mocks.listScheduledMessages
    .mockReturnValueOnce(initialMessages.promise)
    .mockReturnValueOnce(nextMessages.promise);
  mocks.listScheduledSequences
    .mockReturnValueOnce(initialSequences.promise)
    .mockReturnValueOnce(nextSequences.promise);

  let updateChatId: (chatId: string) => void = () => undefined;
  function TestHarness() {
    const [chatId, setChatId] = useState('chat-1');
    updateChatId = setChatId;

    return (
      <MemoryRouter><WhatsAppScheduledMessagesScreen chatId={chatId} /></MemoryRouter>
    );
  }

  const view = render(<TestHarness />);

  await act(async () => {
    initialMessages.resolve([]);
    initialSequences.resolve([sequence]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  act(() => getViewControl('tab', 'Sequências').click());
  assert.match(document.body.textContent ?? '', /Sequência antiga/);

  await act(async () => {
    updateChatId('chat-2');
    nextMessages.resolve([]);
    nextSequences.reject(new Error('falha temporária'));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  assert.doesNotMatch(document.body.textContent ?? '', /Sequência antiga/);
  assert.match(document.body.textContent ?? '', /Não foi possível carregar as sequências/);
  assert.doesNotMatch(document.body.textContent ?? '', /Nenhuma sequência nesta situação/);
  act(() => getViewControl('tab', 'Mensagens').click());
  assert.match(document.body.textContent ?? '', /Nenhuma mensagem nesta situação/);
  view.unmount();
});

test('não apresenta falha de carregamento como se não houvesse agendamentos', async () => {
  configureSuccessfulCounts();
  mocks.listScheduledMessages.mockReturnValueOnce(Promise.reject(new Error('falha temporária')));
  mocks.listScheduledSequences.mockReturnValueOnce(Promise.reject(new Error('falha temporária')));

  const view = render(
    <MemoryRouter><WhatsAppScheduledMessagesScreen chatId="chat-1" /></MemoryRouter>,
  );

  assert.match(document.querySelector('[role="status"]')?.textContent ?? '', /Carregando agendamentos/);

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  assert.match(document.body.textContent ?? '', /Não foi possível carregar as mensagens/);
  assert.doesNotMatch(document.body.textContent ?? '', /Nenhuma mensagem nesta situação/);
  view.unmount();
});

test('informa quando as contagens das abas falham mesmo sem agendamentos listados', async () => {
  mocks.listScheduledMessages.mockReturnValueOnce(Promise.resolve([]));
  mocks.listScheduledSequences.mockReturnValueOnce(Promise.resolve([]));
  mocks.lookupSavedContactsByPhones.mockResolvedValue([]);
  mocks.countScheduledMessages
    .mockReturnValueOnce(Promise.reject(new Error('contagem indisponível')))
    .mockReturnValueOnce(Promise.reject(new Error('contagem indisponível')))
    .mockReturnValueOnce(Promise.reject(new Error('contagem indisponível')));
  mocks.countScheduledSequences
    .mockReturnValueOnce(Promise.reject(new Error('contagem indisponível')))
    .mockReturnValueOnce(Promise.reject(new Error('contagem indisponível')))
    .mockReturnValueOnce(Promise.reject(new Error('contagem indisponível')));

  const view = render(
    <MemoryRouter><WhatsAppScheduledMessagesScreen /></MemoryRouter>,
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  assert.match(document.body.textContent ?? '', /Os totais por situação estão indisponíveis/);
  assert.match(document.body.textContent ?? '', /Nenhuma (mensagem|sequência) nesta situação/);
  view.unmount();
});
