import { useMinimumLoading, LoadingMonogram } from '../../../../design-system';
import { Text, Audio, Image, TextLink, Video } from '../../../../design-system';
import { ActionSurface } from '../../../../design-system';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, BarChart3, CalendarDays, Check, ChevronRight, CircleDashed, Clock3, Download, FileText, HelpCircle, ImageOff, Layers, Link2, MapPin, MessageCircle, MicOff, Package, Pause, Play, Radio, RotateCcw, ShieldCheck, Trash2, UserRound, Users, VideoOff } from 'lucide-react';
import { Button } from '../../../../design-system';
import { cx } from '../../../../lib/cx';
import type { CommWhatsAppMessage } from '../domain/types';
import { getMessageLocationInfo } from '../domain/messageLocation';
import {
  formatDurationLabel,
  formatFileSize,
  isPdfDocumentMessage,
} from '../domain/messageMediaPresentation';
import { formatCommWhatsAppPhoneLabel } from '../domain/phonePresentation';
import {
  getDeletedMessageInfo,
  getDeletedMessageMarker,
  getEditedMessageInfo,
  getMessageContactCardInfo,
  getMessageInteractiveInfo,
  getMessageInviteInfo,
  getMessageLinkPreview,
  getMessageQuoteInfo,
} from '../domain/messageMetadata';
import {
  getMessageVisibleCaption,
  getVisiblePreviewText,
  isVideoLikeMessageType,
  isMessageSummaryMarker,
} from '../domain/messagePresentation';
import LinkifiedText from './WhatsAppFormattedText';
import { useResolvedMediaUrl } from '../hooks/useResolvedMediaUrl';

const DEFAULT_WAVEFORM = Array.from({ length: 37 }, (_, index) => 5 + ((index * 7 + index * index * 3) % 24));
const AUDIO_PLAYBACK_RATES = [0.5, 1, 1.5, 2] as const;
const formatBubbleDuration = (seconds: number) => formatDurationLabel(seconds).replace(/^0(?=\d:)/, '');

export function MediaSendingOverlay({
  active = true,
  progress,
  onCancel,
}: {
  active?: boolean;
  progress: number | null;
  onCancel?: () => void;
}) {
  const visible = useMinimumLoading(active);
  if (!visible) return null;
  return (
    <div className="kds-inbox-upload">
      <div className="kds-inbox-upload-content">
        {progress !== null
          ? <progress value={progress} max={100} aria-label="Progresso do envio" />
          : <LoadingMonogram />}
        <div className="kds-inbox-notice" role="status">
          <Clock3 size={16} aria-hidden="true" />
          <div><strong>Enviando arquivo</strong>{progress !== null && <span>{progress}% concluído</span>}</div>
        </div>
        {onCancel && active && <Button variant="text" size="sm" onClick={onCancel} className="kds-inbox-inline-action">Cancelar envio</Button>}
      </div>
    </div>
  );
}

function MediaState({ label, loading, error, retryable, retry, icon: Icon }: {
  label: string;
  loading: boolean;
  error: string | null;
  retryable: boolean;
  retry: () => void;
  icon: typeof FileText;
}) {
  return (
    <div>
      {loading && <div className="kds-inbox-media-skeleton" aria-hidden="true" />}
      <div className="kds-inbox-notice" role={loading ? 'status' : undefined}>
        <span className="kds-inbox-glyph-box">{loading ? <Clock3 aria-hidden="true" /> : <Icon aria-hidden="true" />}</span>
        <div><strong>{loading ? 'Carregando mídia…' : label}</strong>{!loading && error && <span>{error}</span>}</div>
      </div>
      {!loading && error && retryable && (
        <Button variant="text" size="sm" type="button" className="kds-inbox-inline-action" onClick={retry} aria-label="Tentar carregar o arquivo novamente">
          <RotateCcw size={14} aria-hidden="true" />Tentar novamente
        </Button>
      )}
    </div>
  );
}

export function WhatsAppAudioPlayerCard({
  kind,
  mediaUrl,
  mediaMimeType,
  fileName,
  durationSeconds,
  canTranscribe,
  hasTranscription,
  transcriptionStatus,
  transcribing,
  onTranscribe,
  loading,
  error,
  onRetryMedia,
  retryable,
  mediaSending,
  mediaSendingProgress,
  onCancelMediaUpload,
}: {
  kind: 'audio' | 'voice';
  mediaUrl: string | null;
  mediaMimeType?: string | null;
  fileName?: string | null;
  durationSeconds?: number | null;
  canTranscribe?: boolean;
  hasTranscription?: boolean;
  transcriptionStatus?: CommWhatsAppMessage['transcription_status'];
  transcribing?: boolean;
  onTranscribe?: () => void;
  loading: boolean;
  error: string | null;
  onRetryMedia: () => void;
  retryable: boolean;
  mediaSending: boolean;
  mediaSendingProgress: number | null;
  onCancelMediaUpload?: () => void;
}) {
  const showTranscribing = useMinimumLoading(transcriptionStatus === 'processing' || transcribing === true);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [resolvedDuration, setResolvedDuration] = useState(durationSeconds ?? 0);
  const [playbackRate, setPlaybackRate] = useState<(typeof AUDIO_PLAYBACK_RATES)[number]>(1);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleTimeUpdate = () => setCurrentTime(audio.currentTime || 0);
    const handleLoadedMetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setResolvedDuration(audio.duration);
      }
    };
    const handleEnded = () => {
      setIsPlaying(false);
      setCurrentTime(0);
      audio.currentTime = 0;
    };

    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('loadedmetadata', handleLoadedMetadata);
    audio.addEventListener('ended', handleEnded);

    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('ended', handleEnded);
    };
  }, [mediaUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = playbackRate;
  }, [mediaUrl, playbackRate]);

  const handleTogglePlayback = () => {
    const audio = audioRef.current;
    if (!audio || !mediaUrl) return;

    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      return;
    }

    void audio.play().then(() => setIsPlaying(true)).catch(() => undefined);
  };

  const duration = Math.max(resolvedDuration || 0, durationSeconds || 0);
  const waveformBars = DEFAULT_WAVEFORM;
  const playedBars = duration > 0 ? Math.min(waveformBars.length, Math.ceil((currentTime / duration) * waveformBars.length)) : 0;

  const handleSeek = (event: React.MouseEvent<HTMLButtonElement>) => {
    const audio = audioRef.current;
    if (!audio) return;

    const mediaDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
    if (mediaDuration <= 0) return;

    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;

    const progress = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    const nextTime = Math.min(progress * mediaDuration, Math.max(0, mediaDuration - 0.05));
    audio.currentTime = nextTime;
    setCurrentTime(nextTime);

    if (audio.paused) {
      void audio.play().then(() => setIsPlaying(true)).catch(() => undefined);
    }
  };

  const formatPlaybackRate = (rate: number) => `${rate.toString().replace('.', ',')}×`;
  const handleCyclePlaybackRate = () => {
    setPlaybackRate((currentRate) => {
      const currentIndex = AUDIO_PLAYBACK_RATES.indexOf(currentRate);
      return AUDIO_PLAYBACK_RATES[(currentIndex + 1) % AUDIO_PLAYBACK_RATES.length];
    });
  };

  const transcriptionAction = showTranscribing ? (
    <div className="kds-inbox-notice" role="status" aria-live="polite">
      <span className="kds-inbox-glyph-box"><Clock3 aria-hidden="true" /></span>
      <div><strong>Transcrevendo…</strong><span>O texto aparece quando ficar pronto.</span></div>
    </div>
  ) : canTranscribe && (kind === 'voice' || transcriptionStatus === 'failed') ? (
    <Button variant="text" size="sm" type="button" onClick={onTranscribe} className="kds-inbox-inline-action"
      aria-label={transcriptionStatus === 'failed' ? 'Tentar transcrever novamente' : transcriptionStatus === 'completed' ? 'Retranscrever áudio' : 'Transcrever áudio'}>
      <FileText size={14} aria-hidden="true" />
      {transcriptionStatus === 'failed' ? 'Tentar novamente' : hasTranscription ? 'Retranscrever' : 'Transcrever'}
    </Button>
  ) : null;

  if (!mediaUrl && !loading) {
    return (
      <div className="relative">
        <MediaState label="Áudio indisponível" loading={false} error={error} retryable={retryable} retry={onRetryMedia} icon={MicOff} />
        {transcriptionAction}
        <MediaSendingOverlay active={mediaSending} progress={mediaSendingProgress} onCancel={onCancelMediaUpload} />
      </div>
    );
  }

  return (
    <div className="relative">
      {mediaUrl && (
        <Audio ref={audioRef} preload="metadata">
          <source src={mediaUrl} type={mediaMimeType || undefined} />
        </Audio>
      )}
      <div className="kds-inbox-audio">
        <ActionSurface variant="plain" padding="none" type="button" onClick={handleTogglePlayback}
          disabled={!mediaUrl}
          className="kds-inbox-audio-play" aria-label={isPlaying ? 'Pausar áudio' : 'Reproduzir áudio'}>
          {isPlaying ? <Pause size={17} /> : <Play size={17} />}
        </ActionSurface>
        <div className="min-w-0 flex-1">
          <ActionSurface variant="plain" padding="none" type="button" className="kds-inbox-audio-wave"
            disabled={!mediaUrl}
            onClick={handleSeek}
            aria-label={`Reproduzir áudio a partir de uma posição. Posição atual: ${formatDurationLabel(Math.round(currentTime))} de ${formatBubbleDuration(Math.round(duration))}`}>
            {waveformBars.map((height, index) => (
              <span key={index} className={cx(index < playedBars && 'is-played')} style={{ height }} />
            ))}
          </ActionSurface>
          <Text className="kds-inbox-audio-info">
            {kind === 'voice' ? 'Mensagem de voz' : fileName || 'Arquivo de áudio'} ·{' '}
            {mediaUrl ? (
              <>
                {currentTime > 0 ? `${formatBubbleDuration(Math.floor(currentTime))} / ` : ''}
                {formatBubbleDuration(Math.round(duration))}
              </>
            ) : <span role="status">Carregando áudio…</span>}
          </Text>
        </div>
        <Button variant="text" size="sm" type="button" onClick={handleCyclePlaybackRate} className="kds-inbox-inline-action"
          disabled={!mediaUrl}
          aria-label={`Velocidade de reprodução: ${formatPlaybackRate(playbackRate)}. Clique para mudar`}>
          {formatPlaybackRate(playbackRate)}
        </Button>
      </div>
      {transcriptionAction}
      <MediaSendingOverlay active={mediaSending} progress={mediaSendingProgress} onCancel={onCancelMediaUpload} />
    </div>
  );
}

export function WhatsAppMessageBody({
  message,
  onOpenImage,
  onOpenQuotedMessage,
  onTranscribe,
  onSelectInteractiveReply,
  onOpenSharedContactChat,
  onSaveSharedContact,
  sharedContactActionKey,
  transcribing,
  mediaSending,
  mediaSendingProgress,
  onCancelMediaUpload,
}: {
  message: CommWhatsAppMessage;
  onOpenImage: (messageId: string) => void;
  onOpenQuotedMessage: (externalMessageId: string) => void;
  onTranscribe: (message: CommWhatsAppMessage) => void;
  onSelectInteractiveReply: (message: CommWhatsAppMessage, option: { id: string | null; title: string | null }) => void;
  onOpenSharedContactChat: (contact: { name: string | null; phoneNumber: string | null }) => void;
  onSaveSharedContact: (contact: { name: string | null; phoneNumber: string | null }) => void;
  sharedContactActionKey: string | null;
  transcribing: boolean;
  mediaSending: boolean;
  mediaSendingProgress: number | null;
  onCancelMediaUpload?: () => void;
}) {
  const { mediaUrl, loading, error, retryable, retry } = useResolvedMediaUrl(message);
  const kind = message.message_type.trim().toLowerCase();
  const locationInfo = getMessageLocationInfo(message);
  const caption = getMessageVisibleCaption(message);
  const editInfo = useMemo(() => getEditedMessageInfo(message), [message]);
  const deletedInfo = useMemo(() => getDeletedMessageInfo(message), [message]);
  const linkPreview = useMemo(() => getMessageLinkPreview(message), [message]);
  const quoteInfo = useMemo(() => getMessageQuoteInfo(message), [message]);
  const contactCardInfo = useMemo(() => getMessageContactCardInfo(message), [message]);
  const interactiveInfo = useMemo(() => getMessageInteractiveInfo(message), [message]);
  const inviteInfo = useMemo(() => getMessageInviteInfo(message), [message]);
  const visibleTextContent = getVisiblePreviewText(message.text_content, message.message_type);


  const quoteContent = quoteInfo && <><strong>{quoteInfo.authorPhone ? formatCommWhatsAppPhoneLabel(quoteInfo.authorPhone) : 'Mensagem respondida'}</strong><span>{quoteInfo.previewText}</span></>;
  const quoteId = quoteInfo?.externalMessageId;
  const quoteNode = quoteId ? (
    <ActionSurface variant="plain" padding="none" type="button" className="kds-inbox-quote"
      onClick={() => onOpenQuotedMessage(quoteId)} aria-label={'Ir para a mensagem respondida: ' + quoteInfo?.previewText}>
      {quoteContent}
    </ActionSurface>
  ) : quoteContent ? <div className="kds-inbox-quote">{quoteContent}</div> : null;
  const editNode = editInfo.edited && (editInfo.previousText ? (
    <details className="kds-inbox-disclosure" key={editInfo.currentText}>
      <summary>Editada · ver alterações</summary>
      <div className="kds-inbox-versions">
        <div><strong>Antes</strong><LinkifiedText className="line-through" text={editInfo.previousText} /></div>
        {editInfo.currentText && <div><strong>Depois</strong><LinkifiedText text={editInfo.currentText} /></div>}
      </div>
    </details>
  ) : <Text className="kds-inbox-message-flag">Editada</Text>);

  const image = kind === 'image';
  const sticker = kind === 'sticker';
  const video = isVideoLikeMessageType(kind);
  const audio = kind === 'audio' || kind === 'voice';
  const document = kind === 'document' || kind === 'documentwithcaption';
  const preservable = (image || sticker || video || audio || document) && Boolean(message.media_id || message.media_url);
  const hasOriginal = deletedInfo.preservedText !== getDeletedMessageMarker(kind)
    && !isMessageSummaryMarker(deletedInfo.preservedText);
  const deletedNode = deletedInfo.deleted && (
    <div className="kds-inbox-deleted">
      {preservable ? (
        <div className="kds-inbox-message-flag"><Trash2 size={14} aria-hidden="true" />{image ? 'Imagem apagada' : 'Arquivo apagado'}</div>
      ) : (
        <>
          <div className="kds-inbox-notice">
            <span className="kds-inbox-glyph-box"><Trash2 aria-hidden="true" /></span>
            <div><strong>Mensagem apagada</strong><span>{hasOriginal ? 'Original preservado no histórico.' : 'O conteúdo original não está disponível.'}</span></div>
          </div>
          {hasOriginal && <LinkifiedText className="kds-inbox-copy line-through" text={deletedInfo.preservedText} />}
        </>
      )}
    </div>
  );
  if (deletedInfo.deleted && !preservable) return deletedNode;

  const captionNode = caption && <LinkifiedText className="kds-inbox-copy kds-inbox-caption" text={caption} />;
  const transfer = <MediaSendingOverlay active={mediaSending} progress={mediaSendingProgress} onCancel={onCancelMediaUpload} />;
  const mediaState = { loading, error, retryable, retry };

  if (image || video || sticker) {
    const alt = message.media_file_name || (sticker ? 'Figurinha enviada' : image ? 'Imagem enviada' : 'Vídeo enviado');
    const label = kind === 'gif' ? 'GIF' : message.media_duration_seconds ? formatBubbleDuration(Math.round(message.media_duration_seconds)) : '';
    return (
      <div className="kds-inbox-body">
        {deletedNode}
        {quoteNode}
        <div className={cx('kds-inbox-media', sticker && 'kds-inbox-media-sticker')}>
          {mediaUrl ? (
            <ActionSurface variant="plain" padding="none" type="button" onClick={() => onOpenImage(message.id)}
              className="kds-inbox-media-open" aria-label={'Abrir ' + alt}>
              {video ? (
                <>
                  <Video muted playsInline preload="metadata"><source src={mediaUrl} type={message.media_mime_type || undefined} /></Video>
                  <span className="kds-inbox-video-play"><Play aria-hidden="true" /></span>
                  {label && <span className="kds-inbox-video-label">{label}</span>}
                </>
              ) : <Image src={mediaUrl} alt={alt} loading="lazy" />}
            </ActionSurface>
          ) : (
            <MediaState {...mediaState} label={sticker ? 'Figurinha indisponível' : image ? 'Imagem indisponível' : 'Vídeo indisponível'} icon={video ? VideoOff : ImageOff} />
          )}
          {transfer}
        </div>
        {captionNode}
        {editNode}
      </div>
    );
  }

  if (document) {
    const pdf = isPdfDocumentMessage(message);
    const name = message.media_file_name || (pdf ? 'Documento PDF' : 'Documento');
    const extension = pdf ? 'PDF' : name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toUpperCase() : 'Arquivo';
    return (
      <div className="kds-inbox-body">
        {deletedNode}
        {quoteNode}
        <div className="relative">
          {pdf && mediaUrl && (
            <div className="kds-inbox-pdf-cover" aria-hidden="true">
              <strong>{name.replace(/\.pdf$/i, '')}</strong>
              <div className="kds-inbox-paper-lines"><i /><i /><i /><i /></div>
            </div>
          )}
          {mediaUrl ? (
            <div className="kds-inbox-structured">
              <span className="kds-inbox-glyph-box"><FileText aria-hidden="true" /></span>
              <div className="min-w-0 flex-1"><strong>{name}</strong><small>{extension}{message.media_size_bytes ? ' · ' + formatFileSize(message.media_size_bytes) : ''}</small></div>
              <details className="kds-inbox-contact-actions">
                <summary className="kds-inbox-icon-action" aria-label={'Ações de ' + name} title="Ações do arquivo"><ArrowUpRight aria-hidden="true" /></summary>
                <div>
                  <TextLink href={mediaUrl} target="_blank" rel="noreferrer" className="kds-inbox-file-action">Abrir</TextLink>
                  <TextLink href={mediaUrl} download={name} className="kds-inbox-file-action"><Download size={14} aria-hidden="true" />Baixar</TextLink>
                </div>
              </details>
            </div>
          ) : (
            <>
              <Text className="kds-inbox-copy font-semibold">{name}</Text>
              <MediaState {...mediaState} label="Arquivo indisponível" icon={FileText} />
            </>
          )}
          {transfer}
        </div>
        {captionNode}
        {editNode}
      </div>
    );
  }

  if (audio) {
    const transcriptionStatus = message.transcription_status || 'idle';
    return (
      <div className="kds-inbox-body">
        {deletedNode}
        {quoteNode}
        <WhatsAppAudioPlayerCard
          kind={kind} mediaUrl={mediaUrl} mediaMimeType={message.media_mime_type} fileName={message.media_file_name}
          durationSeconds={message.media_duration_seconds} canTranscribe={Boolean(message.media_id || message.media_url)}
          hasTranscription={Boolean(message.transcription_text?.trim())} transcriptionStatus={transcriptionStatus}
          transcribing={transcribing} onTranscribe={() => onTranscribe(message)}
          loading={loading} error={error} onRetryMedia={retry} retryable={retryable}
          mediaSending={mediaSending} mediaSendingProgress={mediaSendingProgress} onCancelMediaUpload={onCancelMediaUpload}
        />
        {transcriptionStatus === 'completed' && message.transcription_text?.trim() && (
          <details className="kds-inbox-disclosure">
            <summary>Ver transcrição</summary>
            <Text className="whitespace-pre-wrap">{message.transcription_text}</Text>
          </details>
        )}
        {transcriptionStatus === 'failed' && (
          <div className="kds-inbox-notice">
            <span className="kds-inbox-glyph-box"><AlertCircle aria-hidden="true" /></span>
            <div><strong>Falha ao transcrever</strong><span>{message.transcription_error || 'Tente novamente.'}</span></div>
          </div>
        )}
        {captionNode}
        {editNode}
      </div>
    );
  }


  if (locationInfo) {
    const label = locationInfo.live ? 'Localização em tempo real' : 'Localização compartilhada';
    return (
      <div className="kds-inbox-body">
        {quoteNode}
        {locationInfo.mapPreviewUrl && !locationInfo.live && <div className="kds-inbox-map-cover" aria-hidden="true"><MapPin /></div>}
        <div className="kds-inbox-structured">
          <span className="kds-inbox-glyph-box"><MapPin aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            <strong>{locationInfo.name || label}</strong>
            <small>{locationInfo.address || (locationInfo.mapUrl ? [locationInfo.latitude, locationInfo.longitude].join(', ') : 'Coordenadas indisponíveis nesta mensagem.')}</small>
            {locationInfo.name && <small className="sr-only">{label}</small>}
            {locationInfo.live && locationInfo.mapUrl && <small>Última posição recebida.</small>}
          </div>
          {locationInfo.mapUrl && (
            <TextLink href={locationInfo.mapUrl} target="_blank" rel="noopener noreferrer" className="kds-inbox-icon-action" aria-label="Abrir no mapa" title="Abrir no mapa"><ArrowUpRight aria-hidden="true" /></TextLink>
          )}
        </div>
        {locationInfo.comment && <Text className="kds-inbox-copy">{locationInfo.comment}</Text>}
        {locationInfo.mapPreviewUrl && (
          <details className="kds-inbox-disclosure">
            <summary>Ver mapa</summary>
            <iframe key={locationInfo.mapPreviewUrl} src={locationInfo.mapPreviewUrl} width="256" height="180"
              title={locationInfo.name ? 'Mapa: ' + locationInfo.name : 'Mapa da localização compartilhada'}
              loading="lazy" referrerPolicy="no-referrer" className="kds-inbox-map-embed" />
          </details>
        )}
      </div>
    );
  }

  if (contactCardInfo && (kind === 'contact' || kind === 'contact_list')) {
    const contacts = contactCardInfo.items.map((contact, index) => {
      const phone = contact.phoneNumber;
      const opening = Boolean(phone && sharedContactActionKey === 'open:' + phone);
      const saving = Boolean(phone && sharedContactActionKey === 'save:' + phone);
      return (
        <div key={String(phone ?? contact.name) + ':' + index} className="kds-inbox-structured">
          <span className="kds-inbox-glyph-box"><UserRound aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            <strong>{contact.name || 'Contato sem nome'}</strong>
            {phone && <small>{formatCommWhatsAppPhoneLabel(phone)}</small>}
          </div>
          {phone && (
            <details className="kds-inbox-contact-actions">
              <summary className="kds-inbox-icon-action" aria-label="Ações do contato" title="Ações do contato"><ArrowUpRight aria-hidden="true" /></summary>
              <div>
                <Button variant="text" size="sm" loading={opening} disabled={opening || saving} onClick={() => onOpenSharedContactChat(contact)}>Abrir chat</Button>
                <Button variant="text" size="sm" loading={saving} disabled={!contact.name || opening || saving} onClick={() => onSaveSharedContact(contact)}>Salvar contato</Button>
              </div>
            </details>
          )}
        </div>
      );
    });
    return (
      <div className="kds-inbox-body">
        {quoteNode}
        {contactCardInfo.kind === 'contact_list' && (
          <div className="kds-inbox-structured">
            <span className="kds-inbox-glyph-box"><Users aria-hidden="true" /></span>
            <div><strong>Contatos compartilhados</strong><small>{contactCardInfo.count} contato(s)</small></div>
          </div>
        )}
        {contactCardInfo.kind === 'contact_list' && contacts.length > 0
          ? <details className="kds-inbox-disclosure"><summary>Ver contatos</summary><div className="kds-inbox-body">{contacts}</div></details>
          : contacts.length > 0 ? contacts : <LinkifiedText className="kds-inbox-copy" text={visibleTextContent || '[Contato]'} />}
        {editNode}
      </div>
    );
  }

  if (interactiveInfo && ['interactive', 'hsm', 'carousel', 'reply', 'list', 'buttons'].includes(kind)) {
    const renderOption = (item: { id: string | null; title: string | null; description?: string | null }, key: string) => (
      <Button key={key} type="button" variant="secondary" size="sm" className="kds-inbox-choice"
        onClick={() => onSelectInteractiveReply(message, item)} disabled={message.direction !== 'inbound' || (!item.title && !item.id)}>
        <span>{item.title || item.id}{item.description && <small>{item.description}</small>}</span><ChevronRight size={16} aria-hidden="true" />
      </Button>
    );
    return (
      <div className="kds-inbox-body">
        {quoteNode}
        {interactiveInfo.kind === 'reply' ? (
          <div className="kds-inbox-structured">
            <span className="kds-inbox-glyph-box"><Check aria-hidden="true" /></span>
            <div><strong>{interactiveInfo.selectedReply?.title || interactiveInfo.selectedReply?.id || '[Resposta interativa]'}</strong><small>Opção selecionada</small></div>
          </div>
        ) : (
          <>
            {interactiveInfo.header && <Text className="kds-inbox-copy font-semibold">{interactiveInfo.header}</Text>}
            {interactiveInfo.body && <LinkifiedText className="kds-inbox-copy" text={interactiveInfo.body} />}
            {interactiveInfo.footer && <Text className="kds-inbox-subline">{interactiveInfo.footer}</Text>}
            {interactiveInfo.buttons.length > 0 && <div className="kds-inbox-choices">{interactiveInfo.buttons.map((item, index) => renderOption(item, item.id ?? String(index)))}</div>}
            {interactiveInfo.sections.map((section, index) => (
              <div className="kds-inbox-choices" key={String(section.title) + ':' + index}>
                {section.title && <Text className="kds-inbox-subline">{section.title}</Text>}
                {section.rows.map((item, rowIndex) => renderOption(item, item.id ?? String(rowIndex)))}
              </div>
            ))}
          </>
        )}
        {editNode}
      </div>
    );
  }

  if (inviteInfo) {
    const InviteIcon = inviteInfo.kind === 'group_invite' ? Users : inviteInfo.kind === 'newsletter_invite' ? Radio : ShieldCheck;
    const label = inviteInfo.kind === 'group_invite' ? 'Convite para grupo' : inviteInfo.kind === 'newsletter_invite' ? 'Convite para canal' : 'Convite de administração';
    return (
      <div className="kds-inbox-body">
        {quoteNode}
        {inviteInfo.preview && <div className="kds-inbox-cover"><Image src={inviteInfo.preview} alt="Prévia do convite" loading="lazy" /></div>}
        <div className="kds-inbox-structured">
          <span className="kds-inbox-glyph-box"><InviteIcon aria-hidden="true" /></span>
          <div className="min-w-0 flex-1"><strong>{inviteInfo.title}</strong><small>{label}</small>{inviteInfo.newsletterName && <small>{inviteInfo.newsletterName}</small>}</div>
          {inviteInfo.url && <TextLink href={inviteInfo.url} target="_blank" rel="noreferrer" className="kds-inbox-icon-action" title="Abrir convite" aria-label="Abrir convite"><ArrowUpRight aria-hidden="true" /></TextLink>}
        </div>
        {inviteInfo.description && <Text className="kds-inbox-copy">{inviteInfo.description}</Text>}
        {inviteInfo.body && <LinkifiedText className="kds-inbox-copy" text={inviteInfo.body} />}
        {inviteInfo.expiration && <Text className="kds-inbox-subline">Validade: {new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(inviteInfo.expiration * 1000))}</Text>}
      </div>
    );
  }

  const summary = MESSAGE_SUMMARIES[kind];
  return (
    <div className="kds-inbox-body">
      {quoteNode}
      {linkPreview && (
        <>
          {linkPreview.previewImage && <div className="kds-inbox-cover"><Image src={linkPreview.previewImage} alt={linkPreview.title || 'Prévia do link'} loading="lazy" /></div>}
          <div className="kds-inbox-structured">
            <span className="kds-inbox-glyph-box"><Link2 aria-hidden="true" /></span>
            <div className="min-w-0 flex-1"><strong>{linkPreview.title || linkPreview.domain || 'Link'}</strong><small>{linkPreview.domain}</small></div>
            {linkPreview.url && <TextLink href={linkPreview.url} target="_blank" rel="noreferrer" className="kds-inbox-icon-action" aria-label="Abrir link"><ArrowUpRight aria-hidden="true" /></TextLink>}
          </div>
          {linkPreview.description && <Text className="kds-inbox-subline">{linkPreview.description}</Text>}
        </>
      )}
      {summary ? (
        <div className="kds-inbox-structured">
          <span className="kds-inbox-glyph-box"><summary.Icon aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            <strong>{summary.title}</strong>
            {visibleTextContent && !isMessageSummaryMarker(visibleTextContent, kind) && <LinkifiedText className="kds-inbox-subline" text={visibleTextContent} />}
          </div>
        </div>
      ) : visibleTextContent ? <LinkifiedText className="kds-inbox-copy text-left" text={visibleTextContent} /> : !linkPreview && !quoteNode && (
        <div className="kds-inbox-notice"><span className="kds-inbox-glyph-box"><FileText aria-hidden="true" /></span><div><strong>Prévia indisponível</strong><span>O formato não pode ser aberto aqui.</span></div></div>
      )}
      {editNode}
    </div>
  );
}

const MESSAGE_SUMMARIES: Record<string, { title: string; Icon: typeof FileText } | undefined> = {
  poll: { title: 'Enquete', Icon: BarChart3 },
  quiz: { title: 'Quiz', Icon: HelpCircle },
  question: { title: 'Pergunta', Icon: MessageCircle },
  event: { title: 'Evento', Icon: CalendarDays },
  product: { title: 'Produto', Icon: Package },
  catalog: { title: 'Catálogo', Icon: Layers },
  story: { title: 'Status', Icon: CircleDashed },
};
