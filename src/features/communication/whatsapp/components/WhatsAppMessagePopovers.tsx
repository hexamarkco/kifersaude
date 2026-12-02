import { LoadingMonogram, ActionSurface, DropdownOption } from '../../../../design-system';
import { FileText, Forward, Info, Pencil, Reply, Smile, Star, Trash2 } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';

import { PositionedPopover as PanelPopoverShell } from '../../../../design-system';
import type { CommWhatsAppMessage } from '../domain/types';
import {
  canDeleteOutboundMessage,
  canEditOutboundMessage,
  canReplyOrForwardMessage,
  isMessageStarred,
} from '../domain/messagePresentation';
import { getOwnReactionEmoji } from '../domain/messageMetadata';

type WhatsAppMessagePopoversProps = {
  reactionPickerRef: RefObject<HTMLDivElement>;
  reactionPickerPosition: { top: number; left: number } | null;
  openReactionPickerMessage: CommWhatsAppMessage | null;
  reactionOptions: string[];
  reactingMessageIds: ReadonlySet<string>;
  onCloseReactionPicker: () => void;
  onReactToMessage: (message: CommWhatsAppMessage, emoji: string) => void;
  messageActionMenuRef: RefObject<HTMLDivElement>;
  messageActionMenuPosition: { top: number; left: number; width?: number; maxHeight?: number } | null;
  openMessageActionMenuMessage: CommWhatsAppMessage | null;
  starringMessageIds: ReadonlySet<string>;
  deletingMessageId: string | null;
  onCloseMessageActionMenu: () => void;
  onTranscribeAudio?: (message: CommWhatsAppMessage) => void;
  onOpenReactionPicker?: (messageId: string) => void;
  onOpenMessageDetails: (message: CommWhatsAppMessage) => void;
  onReplyToMessage: (message: CommWhatsAppMessage) => void;
  onOpenForwardMessageModal: (message: CommWhatsAppMessage) => void;
  onToggleStarMessage: (message: CommWhatsAppMessage) => void;
  onOpenEditMessageModal: (message: CommWhatsAppMessage) => void;
  onRequestDeleteMessage: (message: CommWhatsAppMessage) => void;
};

export function WhatsAppMessagePopovers({
  reactionPickerRef,
  reactionPickerPosition,
  openReactionPickerMessage,
  reactionOptions,
  reactingMessageIds,
  onCloseReactionPicker,
  onReactToMessage,
  messageActionMenuRef,
  messageActionMenuPosition,
  openMessageActionMenuMessage,
  starringMessageIds,
  deletingMessageId,
  onCloseMessageActionMenu,
  onTranscribeAudio,
  onOpenReactionPicker,
  onOpenMessageDetails,
  onReplyToMessage,
  onOpenForwardMessageModal,
  onToggleStarMessage,
  onOpenEditMessageModal,
  onRequestDeleteMessage,
}: WhatsAppMessagePopoversProps) {
  return (
    <>
      <PanelPopoverShell
        ref={reactionPickerRef}
        isOpen={Boolean(openReactionPickerMessage && reactionPickerPosition)}
        position={reactionPickerPosition}
        onClose={onCloseReactionPicker}
        ariaLabel="Seletor de reacoes da mensagem"
        className="before:hidden comm-whatsapp-reaction-picker"
      >
        {openReactionPickerMessage ? reactionOptions.map((emoji) => (
          <ActionSurface variant="plain" padding="none"
            key={`${openReactionPickerMessage.id}:${emoji}`}
            type="button"
            onClick={() => onReactToMessage(openReactionPickerMessage, emoji)}
            disabled={reactingMessageIds.has(openReactionPickerMessage.id)}
            className={`message-bubble-emoji-button inline-flex h-9 w-9 items-center justify-center rounded-full text-[1.45rem] leading-none transition ${getOwnReactionEmoji(openReactionPickerMessage) === emoji ? 'bg-[var(--brand-primary-soft)] scale-105' : 'hover:bg-[var(--bg-hover)]'}`}
            aria-label={`Reagir com ${emoji}`}
          >
            {emoji}
          </ActionSurface>
        )) : null}
      </PanelPopoverShell>

      <PanelPopoverShell
        ref={messageActionMenuRef}
        isOpen={Boolean(openMessageActionMenuMessage && messageActionMenuPosition)}
        position={messageActionMenuPosition}
        onClose={onCloseMessageActionMenu}
        ariaLabel="Menu da mensagem"
        role="menu"
        className="comm-whatsapp-action-menu before:hidden overflow-y-auto"
        style={{ width: messageActionMenuPosition?.width ?? 268, maxHeight: messageActionMenuPosition?.maxHeight }}
      >
        {openMessageActionMenuMessage ? (
          <div className="kds-inbox-message-actions">
            {openMessageActionMenuMessage.direction === 'outbound' ? <ActionButton icon={<Info className="h-4 w-4 shrink-0" />} label="Dados da mensagem" onClick={() => onOpenMessageDetails(openMessageActionMenuMessage)} /> : null}
            {canReplyOrForwardMessage(openMessageActionMenuMessage) ? (
              <>
                {onOpenReactionPicker && <ActionButton icon={<Smile className="h-4 w-4 shrink-0" />} label="Reagir à mensagem" shortLabel="Reagir" onClick={() => onOpenReactionPicker(openMessageActionMenuMessage.id)} />}
                <ActionButton icon={<Reply className="h-4 w-4 shrink-0" />} label="Responder mensagem" shortLabel="Responder" onClick={() => onReplyToMessage(openMessageActionMenuMessage)} />
                <ActionButton icon={<Forward className="h-4 w-4 shrink-0" />} label="Encaminhar mensagem" shortLabel="Encaminhar" onClick={() => onOpenForwardMessageModal(openMessageActionMenuMessage)} />
                <ActionButton
                  icon={<LoadingMonogram active={starringMessageIds.has(openMessageActionMenuMessage.id)} fallback={<Star className={`h-4 w-4 shrink-0 ${isMessageStarred(openMessageActionMenuMessage) ? 'fill-current text-[var(--accent-gold)]' : ''}`} />} />}
                  label={isMessageStarred(openMessageActionMenuMessage) ? 'Remover estrela' : 'Estrelar mensagem'}
                  shortLabel={isMessageStarred(openMessageActionMenuMessage) ? 'Desfavoritar' : 'Favoritar'}
                  disabled={starringMessageIds.has(openMessageActionMenuMessage.id)}
                  onClick={() => onToggleStarMessage(openMessageActionMenuMessage)}
                />
              </>
            ) : null}
            {onTranscribeAudio && openMessageActionMenuMessage.message_type.trim().toLowerCase() === 'audio'
              && (openMessageActionMenuMessage.media_id || openMessageActionMenuMessage.media_url)
              && openMessageActionMenuMessage.delivery_status !== 'deleted' && (
                <ActionButton icon={<FileText size={16} aria-hidden="true" />} label="Transcrever áudio" shortLabel="Transcrever"
                  disabled={openMessageActionMenuMessage.transcription_status === 'processing'} onClick={() => onTranscribeAudio(openMessageActionMenuMessage)} />
            )}
            {canEditOutboundMessage(openMessageActionMenuMessage) ? <ActionButton icon={<Pencil className="h-4 w-4 shrink-0" />} label={openMessageActionMenuMessage.message_type.trim().toLowerCase() === 'text' ? 'Editar mensagem' : 'Editar legenda'} onClick={() => onOpenEditMessageModal(openMessageActionMenuMessage)} /> : null}
            {canDeleteOutboundMessage(openMessageActionMenuMessage) ? <ActionButton destructive icon={<LoadingMonogram active={deletingMessageId === openMessageActionMenuMessage.id} fallback={<Trash2 className="h-4 w-4 shrink-0" />} />} label="Apagar mensagem" shortLabel="Apagar" disabled={deletingMessageId === openMessageActionMenuMessage.id} onClick={() => onRequestDeleteMessage(openMessageActionMenuMessage)} /> : null}
          </div>
        ) : null}
      </PanelPopoverShell>
    </>
  );
}

function ActionButton({ icon, label, shortLabel, onClick, disabled = false, destructive = false }: { icon: ReactNode; label: string; shortLabel?: string; onClick: () => void; disabled?: boolean; destructive?: boolean }) {
  return (
    <DropdownOption role="menuitem" aria-label={label} onClick={onClick} disabled={disabled}
      className={destructive ? 'kds-record-action-danger' : undefined}>
      {icon}<span>{shortLabel ?? label}</span>
    </DropdownOption>
  );
}
