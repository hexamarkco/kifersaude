import { Suspense, useState, useEffect, useMemo, useCallback, type ComponentType } from 'react';
import { Helmet } from 'react-helmet';
import { useNavigate, useLocation, Outlet } from 'react-router-dom';
import type { Lead } from '../features/leads';
import Layout from '../components/Layout';
import NotificationToast from '../components/NotificationToast';
import LeadNotificationToast from '../components/LeadNotificationToast';
import WhatsAppInboxNotificationToast from '../components/WhatsAppInboxNotificationToast';
import { browserNotificationService, type BrowserNotificationPermission } from '../lib/browserNotificationService';
import {
  notificationService,
  type InboxMessageNotification,
  type NotificationReminder,
} from '../lib/notificationService';
import { audioService } from '../lib/audioService';
import { crmTabPresenceService } from '../lib/crmTabPresence';
import { useAuth } from '../contexts/AuthContext';
import { useConfig } from '../contexts/ConfigContext';
import {
  Alert,
  AppLoadingScreen,
  AutomationFlowsSkeleton,
  BlogTabSkeletonList,
  Button,
  CommissionCalendarSkeleton,
  ContractsPageSkeleton,
  DashboardPageSkeleton,
  LeadsPageSkeleton,
  LoadingState,
  RecordFieldsSkeleton,
  RecordListSkeleton,
  RemindersPageSkeleton,
  WhatsAppPageSkeleton,
} from '../design-system';
import { RefreshCw } from 'lucide-react';
import type { TabNavigationOptions } from '../types/navigation';
import { getConfigAreaForTab, hasConfigAreaAccess } from '../features/config';

const workspaceRouteSkeletons: Record<string, ComponentType> = {
  agenda: RemindersPageSkeleton,
  automacoes: AutomationFlowsSkeleton,
  blog: BlogTabSkeletonList,
  comissoes: CommissionCalendarSkeleton,
  config: RecordFieldsSkeleton,
  contratos: ContractsPageSkeleton,
  dashboard: DashboardPageSkeleton,
  disparos: RecordListSkeleton,
  inbox: WhatsAppPageSkeleton,
  leads: LeadsPageSkeleton,
};

function WorkspaceRouteLoading({ pathname }: { pathname: string }) {
  if (pathname.startsWith('/painel/inbox/agendamentos')) {
    return <LoadingState label="Carregando agendamentos" placeholder={<RecordListSkeleton />} />;
  }
  const route = pathname === '/chat' ? 'inbox' : pathname.split('/')[2];
  const Placeholder = workspaceRouteSkeletons[route];
  return <LoadingState label="Carregando seção do painel" placeholder={Placeholder && <Placeholder />} className={route === 'inbox' ? 'kds-workspace-inbox-loading' : undefined} />;
}

const ROUTE_TAB_MAP: Record<string, string> = {
  'dashboard': 'dashboard',
  'leads': 'leads',
  'api': 'leads',
  'contratos': 'contracts',
  'comissoes': 'financeiro-comissoes',
  'agenda': 'agenda',
  'inbox': 'whatsapp-inbox',
  'disparos': 'whatsapp-campaigns',
  'tarefas': 'agenda',
  'lembretes': 'agenda',
  'blog': 'blog',
  'config': 'config',
  'automacoes': 'automation-hub',
  'chat': 'automation-hub',
};

const TAB_ROUTE_MAP: Record<string, string> = {
  'dashboard': 'dashboard',
  'leads': 'leads',
  'contracts': 'contratos',
  'financeiro-comissoes': 'comissoes',
  'agenda': 'agenda',
  'whatsapp-inbox': 'inbox',
  'whatsapp-campaigns': 'disparos',
  'blog': 'blog',
  'config': 'config',
  'automation-hub': 'automacoes',
};

const CREATE_ROUTE_MODULES: Record<string, string> = {
  '/painel/leads': 'leads',
  '/painel/contratos': 'contracts',
  '/painel/agenda': 'agenda',
  '/painel/inbox': 'whatsapp-inbox',
};

export default function PainelWrapper() {
  const { isObserver, role } = useAuth();
  const {
    leadOrigins,
    loading: configLoading,
    loadError: configLoadError,
    retryLoad: retryConfigLoad,
    getRoleModulePermission,
  } = useConfig();
  const navigate = useNavigate();
  const location = useLocation();
  const workspaceParams = new URLSearchParams(location.search);
  const workspaceSearch = workspaceParams.get('busca') || undefined;
  const createModule = CREATE_ROUTE_MODULES[location.pathname];
  const createPermission = createModule ? getRoleModulePermission(role, createModule) : null;
  const createRequested = workspaceParams.get('criar') === '1' && Boolean(createPermission?.can_view && createPermission.can_edit);
  const consumeCreateRequest = useCallback(() => {
    const remaining = new URLSearchParams(location.search);
    remaining.delete('criar');
    navigate({ pathname: location.pathname, search: remaining.toString() }, { replace: true });
  }, [location.pathname, location.search, navigate]);
  const [unreadReminders, setUnreadReminders] = useState(0);
  const [unreadInboxChats, setUnreadInboxChats] = useState(0);
  const [leadToConvert, setLeadToConvert] = useState<Lead | null>(null);
  const [activeNotifications, setActiveNotifications] = useState<NotificationReminder[]>([]);
  const [activeLeadNotifications, setActiveLeadNotifications] = useState<Lead[]>([]);
  const [activeInboxNotifications, setActiveInboxNotifications] = useState<InboxMessageNotification[]>([]);
  const [browserNotificationPermission, setBrowserNotificationPermission] = useState<BrowserNotificationPermission>(() => (
    browserNotificationService.getPermission()
  ));
  const [newLeadsCount, setNewLeadsCount] = useState(0);
  const [leadStatusFilter, setLeadStatusFilter] = useState<string[] | undefined>();
  const [leadIdFilter, setLeadIdFilter] = useState<string | undefined>();
  const [contractOperadoraFilter, setContractOperadoraFilter] = useState<string | undefined>();
  const hasActiveNotification = activeNotifications.length > 0;

  const validTabIds = useMemo(() => {
    const entries: Array<[string, boolean]> = [
      ['dashboard', getRoleModulePermission(role, 'dashboard').can_view],
      ['leads', getRoleModulePermission(role, 'leads').can_view],
      ['contracts', getRoleModulePermission(role, 'contracts').can_view],
      ['financeiro-comissoes', getRoleModulePermission(role, 'financeiro-comissoes').can_view],
      ['agenda', getRoleModulePermission(role, 'agenda').can_view],
      ['whatsapp-inbox', getRoleModulePermission(role, 'whatsapp-inbox').can_view],
      ['whatsapp-campaigns', getRoleModulePermission(role, 'whatsapp-campaigns').can_view],
      ['blog', getRoleModulePermission(role, 'blog').can_view],
      [
        'config',
        hasConfigAreaAccess(role, getRoleModulePermission, 'settings'),
      ],
      ['automation-hub', hasConfigAreaAccess(role, getRoleModulePermission, 'automation')],
    ];

    return new Set(entries.filter(([, allowed]) => allowed).map(([tabId]) => tabId));
  }, [getRoleModulePermission, role]);

  const requestedTab = useMemo(() => {
    const pathParts = location.pathname.split('/').filter(Boolean);
    const route = location.pathname === '/chat' ? 'chat' : pathParts[1] || 'dashboard';
    if (route === 'config' || route === 'automacoes') {
      const area = getConfigAreaForTab(new URLSearchParams(location.search).get('tab'));
      if (area) return area === 'automation' ? 'automation-hub' : 'config';
    }
    return ROUTE_TAB_MAP[route] || 'dashboard';
  }, [location.pathname, location.search]);

  const activeTab = useMemo(() => {
    if (location.pathname === '/chat') return 'automation-hub';
    return validTabIds.has(requestedTab) ? requestedTab : (Array.from(validTabIds)[0] ?? 'dashboard');
  }, [location.pathname, requestedTab, validTabIds]);

  const restrictedOriginNamesForObservers = useMemo(
    () => leadOrigins.filter((origin) => origin.visivel_para_observadores === false).map((origin) => origin.nome),
    [leadOrigins],
  );

  const isOriginVisibleToObserver = useCallback(
    (originName: string | null | undefined) => {
      if (!originName) {
        return true;
      }
      return !restrictedOriginNamesForObservers.includes(originName);
    },
    [restrictedOriginNamesForObservers],
  );

  useEffect(() => {
    const stopCrmTabPresence = crmTabPresenceService.start();
    const unsubscribeUnreadCount = notificationService.subscribeToUnreadCount(setUnreadReminders);
    const unsubscribeInboxUnreadCount = notificationService.subscribeToInboxUnreadCount(setUnreadInboxChats);
    notificationService.start(30000);

    const unsubscribe = notificationService.subscribe((reminder) => {
      setActiveNotifications((prev) => [...prev, reminder]);
      audioService.playNotificationSound();
    });

    const unsubscribeInboxMessages = notificationService.subscribeToInboxMessages((notification) => {
      setActiveInboxNotifications((prev) => [...prev, notification]);
      audioService.playNotificationSound();
      if (document.visibilityState === 'hidden' && !crmTabPresenceService.hasActiveTab()) {
        browserNotificationService.show({
          title: `WhatsApp: ${notification.displayName}`,
          body: notification.messagePreview,
          onClick: () => navigate(`/painel/inbox?chatId=${encodeURIComponent(notification.chatId)}`),
        });
      }
    });

    return () => {
      stopCrmTabPresence();
      notificationService.stop();
      unsubscribe();
      unsubscribeInboxMessages();
      unsubscribeUnreadCount();
      unsubscribeInboxUnreadCount();
    };
  }, [navigate]);

  useEffect(() => {
    if (location.pathname === '/chat') return;
    if (configLoading) {
      return;
    }

    const unsubscribeLeads = notificationService.subscribeToLeads((lead) => {
      if (isObserver && !isOriginVisibleToObserver(lead.origem)) {
        return;
      }

      setActiveLeadNotifications((prev) => [...prev, lead]);
      setNewLeadsCount((prev) => prev + 1);
      audioService.playNotificationSound();
    });

    return () => {
      unsubscribeLeads();
    };
  }, [configLoading, isObserver, isOriginVisibleToObserver, location.pathname]);

  useEffect(() => {
    if (configLoading) {
      return;
    }

    if (validTabIds.has(requestedTab)) {
      return;
    }

    const fallbackTab = Array.from(validTabIds)[0];
    const fallbackRoute = fallbackTab ? TAB_ROUTE_MAP[fallbackTab] : 'dashboard';
    navigate(`/painel/${fallbackRoute}`, { replace: true });
  }, [configLoading, location.pathname, requestedTab, navigate, validTabIds]);

  const handleCloseNotification = (reminder: NotificationReminder) => {
    setActiveNotifications((prev) => prev.filter((item) => item !== reminder));
  };

  const handleViewReminders = () => {
    handleTabChange('agenda');
  };

  const handleTabChange = (tab: string, options?: TabNavigationOptions) => {
    if (!validTabIds.has(tab)) {
      return;
    }

    const route = TAB_ROUTE_MAP[tab];
    if (route) {
      navigate({ pathname: `/painel/${route}`, search: options?.search ? new URLSearchParams({ busca: options.search }).toString() : '' });
    }

    if (tab === 'agenda') {
      setActiveNotifications([]);
    }
    if (tab === 'leads') {
      setNewLeadsCount(0);
      setLeadStatusFilter(options?.leadsStatusFilter);
      setLeadIdFilter(options?.leadIdFilter);
    } else if (options?.leadsStatusFilter === undefined) {
      setLeadStatusFilter(undefined);
      setLeadIdFilter(undefined);
    }

    if (tab === 'contracts') {
      setContractOperadoraFilter(options?.contractOperadoraFilter);
    } else if (options?.contractOperadoraFilter === undefined) {
      setContractOperadoraFilter(undefined);
    }
  };

  const handleCloseLeadNotification = (lead: Lead) => {
    setActiveLeadNotifications((prev) => prev.filter((item) => item !== lead));
  };

  const handleCloseInboxNotification = (notification: InboxMessageNotification) => {
    setActiveInboxNotifications((prev) => prev.filter((item) => item !== notification));
  };

  const handleViewLead = () => {
    handleTabChange('leads');
    setActiveLeadNotifications([]);
  };

  const handleViewInboxChat = (notification: InboxMessageNotification) => {
    setActiveInboxNotifications([]);
    navigate(`/painel/inbox?chatId=${encodeURIComponent(notification.chatId)}`);
  };

  const handleEnableBrowserNotifications = useCallback(async () => {
    const permission = await browserNotificationService.requestPermission();
    setBrowserNotificationPermission(permission);
  }, []);

  if (configLoading) {
    return <AppLoadingScreen />;
  }

  if (configLoadError) {
    return (
      <div className="flex min-h-dvh items-center justify-center p-6">
        <Alert
          tone="danger"
          title="Não foi possível carregar as configurações do sistema."
          action={
            <Button variant="secondary" size="sm" onClick={retryConfigLoad}>
              <RefreshCw className="kds-control-icon" />
              <span>Tentar novamente</span>
            </Button>
          }
        >
          Verifique sua conexão ou sessão e tente novamente. Seus dados não foram apagados.
        </Alert>
      </div>
    );
  }

  return (
    <>
      <Helmet>
        <title>KS Workspace</title>
      </Helmet>
      <Layout
        activeTab={activeTab}
        headerTitle={location.pathname === '/chat' ? 'Chat e testes de IA' : undefined}
        onTabChange={handleTabChange}
        unreadReminders={unreadReminders}
        unreadInboxChats={unreadInboxChats}
        hasActiveNotification={hasActiveNotification}
        newLeadsCount={newLeadsCount}
        useFullBleedContent={activeTab === 'whatsapp-inbox' && /^\/painel\/inbox\/?$/i.test(location.pathname)}
      >
        <Suspense fallback={<WorkspaceRouteLoading pathname={location.pathname} />}>
        <Outlet context={{
          activeTab, 
          handleTabChange, 
          leadToConvert, 
          onConvertComplete: () => setLeadToConvert(null),
          setLeadToConvert,
          leadStatusFilter,
          leadIdFilter: activeTab === 'leads' ? workspaceSearch ?? leadIdFilter : leadIdFilter,
          contractOperadoraFilter,
          contractSearch: activeTab === 'contracts' ? workspaceSearch : undefined,
          createRequested,
          consumeCreateRequest,
        }} />
        </Suspense>
      </Layout>

      {activeNotifications.map((reminder) => (
        <NotificationToast
          key={reminder.id}
          reminder={reminder}
          onClose={() => handleCloseNotification(reminder)}
          onViewReminders={handleViewReminders}
        />
      ))}

      {activeLeadNotifications.map((lead) => (
        <LeadNotificationToast
          key={lead.id}
          lead={lead}
          onClose={() => handleCloseLeadNotification(lead)}
          onViewLead={handleViewLead}
        />
      ))}

      {activeInboxNotifications.map((notification) => (
        <WhatsAppInboxNotificationToast
          key={`${notification.chatId}-${notification.messageAt ?? notification.messagePreview}`}
          notification={notification}
          browserNotificationPermission={browserNotificationPermission}
          onClose={() => handleCloseInboxNotification(notification)}
          onViewChat={() => handleViewInboxChat(notification)}
          onEnableBrowserNotifications={handleEnableBrowserNotifications}
        />
      ))}
    </>
  );
}
