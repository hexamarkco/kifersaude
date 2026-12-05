import { useState } from 'react';
import { Outlet } from 'react-router-dom';

import { InboxComposerDraftContext } from '../../features/communication/whatsapp/hooks/inboxComposerDraftContext';

export default function WhatsAppInboxWorkspace() {
  const drafts = useState<Record<string, string>>({});

  return <InboxComposerDraftContext.Provider value={drafts}><Outlet /></InboxComposerDraftContext.Provider>;
}
