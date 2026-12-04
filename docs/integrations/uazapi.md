# Uazapi no canal principal

A Uazapi usa o mesmo canal, conversas, histórico, filas e regras comerciais da Whapi Cloud e da Z-API. As migrations introduzem a opção sem mudar a seleção existente. A troca continua manual, em Configurações → Integrações → WhatsApp.

## Cobertura no CRM

| Recurso | Whapi Cloud | Z-API | Uazapi |
| --- | --- | --- | --- |
| Texto manual, MCP, campanhas, abordagem, reativação, atendimento autônomo, follow-up e agendamento | Transporte Whapi | Transporte Z-API | `/send/text` com despacho síncrono |
| Imagens, vídeo, documentos e PDFs, áudio e nota de voz | Adaptador existente | Adaptador existente, voz usa `waveform` | `/send/media`, nota de voz usa `ptt`. Legenda em imagem, vídeo e documento |
| Figurinhas e GIF | Histórico existente | Leitura e rotas de envio documentadas | Figurinhas no histórico e no transporte. GIF dedicado fica indisponível |
| Citação | ID Whapi | ID da própria instância, tipos permitidos | ID da própria instância em `replyid` |
| Reação e remoção de reação | Ações existentes | Ações e confirmação por evento | `/message/react`, confirmação por evento. Emoji vazio retira a reação |
| Editar texto, revogar, estrela | Ações existentes | Revogação, sem edição de saída ou estrela confirmada | `/message/edit` e `/message/delete`. Fixação na API tem outra semântica. Estrela indisponível |
| Encaminhar mensagem original | Disponível | Disponível | Indisponível. O campo `forward` em um novo envio marca o conteúdo como encaminhado |
| Cartões de contato e localização | Histórico existente | Histórico existente | Recebimento básico. Os endpoints de envio existem e o compositor não oferece essas ações |
| Listas, botões, enquetes e outras mensagens interativas | Histórico existente | Incluídas no catálogo Z-API | API oferece envio. Paridade da renderização e do envio pelo CRM está pendente |
| Entrega, leitura e reprodução | Eventos e consulta | Eventos de status | `messages_update`. Projeção de grupo avança com o participante mais adiantado |
| Mensagens próprias do aplicativo | Evento Whapi | Callback habilitado na instância | Evento `messages` para a conta conectada |
| Recuperação de mídia | Arquivo privado e consulta ao provedor | Arquivo privado e origens permitidas | Trabalho de arquivamento por ID via `/message/download`, origens permitidas e arquivo privado |
| Histórico e descoberta de conversas | Sincronização manual | Histórico previamente gravado no CRM | `/chat/find`, `/message/find`, lotes `history` e busca automática após reconexão |
| Grupos e participantes | Snapshots e eventos | Metadados de grupos conhecidos | Leitura de grupos conhecidos via `/group/info`. Eventos de alteração de membros ainda pendentes |
| Contatos | Agenda, cadastro, renomeação e validação | Agenda, cadastro e validação | Agenda paginada, cadastro e validação em `/chat/check`. Renomeação e foto remota pendentes |
| Presença de digitação e gravação | Consulta e assinatura | Evento de atividade recebido | Evento `presence` recebido. Envio de presença pelo CRM está pendente |
| Ligações na conversa individual do Inbox | Evento `calls.post` registra as etapas disponíveis | Sem registro de ligações | Evento `call` registra ligações feitas e recebidas, com resultado e duração quando informados |
| Arquivar, fixar conversa, marcar como lida e demais estados locais | Supabase | Supabase | Supabase |
| Saúde, QR, código e desconexão | Saúde no CRM, pareamento no provedor | Saúde no CRM, pareamento no provedor | Status, QR, código de pareamento e desconexão no CRM |

Os contratos estão descritos nas referências oficiais. [OpenAPI Uazapi 3.0.2](https://docs.uazapi.com/openapi-bundled.json), [guias consolidados](https://docs.uazapi.com/llms-full.txt), [histórico Uazapi](https://docs.uazapi.com/webhook/history), [recibos Uazapi](https://docs.uazapi.com/webhook/messages_update), [referência Whapi Cloud](https://whapi.readme.io/reference), [referência Z-API](https://developer.z-api.io/).

## Identidade, indisponibilidade e retomada

- Os UUIDs das conversas e mensagens existentes continuam válidos. O roteamento usa a identidade canônica do canal. JIDs de grupos ficam separados de telefones. Um LID só pode ser roteado pelo par explícito de remetente LID e PN no mesmo evento direto de entrada ou por evidência já cadastrada no CRM. Casos sem associação confirmada vão para revisão.
- O identificador da Uazapi é `uazapi:<instância>:<messageid>`. A mensagem já registrada por Z-API ou Uazapi pode ganhar um alias quando ID nativo, direção e conversa canônica coincidem. A migration preserva o registro e o identificador original. A API pública da Whapi fornece um ID opaco. Quando falta uma correspondência comprovada, as ocorrências continuam distintas. A troca Whapi → Uazapi ainda pode revelar mensagens em duplicidade no intervalo importado.
- Um callback de desconexão validado ou uma consulta sem confirmação de conexão abre a janela de indisponibilidade. Após reconectar com o mesmo número, o cron de enriquecimento importa as páginas disponíveis com reserva e checkpoint. Em caso de falha, tenta novamente com backoff. O conjunto de mensagens pode mudar enquanto a API pagina por deslocamento. A sobreposição de páginas reduz esse risco. O painel informa quando terminou a leitura do histórico disponível.
- O histórico disponível é o que a Uazapi tem em seu armazenamento e o que o aparelho entregou nos eventos `history`. Não há garantia de cobertura da janela. A recuperação automática atual não solicita `/message/history-sync` por âncora ao aparelho. Esse endpoint assíncrono tem paginação e conclusão próprias e fica pendente.
- Escritas de histórico registram `history_import` e não chamam o agendador de atendimento autônomo nem o processamento do webhook em tempo real. As regras existentes que evitam continuar um agendamento após uma resposta ainda podem observar mensagens importadas com data posterior ao início do agendamento.
- Enquanto a conexão está indisponível ou o CRM lê a janela, a reserva de despacho recusa novas operações e os workers evitam reivindicar novos trabalhos. A conferência usa o mesmo número do canal. Uma tentativa de envio com resultado incerto permanece vinculada à origem. Para a Uazapi, o ID da reserva segue em `track_id`; um eco autenticado da própria instância pode completar a tentativa.
- Eventos tardios da Uazapi podem atualizar recibos e conciliar operações daquela instância. Apenas um evento recente do provedor ativo pode iniciar atendimento. O primeiro registro de uma mensagem é decidido pela persistência atômica no banco.
- O Inbox recebe recibos pelo webhook e o reconciliador confere mensagens recentes da instância ativa pelo identificador exato em `/message/find`. A rotina usa as confirmações disponíveis para atualizar o estado progressivamente. Uma consulta sem confirmação preserva o último estado conhecido e não reenvia a mensagem.

## Configuração e implantação

1. Homologue em um projeto isolado com um número de teste. Antes da implantação, confira quais workers e funções do projeto enviam comunicações ou atendem requisições reais.
2. Aplique em ordem `20261128160000_add_uazapi_transport.sql`, `20261128161000_reconcile_whatsapp_message_aliases.sql` e `20261129015533_allow_whatsapp_provider_switch_with_crm_queues.sql`. Confira que o provedor e a revisão do canal continuam iguais. Gere os tipos Supabase com o comando do repositório após a mudança intencional do schema.
3. Cadastre como Edge Secrets `UAZAPI_BASE_URL` (origem HTTPS pública exata da instância), `UAZAPI_INSTANCE_ID` (ID opaco retornado por `GET /instance/status`), `UAZAPI_INSTANCE_TOKEN` e `UAZAPI_WEBHOOK_SECRET` (valor aleatório exclusivo com pelo menos 32 caracteres). Use `UAZAPI_MEDIA_ORIGINS` se a Uazapi retornar anexos em uma origem separada. Para anexos configurados como URL em fluxos ou agendamentos legados, cadastre também `UAZAPI_OUTBOUND_MEDIA_ORIGINS`. Informe origens HTTPS exatas, separadas por vírgula, e confirme o controle dos hosts. O CRM baixa o arquivo sem seguir redirecionamentos e envia os bytes à Uazapi. O token da instância tem a permissão exigida. Conserve os secrets dos provedores já configurados.
4. Publique as Edge Functions que carregam o código compartilhado. Inclua `comm-whatsapp-admin`, `comm-whatsapp-webhook`, `comm-whatsapp-send`, `comm-whatsapp-retry-message`, `comm-whatsapp-react`, `comm-whatsapp-manage-message`, `comm-whatsapp-contacts`, `comm-whatsapp-presence`, `comm-whatsapp-resolve-lids`, `comm-whatsapp-sync-chat`, `comm-whatsapp-sync-all-chats`, `comm-whatsapp-sync-group-metadata`, `comm-whatsapp-refresh-message-status`, `comm-whatsapp-enrichment-worker`, `comm-whatsapp-media`, `comm-whatsapp-transcribe`, `comm-whatsapp-campaign-worker`, `comm-whatsapp-provider-operations`, `process-scheduled-messages` e `leads-api` e `ai-autonomous-reply-worker`. Se publicar seletivamente, inclua qualquer outro consumidor dos contratos compartilhados que precise dos aliases e dos estados de recuperação.
5. Publique o frontend. No painel Uazapi, configure o endereço de webhook apresentado pelo CRM e acrescente `secret` como parâmetro. Inscreva `connection`, `messages`, `messages_update`, `history` e `presence`. Para registrar ligações, aplique também a migration `20261204212005_record_whatsapp_call_events.sql` antes de publicar `comm-whatsapp-webhook` e acrescente `call` à assinatura existente. Na Whapi Cloud, habilite `calls.post` na configuração do canal. Desabilite sufixos por evento/tipo na Uazapi e mantenha os eventos de mensagens próprias. Não compartilhe a URL completa ou payloads brutos, pois contêm credenciais. [Chamadas na Uazapi](https://docs.uazapi.com/webhook/call) · [Chamadas na Whapi Cloud](https://support.whapi.cloud/help-desk/receiving/webhooks/incoming-webhooks-format/other/calls)
6. Selecione Uazapi, teste a conexão e confira o mesmo número. Gere QR ou código de pareamento se necessário. Confirme um callback autenticado no CRM. A ativação também consulta a configuração efetiva do webhook na Uazapi. Confira os envios em andamento e as tentativas sem confirmação antes de ativar. As filas ficam no CRM e escolhem o provedor ativo no momento do despacho. Para trocar com tentativas anteriores sem confirmação, confirme que elas devem permanecer retidas para revisão.

## Homologação com a instância

1. Referencie uma conversa já conhecida antes da troca e confirme o mesmo UUID e os vínculos com lead. Inclua um grupo, um número brasileiro e um contato com LID. Para pares sem evidência, confira o registro de revisão.
2. Envie texto, citação, imagem, documento, vídeo, áudio gravado e figurinha em contatos de teste. Confira o envio direto no aplicativo, recibos fora de ordem, reações, edição, revogação, reenvio após falha confirmada e transcrição após arquivamento.
3. Em filas isoladas, valide MCP, Inbox móvel e desktop, primeiro contato, reativação, campanha escalonada, agendamento, sequência e atendimento autônomo. Confira opt-out, limite global, prioridades, cadência e atendimento humano.
4. Interrompa a conexão durante um envio, compare o ID com o dispositivo e confirme que o CRM retém a tentativa sem confirmação. Verifique o eco tardio e a ausência de reenvio pelo outro provedor.
5. Durante a desconexão, troque mensagens nos aparelhos de teste. Após reconectar, compare no CRM as duas direções, horários e anexos. Verifique a retomada do checkpoint após interromper uma página e compare com a retenção real da instância. Confirme que a importação, por si só, não inicia atendimento.
6. Repita a verificação de conexão e um fluxo autorizado nas duas integrações anteriores.

## Retorno operacional

Confirme o mesmo número e os webhooks do provedor anterior. Revise os envios em andamento e as tentativas sem confirmação antes de reativá-lo pelo CRM. Mantenha os webhooks de origem para que recibos tardios possam conciliar tentativas já aceitas. Preserve as migrations aditivas, os aliases, os anexos e as filas. Se também precisar voltar versões de código, primeiro retire a Uazapi da seleção ativa e confira se a versão anterior ainda lê os históricos que dependem dos namespaces novos. Preservar o código de leitura dos novos anexos facilita a investigação após a troca.
