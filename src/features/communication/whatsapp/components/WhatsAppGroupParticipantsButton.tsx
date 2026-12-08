import { Users } from 'lucide-react';
import { useState } from 'react';
import { Button, Text } from '../../../../design-system';
import { getValidWhatsAppDisplayName } from '../domain/chatPresentation';
import { formatCommWhatsAppPhoneLabel } from '../domain/phonePresentation';
import type { CommWhatsAppGroupParticipant } from '../domain/types';
import { useInboxGroupContext } from '../hooks/useInboxGroupContext';
import { WhatsAppInboxDialog } from './WhatsAppInboxDialog';

function participantPhone(member: CommWhatsAppGroupParticipant) {
  const digits = member.phone_digits?.trim() || '';
  return /^\d{7,15}$/.test(digits) ? formatCommWhatsAppPhoneLabel(digits) : '';
}

const rankLabels = { creator: 'Criador', admin: 'Administrador', member: '', unknown: '' };

function ParticipantRow({ member }: { member: CommWhatsAppGroupParticipant }) {
  const phone = participantPhone(member);
  const name = getValidWhatsAppDisplayName(member.display_name);
  const role = rankLabels[member.rank];
  return (
    <li className="flex min-w-0 items-center justify-between gap-3 border-b border-[var(--border)] py-3 last:border-b-0">
      <div className="min-w-0 flex-1">
        <Text className="break-words font-medium">{name || phone || 'Contato privado'}</Text>
        {name && phone ? <Text className="text-xs text-[var(--text-secondary)]">{phone}</Text> : null}
      </div>
      {role ? <Text className="shrink-0 text-xs text-[var(--text-secondary)]">{role}</Text> : null}
    </li>
  );
}

function GroupParticipantsDialog({ chatId, name, onClose }: { chatId: string; name: string; onClose: () => void }) {
  const { state, reload } = useInboxGroupContext(chatId);
  const context = state.status === 'ready' ? state.context : null;
  const participants = context?.participants.filter(member => member.membership_status === 'member') ?? [];
  const pending = context?.participants.filter(member => member.membership_status === 'pending') ?? [];
  const unknown = context?.participants.filter(member => member.membership_status === 'unknown') ?? [];
  const syncedAt = context?.group.last_synced_at;
  const date = syncedAt ? new Date(syncedAt) : null;
  return (
    <WhatsAppInboxDialog isOpen onClose={onClose} title="Participantes do grupo" context="WhatsApp · Grupo"
      description={name} icon={Users} size="sm"
      footer={<Button variant="secondary" type="button" onClick={reload} disabled={state.status === 'loading'}>Recarregar lista</Button>}>
      {state.status === 'loading' ? <Text role="status">Carregando participantes...</Text> : null}
      {state.status === 'error' ? <Text role="alert">Não foi possível carregar os participantes. Recarregue a lista para tentar novamente.</Text> : null}
      {state.status === 'ready' && !context ? <Text>Os dados deste grupo ainda não foram sincronizados pelo WhatsApp.</Text> : null}
      {context ? (
        <div className="flex flex-col gap-3">
          <Text className="text-xs text-[var(--text-secondary)]">
            {date && !Number.isNaN(date.getTime())
              ? `Última sincronização: ${date.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`
              : 'Sincronização ainda não confirmada'}
          </Text>
          {context.group.description?.trim() ? <Text className="break-words text-sm">{context.group.description}</Text> : null}
          <Text className="font-semibold">{participants.length} {participants.length === 1 ? 'participante registrado' : 'participantes registrados'}</Text>
          {participants.length ? (
            <ul aria-label="Participantes registrados">
              {participants.map(member => <ParticipantRow key={member.external_participant_id} member={member} />)}
            </ul>
          ) : <Text className="text-sm text-[var(--text-secondary)]">Nenhum participante confirmado na lista sincronizada.</Text>}
          {pending.length ? <><Text className="font-semibold">Aguardando entrada</Text><ul aria-label="Participantes pendentes">{pending.map(member => <ParticipantRow key={member.external_participant_id} member={member} />)}</ul></> : null}
          {unknown.length ? <><Text className="font-semibold">Participação não confirmada</Text><ul aria-label="Participação não confirmada">{unknown.map(member => <ParticipantRow key={member.external_participant_id} member={member} />)}</ul></> : null}
        </div>
      ) : null}
    </WhatsAppInboxDialog>
  );
}

export function WhatsAppGroupParticipantsButton({ chatId, name }: { chatId: string; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Users className="kds-control-icon" aria-hidden="true" /> Participantes
      </Button>
      {open ? <GroupParticipantsDialog chatId={chatId} name={name} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
