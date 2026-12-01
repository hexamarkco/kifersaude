// @vitest-environment node

import { createClient } from '@supabase/supabase-js';
import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { providerMediaId } from '../../_shared/comm-whatsapp/contracts.ts';
import { loadQueuedUazapiMedia } from '../uazapi-on-demand.ts';

async function setup(options: { failure?: 'download' | 'upload'; wrongMessage?: boolean; wrongOrigin?: boolean } = {}) {
  vi.stubGlobal('crypto', webcrypto);
  const credentials: Record<string, string> = {
    UAZAPI_BASE_URL: 'https://uazapi.example',
    UAZAPI_INSTANCE_TOKEN: webcrypto.randomUUID(),
    UAZAPI_INSTANCE_ID: 'instance',
  };
  vi.stubGlobal('Deno', { env: { get: (key: string) => credentials[key] } });
  const providerFetch = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.endsWith('/message/download')) {
      expect(new Headers(init?.headers).get('token')).toBe(credentials.UAZAPI_INSTANCE_TOKEN);
      expect(JSON.parse(String(init?.body)).id).toBe('NATIVE-ID');
      if (options.failure === 'download') return new Response(null, { status: 503 });
      return Response.json({
        fileURL: options.wrongOrigin ? 'https://other.example/file.ogg' : 'https://uazapi.example/file.ogg',
        mimetype: 'audio/ogg',
      });
    }
    expect(input).toBe('https://uazapi.example/file.ogg');
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).has('token')).toBe(false);
    return new Response('OggS\0voice data');
  });
  vi.stubGlobal('fetch', providerFetch);

  const channelId = 'channel';
  const mediaId = await providerMediaId('uazapi:instance:NATIVE-ID');
  const payload = {
    media_id: mediaId,
    native_id: options.wrongMessage ? 'DIFFERENT-ID' : 'NATIVE-ID',
    instance_id: 'instance',
    provider: 'uazapi',
    media_type: 'voice',
  };
  let status = 'queued';
  let lock: string | null = null;
  let uploads = 0;
  const supabaseFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/comm_whatsapp_enrichment_jobs')) {
      expect(init?.method).toBe('PATCH');
      const patch = JSON.parse(String(init?.body));
      if (patch.status === 'processing') {
        expect(url.searchParams.get('dedupe_key')).toBe('eq.uazapi-media:' + mediaId);
        expect(url.searchParams.get('channel_id')).toBe('eq.' + channelId);
        expect(url.searchParams.get('status')).toBe('eq.queued');
        expect(url.searchParams.get('lock_token')).toBe('is.null');
        if (status !== 'queued') return Response.json(null);
        status = 'processing';
        lock = patch.lock_token;
        return Response.json({ id: 'job', payload });
      }
      expect(url.searchParams.get('lock_token')).toBe('eq.' + lock);
      expect(url.searchParams.get('status')).toBe('eq.processing');
      expect(patch.locked_at).toBeNull();
      expect(patch.lock_token).toBeNull();
      status = patch.status;
      lock = null;
      return new Response(null, { status: 204 });
    }
    expect(url.pathname.endsWith('/' + mediaId)).toBe(true);
    if (init?.method !== 'POST') return Response.json({ message: 'Object not found' }, { status: 404 });
    uploads++;
    if (options.failure === 'upload') return Response.json({ message: 'Storage unavailable' }, { status: 503 });
    return Response.json({ Key: mediaId });
  });
  const admin = createClient('https://supabase.example', 'test-service-key', { global: { fetch: supabaseFetch } });
  return {
    load: () => loadQueuedUazapiMedia(admin, mediaId, channelId),
    state: () => ({ status, lock, uploads }),
    providerFetch,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('Uazapi Inbox attachment download on demand', () => {
  it('allows only one request to claim and archive the same attachment', async () => {
    const { load, state, providerFetch } = await setup();
    const results = await Promise.all([load(), load()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const file = results.find(Boolean);
    expect(file?.mimeType).toBe('audio/ogg');
    expect(await file?.blob.text()).toBe('OggS\0voice data');
    expect(providerFetch).toHaveBeenCalledTimes(2);
    expect(state()).toEqual({ status: 'completed', lock: null, uploads: 1 });
  });

  it('leaves a failed download available to the background worker', async () => {
    const { load, state } = await setup({ failure: 'download' });
    expect(await load()).toBeNull();
    expect(state()).toEqual({ status: 'retrying', lock: null, uploads: 0 });
  });

  it('serves the validated bytes while the worker retries a failed archive', async () => {
    const { load, state } = await setup({ failure: 'upload' });
    const file = await load();
    expect(await file?.blob.text()).toBe('OggS\0voice data');
    expect(state()).toEqual({ status: 'retrying', lock: null, uploads: 1 });
  });

  it('rejects file links outside the approved origin before fetching them', async () => {
    const { load, state, providerFetch } = await setup({ wrongOrigin: true });
    expect(await load()).toBeNull();
    expect(providerFetch).toHaveBeenCalledTimes(1);
    expect(state()).toEqual({ status: 'retrying', lock: null, uploads: 0 });
  });

  it('never asks the provider for a message whose identity does not match the attachment', async () => {
    const { load, state, providerFetch } = await setup({ wrongMessage: true });
    expect(await load()).toBeNull();
    expect(providerFetch).not.toHaveBeenCalled();
    expect(state()).toEqual({ status: 'retrying', lock: null, uploads: 0 });
  });
});
