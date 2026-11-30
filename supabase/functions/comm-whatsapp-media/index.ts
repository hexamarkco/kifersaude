import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { authorizeDashboardUser } from '../_shared/dashboard-auth.ts';
import { loadQueuedUazapiMedia } from './uazapi-on-demand.ts';
import { cacheCommWhatsAppMedia, COMM_WHATSAPP_MODULE, ensureCommWhatsAppSettings, ProviderMediaNotArchivedError } from '../_shared/comm-whatsapp.ts';

declare const Deno: {
  env: {
    get: (key: string) => string | undefined;
  };
  serve: (handler: (req: Request) => Response | Promise<Response>) => void;
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};

const createAdminClient = () => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Credenciais do Supabase nao configuradas.');
  }

  return createClient(supabaseUrl, serviceRoleKey);
};

const buildContentDisposition = (fileName: string) => {
  const fallbackName = fileName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/["\\\r\n]/g, '')
    .trim()
    || 'media';
  return `inline; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
};

function mediaResponse(media: { blob: Blob; mimeType: string; fileName: string; cached: boolean }) {
  const headers = new Headers(corsHeaders);
  headers.set('Content-Type', media.mimeType);
  headers.set('Content-Disposition', buildContentDisposition(media.fileName));
  headers.set('Cache-Control', media.cached ? 'private, max-age=86400' : 'private, max-age=3600');
  return new Response(media.blob, { headers });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Metodo nao permitido' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    const supabaseAdmin = createAdminClient();

    const authResult = await authorizeDashboardUser({
      req,
      supabaseUrl,
      supabaseAnonKey,
      supabaseAdmin,
      module: COMM_WHATSAPP_MODULE,
      requiredPermission: 'view',
    });

    if (!authResult.authorized) {
      return new Response(JSON.stringify(authResult.body), {
        status: authResult.status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const mediaId = new URL(req.url).searchParams.get('mediaId')?.trim() || '';
    if (!mediaId) {
      return new Response(JSON.stringify({ error: 'MediaID obrigatorio.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const settings = await ensureCommWhatsAppSettings(supabaseAdmin);
    if (!settings.enabled) {
      return new Response(JSON.stringify({ error: 'Integração WhatsApp desabilitada.' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: messageRows, error: messageError } = await supabaseAdmin
      .from('comm_whatsapp_messages')
      .select('media_url, media_mime_type, media_file_name, created_at, channel_id')
      .eq('media_id', mediaId)
      .limit(1);
    if (messageError) throw new Error('Não foi possível consultar o anexo no Inbox.');
    const message = messageRows?.[0];

    const loadMedia = () => cacheCommWhatsAppMedia(supabaseAdmin, {
      token: settings.token,
      mediaId,
      mediaUrl: typeof message?.media_url === 'string' ? message.media_url : null,
      fallbackMimeType: typeof message?.media_mime_type === 'string' ? message.media_mime_type : null,
      fallbackFileName: typeof message?.media_file_name === 'string' ? message.media_file_name : null,
    }, {
      // The attachment was fetched successfully; a cache write timeout must not
      // prevent it from being shown in the current conversation.
      keepDownloadedMediaOnArchiveError: true,
      onArchiveError: (error) => console.error('[comm-whatsapp-media] falha ao arquivar; entregando mídia desta vez', error),
    });

    let media: Awaited<ReturnType<typeof loadMedia>>;
    try {
      media = await loadMedia();
    } catch (error) {
      if (!(error instanceof ProviderMediaNotArchivedError) || !message) throw error;
      const provider = mediaId.startsWith('uazapi-') ? 'uazapi' : 'zapi';
      const directMedia = provider === 'uazapi'
        ? await loadQueuedUazapiMedia(supabaseAdmin, mediaId, message.channel_id)
        : null;
      if (directMedia) {
        return mediaResponse({ ...directMedia, fileName: message.media_file_name?.trim() || mediaId, cached: false });
      }

      const { data: job, error: jobError } = await supabaseAdmin
        .from('comm_whatsapp_enrichment_jobs')
        .select('status')
        .eq('dedupe_key', provider + '-media:' + mediaId)
        .maybeSingle();
      if (jobError) throw new Error('Não foi possível verificar o preparo do anexo.');
      const recentlyReceived = Date.now() - Date.parse(message.created_at) < 60_000;
      if (job?.status === 'queued' || job?.status === 'processing' || job?.status === 'retrying' || (!job && recentlyReceived)) {
        return new Response(JSON.stringify({
          code: 'media_pending',
          error: 'O anexo ainda está sendo preparado. Tente novamente em instantes.',
        }), {
          status: 409,
          headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        });
      }
      if (job?.status !== 'completed') throw error;
      // The worker may have archived the file after the first Storage lookup.
      media = await loadMedia();
    }

    return mediaResponse(media);
  } catch (error) {
    console.error('[comm-whatsapp-media] erro inesperado', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Erro interno ao carregar midia.' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    );
  }
});
