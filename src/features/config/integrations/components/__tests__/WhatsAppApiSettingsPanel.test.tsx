import assert from 'node:assert/strict';
import { act } from 'react';
import { render } from '@testing-library/react';
import { test, vi } from 'vitest';
import type { ChannelAdminState, WhatsAppAdminAction, WhatsAppAdminOptions } from '../../data/integrationsApi';
import WhatsAppApiSettingsPanel from '../WhatsAppApiSettingsPanel';

const mock = vi.hoisted(() => ({
  channel: undefined as ChannelAdminState | undefined,
  calls: [] as { action: WhatsAppAdminAction; options?: WhatsAppAdminOptions }[],
}));

vi.mock('../../../data/configService', () => ({
  configService: { getIntegrationSetting: async () => ({ id: 'settings-demo', settings: {} }) },
}));
vi.mock('../../data/integrationsApi', () => ({
  loadWhatsAppChannelState: async (action: WhatsAppAdminAction, options?: WhatsAppAdminOptions) => {
    mock.calls.push({ action, options });
    return mock.channel;
  },
}));

test('mantém os controles da Uazapi no painel e usa o diagnóstico do provedor ativo', async () => {
  const configuredProvider = { configured: true, connected: true, webhookConfigured: true, phone: null, checkedAt: null, error: null };
  mock.channel = {
    channel: { connection_status: 'AUTH' },
    config: { tokenConfigured: true, webhookDiagnostics: { status: 'error' } },
    transport: {
      activeProvider: 'uazapi',
      revision: 3,
      providers: {
        whapi: configuredProvider,
        zapi: configuredProvider,
        uazapi: { ...configuredProvider, lastInboundAt: '2026-12-03T15:00:00Z' },
      },
    },
  };
  const view = render(<WhatsAppApiSettingsPanel />);
  try {
    await act(async () => { await Promise.resolve(); });
    const details = document.querySelector<HTMLButtonElement>('button[aria-label="Ver detalhes de Uazapi"]');
    assert.ok(details);
    assert.ok(document.body.textContent?.includes('Recebimento confirmado'));
    assert.ok(!document.body.textContent?.includes('O último webhook falhou'));

    await act(async () => { details.click(); });
    const drawer = document.querySelector('[role="dialog"]');
    assert.ok(drawer);
    const buttons = Array.from(drawer.querySelectorAll('button'));
    assert.ok(buttons.some((button) => button.textContent === 'Desconectar'));
    const recover = buttons.find((button) => button.textContent === 'Importar últimas 24 horas');
    assert.ok(recover);
    await act(async () => { recover.click(); });
    assert.deepEqual(mock.calls[mock.calls.length - 1], { action: 'recoverHistory', options: { revision: 3, pairWithChannelPhone: false } });
  } finally {
    view.unmount();
  }
});
