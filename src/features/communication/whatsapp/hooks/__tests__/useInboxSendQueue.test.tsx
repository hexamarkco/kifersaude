import assert from 'node:assert/strict';
import { act } from 'react';
import { test } from 'vitest';

import { render } from '../../../../../testing-library/react';
import { useInboxSendQueue } from '../useInboxSendQueue';
import { runAfterPageReloadOperations } from '../../../../../lib/pageReloadOperations';

type Queue = ReturnType<typeof useInboxSendQueue>;
type QueueOptions = Parameters<typeof useInboxSendQueue>[0];

const Harness = ({ options, capture }: { options: QueueOptions; capture: (queue: Queue) => void }) => {
  capture(useInboxSendQueue(options));
  return null;
};

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
};

test('serializa envios do mesmo chat, permite paralelismo entre chats e mantém os indicadores corretos', async () => {
  const events: string[] = [];
  const sendingByChatId: Record<string, boolean> = {};
  const states: Array<Record<string, boolean>> = [];
  const firstSend = deferred();
  const options: QueueOptions = {
    setSendingByChatId: (updater) => {
      const next = typeof updater === 'function' ? updater(sendingByChatId) : updater;
      Object.keys(sendingByChatId).forEach((key) => { delete sendingByChatId[key]; });
      Object.assign(sendingByChatId, next);
      states.push({ ...sendingByChatId });
    },
  };
  const queueRef: { current: Queue | null } = { current: null };
  const getQueue = () => {
    const current = queueRef.current;
    if (!current) {
      throw new Error('A fila de envio não foi montada.');
    }
    return current;
  };
  const view = render(<Harness options={options} capture={(value) => { queueRef.current = value; }} />);

  try {
    assert.ok(queueRef.current);
    assert.equal(getQueue().isChatSendActive('chat-1'), false);
    let sameChatSecond: Promise<void> | null = null;
    let otherChatSend: Promise<void> | null = null;
    act(() => {
      void getQueue().enqueueChatSend('chat-1', async () => {
        events.push('chat-1:first:start');
        await firstSend.promise;
        events.push('chat-1:first:end');
      });
      sameChatSecond = getQueue().enqueueChatSend('chat-1', async () => {
        events.push('chat-1:second');
      });
      otherChatSend = getQueue().enqueueChatSend('chat-2', async () => {
        events.push('chat-2:first');
      });
    });

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assert.deepEqual(events, ['chat-1:first:start', 'chat-2:first']);
    assert.deepEqual(sendingByChatId, { 'chat-1': true });
    assert.equal(getQueue().isChatSendActive('chat-1'), true);
    assert.equal(getQueue().isChatSendActive('chat-2'), false);

    await act(async () => {
      firstSend.resolve();
      await Promise.all([sameChatSecond, otherChatSend]);
    });

    assert.deepEqual(events, ['chat-1:first:start', 'chat-2:first', 'chat-1:first:end', 'chat-1:second']);
    assert.deepEqual(sendingByChatId, {});
    assert.equal(getQueue().isChatSendActive('chat-1'), false);
    assert.ok(states.some((state) => state['chat-1'] === true));
  } finally {
    view.unmount();
  }
});

test('a recarga automática espera todos os balões e os próximos envios já enfileirados', async () => {
  const firstProviderResponse = deferred();
  const lastProviderResponse = deferred();
  const secondStarted = deferred();
  const events: string[] = [];
  const queues: Queue[] = [];
  const view = render(<Harness options={{ setSendingByChatId: () => undefined }} capture={(value) => { queues.push(value); }} />);

  try {
    const [queue] = queues;
    assert.ok(queue);
    const batch = queue.enqueueChatSend('chat-1', async () => {
      events.push('primeiro balão');
      await firstProviderResponse.promise;
      events.push('segundo balão');
      secondStarted.resolve();
      await lastProviderResponse.promise;
    });
    await Promise.resolve();
    const reload = runAfterPageReloadOperations(() => events.push('recarregou'));
    const next = queue.enqueueChatSend('chat-1', async () => { events.push('envio seguinte'); });
    firstProviderResponse.resolve();
    await secondStarted.promise;
    assert.ok(events.includes('segundo balão'));
    assert.ok(!events.includes('recarregou'));

    lastProviderResponse.resolve();
    await Promise.all([batch, next, reload]);
    assert.deepEqual(events, ['primeiro balão', 'segundo balão', 'envio seguinte', 'recarregou']);
  } finally {
    firstProviderResponse.resolve();
    lastProviderResponse.resolve();
    view.unmount();
  }
});
