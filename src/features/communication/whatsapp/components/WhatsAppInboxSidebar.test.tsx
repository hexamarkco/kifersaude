import assert from 'node:assert/strict';
import { act, createRef, useState, type ComponentProps } from 'react';
import { test } from 'vitest';
import { render } from '../../../../testing-library/react';
import { WhatsAppInboxSidebar } from './WhatsAppInboxSidebar';

const noop = () => undefined;
const sidebarProps = {
  leadStatuses: [], archivedSectionOpen: false, archivedChatsCount: 0,
  archivedChatsLoading: false, archivedChatsLoadingMore: false, archivedChatsHasMore: false,
  onSwitchArchivedSection: noop, onLoadMoreArchivedChats: noop, onOpenAgenda: noop,
  onOpenScheduledMessages: noop, onOpenDashboard: noop, onStartChat: noop, canViewAgenda: true,
  allScheduledMessagesPanelOpen: false, searchDraft: '', onSearchDraftChange: noop,
  hasActiveChatFilters: false, activeChatFiltersCount: 0, onClearFilters: noop,
  unreadOnly: false, onShowUnread: noop,
  chatRefreshError: null, chatLoadError: false, loading: false, onRetryChatLoad: noop,
  sidebarChats: [], filteredMessageSearchResults: [], search: '', searchingChats: false,
  searchingMessages: false, chatSearchError: null, messageSearchError: null, onRetrySearch: noop,
  selectedChatId: null, connectedUserName: null, composerDraftsByChatId: {},
  favoritedLeadIds: new Set<string>(), onSelectChat: noop, onSelectMessageSearchResult: noop,
  openChatMenuChatId: null, updatingChatStateId: null, onToggleChatMenu: noop,
  onOpenChatMenuFromContext: noop, chatMenuTriggerRefs: { current: {} },
} satisfies Omit<ComponentProps<typeof WhatsAppInboxSidebar>, 'advancedFiltersOpen' | 'advancedFiltersTriggerRef' | 'onToggleAdvancedFilters'>;

test('filters trigger registers its positioning anchor and exposes the open state', () => {
  const triggerRef = createRef<HTMLButtonElement>();
  function Harness() {
    const [open, setOpen] = useState(false);
    return <WhatsAppInboxSidebar {...sidebarProps} advancedFiltersOpen={open}
      advancedFiltersTriggerRef={triggerRef}
      onToggleAdvancedFilters={() => setOpen(current => !current)} />;
  }
  const view = render(<Harness />);
  try {
    const button = view.container.querySelector<HTMLButtonElement>('button[aria-label="Filtrar conversas"]');
    assert.ok(button);
    assert.ok(button.classList.contains('kds-icon-button'));
    assert.equal(button.textContent?.trim(), '');
    assert.equal(button.title, 'Filtrar conversas');
    assert.equal(triggerRef.current, button);
    assert.equal(button.getAttribute('aria-haspopup'), 'dialog');
    act(() => button.click());
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    act(() => button.click());
    assert.equal(button.getAttribute('aria-expanded'), 'false');
  } finally { view.unmount(); }
  assert.equal(triggerRef.current, null);
});

test('an unavailable conversation leaves the list visible and can be dismissed', () => {
  let returned = false;
  const view = render(<WhatsAppInboxSidebar {...sidebarProps}
    advancedFiltersOpen={false}
    advancedFiltersTriggerRef={createRef<HTMLButtonElement>()}
    onToggleAdvancedFilters={noop}
    unresolvedConversation={{ loading: false, onReturnToList: () => { returned = true; } }} />);
  try {
    const sidebar = view.container.querySelector('.whatsapp-inbox-sidebar');
    assert.ok(sidebar);
    assert.equal(sidebar.classList.contains('has-selection'), false);
    const status = Array.from(sidebar.querySelectorAll('[role="status"]')).find(
      (element) => element.textContent?.includes('Não foi possível abrir esta conversa'),
    );
    assert.ok(status);
    const button = status.querySelector('button');
    assert.ok(button);
    act(() => button.click());
    assert.equal(returned, true);
  } finally {
    view.unmount();
  }
});
