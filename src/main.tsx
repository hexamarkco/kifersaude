import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import { ConfigProvider } from './contexts/ConfigContext';
import AppErrorBoundary from './components/AppErrorBoundary';
import ToastViewport from './components/ui/ToastViewport';
import NoIndex from './components/seo/NoIndex';
import { VercelSpeedInsights } from './app/VercelSpeedInsights';
import { AppLoadingBoundary } from './design-system';
import WhatsAppInboxWorkspace from './pages/routes/WhatsAppInboxWorkspace';
import {
  AiSandboxChatWrapper,
  ApiDocsWrapper,
  BlogTab,
  ConfigPage,
  ContractsManagerWrapper,
  DashboardWrapper,
  DesignSystemShowcase,
  FinanceiroAgendaTab,
  FinanceiroComissoesTab,
  FormPage,
  HomePage,
  LandingPage,
  PlansPage,
  AboutPage,
  FaqPage,
  QuotePage,
  PrivacyPolicyPage,
  PublicBlogScreen,
  LeadsManagerWrapper,
  LinksPage,
  LoginPage,
  OperatorLandingWrapper,
  PainelWrapper,
  ProtectedRoute,
  RouteLoading,
  WhatsAppCampaignsWrapper,
  WhatsAppCampaignDetailWrapper,
  WhatsAppInboxWrapper,
  WhatsAppScheduledMessagesRoute,
} from './routes/lazyRouteComponents';
import './index.css';

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then(function (registrations) {
    for (const registration of registrations) {
      registration.unregister();
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <BrowserRouter>
        <AppLoadingBoundary>
        <Routes>
          <Route path="/politica-de-privacidade" element={<Suspense fallback={<RouteLoading />}><PrivacyPolicyPage /></Suspense>} />
          <Route path="*" element={
        <AuthProvider>
          <VercelSpeedInsights />
          <Suspense fallback={<RouteLoading />}>
            <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/blog" element={<PublicBlogScreen />} />
            <Route path="/blog/:slug" element={<PublicBlogScreen />} />
            <Route path="/planos" element={<PlansPage />} />
            <Route path="/sobre" element={<AboutPage />} />
            <Route path="/duvidas" element={<FaqPage />} />
            <Route path="/cotacao" element={<QuotePage />} />
            <Route path="/planos/:slug/:variant" element={<OperatorLandingWrapper />} />
            <Route path="/planos/:slug" element={<OperatorLandingWrapper />} />
            <Route path="/lp" element={<LandingPage />} />
            <Route path="/lp/*" element={<Navigate to="/lp" replace />} />
            <Route path="/operadoras" element={<Navigate to="/planos#operadoras" replace />} />
            <Route path="/como-funciona" element={<Navigate to="/sobre#como-funciona" replace />} />
            <Route path="/depoimentos" element={<Navigate to="/" replace />} />
            <Route path="/faq" element={<Navigate to="/duvidas" replace />} />
            <Route path="/planos/*" element={<Navigate to="/planos" replace />} />
            <Route path="/login" element={<NoIndex><LoginPage /></NoIndex>} />
            <Route path="/links" element={<LinksPage />} />
            <Route path="/forms/:slug" element={<FormPage />} />
            <Route path="/design-system" element={<NoIndex><DesignSystemShowcase /></NoIndex>} />
            <Route
              path="/chat"
              element={
                <NoIndex><ProtectedRoute><ConfigProvider><PainelWrapper /></ConfigProvider></ProtectedRoute></NoIndex>
              }
            >
              <Route index element={<AiSandboxChatWrapper />} />
            </Route>
            <Route
              path="/painel"
              element={
                <NoIndex><ProtectedRoute><ConfigProvider><PainelWrapper /></ConfigProvider></ProtectedRoute></NoIndex>
              }
            >
              <Route index element={<Navigate to="/painel/dashboard" replace />} />
              <Route path="dashboard" element={<DashboardWrapper />} />
              <Route path="leads" element={<LeadsManagerWrapper />} />
              <Route path="api" element={<ApiDocsWrapper />} />
              <Route path="contratos" element={<ContractsManagerWrapper />} />
              <Route path="comissoes" element={<FinanceiroComissoesTab />} />
              <Route path="agenda" element={<FinanceiroAgendaTab />} />
              <Route path="inbox" element={<WhatsAppInboxWorkspace />}>
                <Route index element={<WhatsAppInboxWrapper />} />
                <Route path="agendamentos" element={<WhatsAppScheduledMessagesRoute />} />
              </Route>
              <Route path="disparos" element={<WhatsAppCampaignsWrapper />} />
              <Route path="disparos/:campaignId" element={<WhatsAppCampaignDetailWrapper />} />
              <Route path="tarefas" element={<Navigate to="/painel/agenda" replace />} />
              <Route path="lembretes" element={<Navigate to="/painel/agenda" replace />} />
              <Route path="blog" element={<BlogTab />} />
              <Route path="config" element={<ConfigPage />} />
              <Route path="automacoes" element={<ConfigPage area="automation" />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
          <ToastViewport />
        </AuthProvider>
          } />
        </Routes>
        </AppLoadingBoundary>
      </BrowserRouter>
    </AppErrorBoundary>
  </StrictMode>,
);
