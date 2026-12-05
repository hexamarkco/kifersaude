# Invariantes de domínio

Este arquivo registra regras que não são evidentes pela estrutura de pastas. Alterações nessas áreas exigem testes de caracterização e revisão do frontend, Edge Functions, RPCs e triggers envolvidos.

## Automações de leads

- Renomear `lead_status_config.nome` preserva a identidade UUID: aliases privados atualizam referências operacionais em fluxos, grafos, condições, ações, campanhas e jobs pendentes. Gravações com nomes anteriores são canonicalizadas; mensagens e histórico permanecem literais. Um alias não pode ser reutilizado para outro status. A troca apenas do rótulo de um lead com o mesmo `status_id` não dispara `status_changed`.

- Execução é sequencial: somente a primeira etapa é criada inicialmente; a seguinte nasce após a conclusão real da anterior e respeita delay/janela.
- Mensagem outbound produzida por um fluxo de inatividade não abre outro enrollment do mesmo fluxo. As etapas permanecem no enrollment atual; inbound do cliente, saída do status de gatilho ou cancelamento explícito encerram a régua.
- Os fluxos de inatividade de `Contato Inicial` e `Atendimento` finalizam em `Reativação` após a última etapa sem resposta; esse status tira o lead dos gatilhos e encerra novas inscrições da mesma régua.
- Uma conclusão sem resposta é terminal enquanto não houver uma resposta visível posterior à última mensagem do fluxo.
- `finalStatus` é aplicado somente após a conclusão da última etapa e não substitui um status que mudou durante a execução.
- A primeira etapa de inatividade ancora em `inactivity_started_at + triggerDurationHours`. Spread determinístico vale para backlog real e excesso de cap, nunca para a abordagem `lead_created`.
- `step.messages[]` representa um pacote ordenado de mensagens na mesma etapa. Não existe modo `together`.
- `step.messageVariations[]` contém versões alternativas completas desse pacote. Uma execução escolhe apenas uma versão (incluindo a principal), distribuída pelo UUID do job, e grava seu ID e mensagens em `action_payload.selected_message_variation` antes de gerar IA ou enviar. Retries reutilizam o snapshot mesmo após editar/remover versões; etapas sem variações preservam o envio sequencial existente.
- Cada item de `step.messages[]` é Template, Custom ou IA. A instrução IA é obrigatória, gera exatamente um texto no worker antes do primeiro envio e o resultado fica em `action_payload.ai_generated_messages` para retries determinísticos. Falha de geração invalida o job e cancela as próximas etapas sem fallback textual.
- `settings.autoSend=false` pausa globalmente; cada fluxo também possui `ativo`. Jobs pendentes de fluxo inativo viram `skipped`, sem envio.
- `leads.skip_automation` é persistente e deve ser respeitado pelo trigger, cron, `leads-api`, engine e scripts de distribuição.
- Arquivamento de chat ou lead não exclui um lead dos fluxos. A tabela `leads` não possui coluna `ativo`.
- Inatividade só continua quando a última atividade comercial relevante aguarda o cliente. Uma resposta inbound real/visível após a primeira outbound cancela o ciclo de forma sticky; eventos técnicos invisíveis não contam.
- Cancelamento por inbound atinge apenas fluxos `inactivity_duration`, nunca etapas administrativas da abordagem.
- O backlog de `lead_created` cobre leads recentes sem qualquer job e reutiliza a mesma engine do trigger original.
- `automation_run_log` registra crons; `automation_flows_health()` é a RPC de diagnóstico; `npm run verify:automations` é o smoke test pós-deploy.

## Campanhas WhatsApp

- A cota diária é por destinatário distinto que iniciou a campanha: `daily_send_limit=30` admite até 30 pessoas em qualquer janela móvel de 24 h; os despachos físicos do mesmo destinatário, retries e retomadas não consomem outra vaga. `comm_whatsapp_campaign_admissions` mantém a reserva idempotente mesmo após falha parcial ou limpeza de alvos recorrentes.
- `contact_interval_minutes` define o intervalo mínimo entre novos contatos. Quando fica nulo, o público elegível (limitado por `daily_send_limit`, se configurado) é distribuído pela janela diária, com mínimo de 1 minuto compatível com o ciclo do worker. A cota móvel de 24 horas continua sendo um teto independente. Duas campanhas no mesmo sender somam suas taxas e usam lock transacional por canal, com admissão round-robin e sem catch-up em rajadas.
- O intervalo entre balões é informado em segundos inteiros na UI e em `inter_message_interval_seconds` no MCP. O banco mantém `inter_message_interval_minutes` como minutos decimais por compatibilidade: 10 segundos são 10/60 minutos; valores antigos preservam sua duração. Zero mantém o padrão de cerca de 3 segundos. Esperas positivas menores que 60 segundos são executadas dentro do mesmo estágio, com até 60 segundos de espera acumulada por execução; o restante é retomado pelo agendamento. Esperas a partir de 60 segundos usam o agendamento, com resolução de um minuto. Toda espera positiva permite parar por resposta e mantém as verificações de pausa, janela e elegibilidade.
- A cota e a cadência valem para novos destinatários. Follow-ups de alvos já admitidos continuam sem consumir vagas novas; cada mensagem física do burst continua tendo seu próprio despacho idempotente.
- A ativação de campanhas não exige revisão humana da campanha nem política comercial `allowed` ou evidência por contato. Contatos com opt-out explícito ou bloqueio global/comercial são excluídos individualmente; números inválidos também não entram na fila. Um endpoint admitido em outra campanha nas últimas 24 h é tratado como duplicado e excluído.
- A primeira mensagem pode associar mídia do bucket `whatsapp-campaign-media`; texto vira legenda do mesmo balão. Mídia não gera mensagem adicional. As campanhas Amil de outubro/2026 indicadas exigem imagem no primeiro passo antes da ativação.
- `stop_on_reply` registra a resposta, mas não interrompe mensagens do mesmo estágio com delay zero; a parada ocorre antes da próxima espera real.
- Opt-out explícito ou bloqueio entre mensagens cancela o restante do burst imediatamente; resposta comum dentro do mesmo estágio mantém a semântica existente. Pausa, cancelamento, janela e elegibilidade são revalidados a cada passo e novamente antes do provedor.
- Eventos inbound sem preview visível não contam como resposta. Worker e RPC devem compartilhar essa semântica.
- Classificação de permissão de contato e compatibilidade com intents antigas vive em `_shared/campaign-intent-classification.ts`; testes devem importar esse módulo.

## Oportunidades comerciais

- `leads` representa contatos/pessoas e não um ciclo de venda único. O mesmo lead pode participar de oportunidades ativas distintas (por exemplo, nova contratação e renovação); a associação ativa é única somente dentro de cada oportunidade.
- Cada oportunidade tem no máximo um contato principal, que deve ser membro ativo. Retirar um lead encerra o vínculo com `removed_at` e preserva o histórico; arquivar a oportunidade também é não destrutivo.
- A seção “Negociações em conjunto”, na ficha do lead e na Inbox, usa essas mesmas oportunidades por meio da função `lead-opportunities`, restrita à sessão de administrador verificada. O ator vem da sessão e as alterações reutilizam as RPCs com auditoria e `expected_updated_at`. A criação mantém a mesma chave de idempotência ao repetir um rascunho após falha de resposta.
- Vincular pessoas ou definir o contato principal não altera os status individuais, contratos, lembretes nem as permissões de contato. O contrato continua no cadastro em que foi registrado; a etapa da negociação é independente da etapa de cada lead.
- Alterações via MCP passam pelas RPCs `mcp_*_opportunity`, que verificam novamente o papel admin em `user_profiles`, usam `expected_updated_at` em mutações e registram auditoria sem copiar notas ou dados de contato.
- Os status da oportunidade são `open`, `qualified`, `proposal`, `won` e `lost`; `archived` é um estado separado para manter a etapa comercial original.
- O auditor de follow-up agrupa datas no fuso `America/Sao_Paulo`; ele apenas sinaliza lembretes/mensagens equivalentes entre membros, retornos coincidentes e mensagens dirigidas a não principais sem justificativa registrada. Não altera agenda automaticamente e marca cobertura parcial quando RPCs truncam membros/oportunidades.

## Avaliação comercial dos leads da Meta

- A avaliação `all-modalities-v2` distingue pessoa física, pessoa jurídica e coletivo por adesão. A qualificação exige modalidade explícita, elegibilidade do produto confirmada, ao menos uma pessoa, região atendida e interesse confirmado. Mínimos específicos do produto são verificados pelo operador. A regra anterior `pme-mei-v1` e a RPC legada continuam preservadas.
- `sale_closed` pode registrar uma venda fechada enquanto o contrato está pendente. Esse registro não produz evento de contratação. A confirmação exige contrato real selecionado e conferido; a mera existência do contrato ou o status de um lead não bastam.
- O contrato pode pertencer a outro contato somente quando a negociação selecionada reúne os dois como membros ativos. A ligação é revalidada no banco e antes do envio de eventos; o contrato mantém o lead original. Uma confirmação contratual continua gerando no máximo um evento por contrato.

## Agenda e próximo follow-up

- `leads.proximo_retorno` é uma projeção do primeiro lembrete pendente do lead ou dos seus contratos, incluindo atrasados. Sem pendência, o valor é nulo. Inserir, concluir, cancelar, reabrir, reagendar, excluir ou mover um lembrete recalcula essa projeção no banco; a lista, a ordenação e a exportação de leads usam o mesmo valor.
- Um lembrete com `lido=true` está encerrado mesmo se `concluido_em` for nulo em registros antigos. Não inferir pendência pela ausência da data de conclusão nem preencher datas de conclusão desconhecidas. Cancelamento (`cancelled_at`) também exclui o item da agenda pendente.
- Novas conclusões gravam `lido=true` e `concluido_em` na mesma operação; reabertura limpa a data junto com `lido=false`. Repetir uma conclusão não deve atribuir uma nova data a registros já encerrados. Relatórios de produção exigem data conhecida e atribuição válida, sem reconstruir crédito do histórico apenas pela leitura.
- A edição em massa de próximo follow-up cria ou reagenda um lembrete real; não basta gravar uma data isolada no lead. A agenda do chat atualiza suas pendências ao receber alterações de lembretes.

## Contratos e documentos privados

- A importação JSON em massa cria somente contratos novos: não vincula leads nem importa titulares/dependentes, parcelas de comissão ou faixas de bônus. O lote inteiro é validado antes de um único insert; códigos repetidos no arquivo ou já existentes impedem a gravação de todos os itens.
- Escritas MCP de contrato/titular/dependente usam funções `mcp_*` com OAuth admin revalidado no banco, allowlists de campos, idempotência para criação/remoção e `expected_updated_at` nas atualizações. `kifer_create_contract_bundle` grava contrato, titular e dependentes atomicamente e não muda o lead; a conversão de lead continua sendo uma etapa explícita da UI.
- Remoção física de titular/dependente só ocorre quando não há dependentes ou metadados de documentos associados; ao encontrar referências, a RPC rejeita a operação sem exclusão parcial. O log de auditoria guarda ator, entidade, campos alterados e timestamps, nunca valores de saúde/identificação.
- Arquivos novos de lead/contrato/titular/dependente ficam em `contract-documents-private`, bucket privado de 20 MiB com allowlist PDF/JPEG/PNG/WebP. Metadados continuam polimórficos, mas RPCs validam a existência do alvo e triggers bloqueiam órfãos até a limpeza do Storage terminar. MCP recebe links assinados de 120 segundos.
- A tabela legada `documents` preserva linhas e URLs existentes e permanece leitura somente no MCP. Novos documentos não são gravados nela.
- O financeiro modela somente ajustes de acréscimo/desconto em `contract_value_adjustments`; não existe ledger de pagamentos/chargebacks/bonificações que autorize inferir tools de registro desses eventos.
- `kifer_update_contract_commission` altera apenas os campos de comissão e bônus já existentes no formulário; pagamento, chargeback e pagamento de bônus continuam sem tool porque não há ledger correspondente.

## Aniversários

- Um lead pode ter vários contratos. Lembretes automáticos de aniversário pertencem à pessoa e ao ano (`pessoa_tipo`, `pessoa_chave`, `ano`), nunca a cada contrato. O CPF normalizado identifica titulares e dependentes; dependentes sem CPF usam nome normalizado e data de nascimento completa. Pessoas distintas do mesmo lead mantêm aniversários próprios.
- Triggers e geração anual no banco são os responsáveis pela criação; abrir o dashboard não cria lembretes de aniversário. A geração anual escolhe um cadastro por pessoa antes do upsert, vincula o contrato mais recente e preserva o estado de conclusão. Calendário e notificações também agrupam os cadastros repetidos.

## Permissão de contato

- A política de saída é por canal, endpoint normalizado e escopo: `global` bloqueia todo envio; `commercial` bloqueia prospecção/follow-up comercial; `service_reply` e `transactional` são escopos distintos. O estado antigo de opt-out de campanhas permanece como compatibilidade sincronizada, não como segundo árbitro.
- Preferência de contato nunca se propaga a familiares. Leads só são associados quando o endpoint corresponde a exatamente um lead ativo; ambiguidades permanecem sem lead vinculado.
- Envios comerciais e respostas de serviço consultam a fonte central imediatamente antes do despacho. Falha na consulta bloqueia o envio; nenhuma tela ou tool faz override silencioso.

## Inbox e persistência WhatsApp

- Identidade canônica é resolvida antes de buscar/criar chat. Variantes de telefone e chats mesclados sempre persistem no UUID canônico.
- Alterações MCP de estado/link da Inbox passam por RPCs estreitas, com ator OAuth admin revalidado no banco, lock do chat canônico, `expected_updated_at`, idempotência e auditoria; não se escrevem tabelas do Inbox diretamente pelo dispatcher MCP.
- `kifer_resolve_identity_conflict` só resolve `lead_ambiguous` e `lead_conflict` escolhendo um lead entre os IDs candidatos persistidos. Exige as versões atuais do conflito e do chat. Conflitos de identificadores externos retornam `requires_review` até que uma RPC revalide a identidade no provider.
- Link/deslink manual de chat não mescla nem exclui chats. Conflitos de identificadores externos sem evidência round-trip persistida permanecem para revisão; nenhum ID fornecido pelo cliente é aceito como prova de identidade.
- Merge de leads permanece pendente: as referências por FK têm políticas de exclusão distintas, existem colisões em índices únicos e documentos privados prendem metadados e caminho do Storage ao UUID original.
- Nome de perfil/push name de `GET /contacts/{ContactID}` tem prioridade sobre `chat_name` de eventos.
- Persistência com `external_message_id` deve manter o caminho de `INSERT ... ON CONFLICT DO NOTHING`; nunca substituir por apenas SELECT/UPDATE.
- Toda mensagem inbound nova desarquiva o chat se não estiver mutado; toda outbound nova desarquiva mesmo chats mutados. A regra independe de texto visível, incremento de não lidas ou timestamp do provider. Deduplicação impede que ecos e atualizações de status reabram chats arquivados depois da mensagem. Soft-delete reabre com inbound real posterior.
- Mídias históricas ficam em Storage (`comm-whatsapp-media`), não dependem de URL/MediaID temporário da Whapi.
- Webhooks de status são a fonte primária. Status outbound ainda não terminal com `external_message_id` também é reconciliado pelo worker agendado, usando `GET /messages/{MessageID}?resync=true` e lotes globais ordenados pelo último check; `/statuses/{MessageID}` é usado apenas como fallback para mensagens de grupo. `sending` significa confirmação pendente, não prova de envio concluído.
- Falha ambígua no envio de texto recarrega a conversa para reconciliar a mensagem persistida pelo `client_request_id`. Sem `external_message_id` persistido, não há consulta segura ao status do provider; não reenviar automaticamente evita duplicidade.
- Follow-up normal usa duas etapas na mesma Feature `followup.generate`: a primeira gera o rascunho e a segunda IA faz revisão semântica com o histórico completo, podendo aprovar, reescrever ou recomendar espera. Cada etapa admite no máximo um retry de contrato técnico e mantém o mesmo modelo resolvido. `followup.refine` é manual e a recuperação tardia usa `comm_follow_up_audit_log` para evitar chamada duplicada.
- Avaliações internas podem usar `simulationMode` exclusivamente com service role. A simulação executa o mesmo pipeline de geração e revisão, mas não cria `comm_follow_up_audit_log`, não altera lembrete e não envia mensagem.
- A mensagem de follow-up retoma o último fio comercial não resolvido, preservando decisor, objeção, compromisso e uma microdecisão atômica. A microdecisão é o destino comercial, não toda a mensagem: vínculo e avanço devem coexistir. Quando o contexto pede acolhimento, uma ou duas frases humanas, curtas e sustentadas no histórico antecedem o CTA; objetividade não autoriza abordagem fria, interrogativa ou com aparência de formulário. O histórico, e não o título do lembrete, distingue follow-up comercial, retomada de qualificação e retorno solicitado. Quando um lead ainda não qualificado interrompeu por indisponibilidade, o retorno primeiro confirma se ele pode retomar do ponto interrompido. A IA também deve distinguir ações pendentes das já concluídas: uma cotação, pesquisa, comparação ou verificação registrada no transcript não pode ser oferecida novamente como ação futura. Alternativas apresentadas ao lead precisam ser distintas no critério perguntado; o CTA não pode criar falsa escolha entre estados que podem coexistir. Julgamentos como genericidade, repetição, pressão, coerência de estágio, calor humano e avanço comercial pertencem à revisão por IA; validações determinísticas cuidam apenas de transporte, segurança da saída e formatação. O transcript entregue às IAs elimina apenas linhas consecutivas idênticas de sincronização, sem resumir ou remover fatos distintos. Quando não existe contato comercialmente útil e apropriado naquele momento, a revisão retorna uma decisão interna de espera. Esperas por contato recente ou data explicitamente combinada podem gerar nova data; esperas por falta de movimento útil, contexto pessoal ou ação pendente da corretora são dirigidas por evento e não criam novo follow-up apenas porque o tempo passou.

## Atendimento autônomo e IA

- A composição da cotação é distinta das pessoas mencionadas no plano atual. Ao incluir um adulto numa cotação inicialmente infantil, preservar a idade da criança e acrescentar somente o adulto confirmado. CNPJ/MEI deve ser perguntado aos adultos da nova cotação, sem incluir o interlocutor quando ele apenas representa os beneficiários.
- Na V2, uma resposta como “CPF” ou “pelo CPF” à pergunta sobre ter CNPJ/MEI indica cotação como pessoa física e resolve a pendência de empresa. Se o cliente já declarou possuir empresa, preserve esse dado e registre pessoa física como a modalidade desejada. Menções ao CPF como documento fora desse contexto não respondem à pergunta sobre empresa.
- Falhas de geração esgotam quatro tentativas e fazem handoff `PRECISA_HUMANO`, preservando o status comercial e registrando o motivo interno. Não enviar mensagem de fallback nem marcar qualificação completa. Falhas terminais de permissão e envio ambíguo preservam seus bloqueios e não são reencaminhadas automaticamente.
- Registros Whapi `unknown` com apenas `[Mensagem]`, sem legenda ou transcrição, são auditoria técnica: não entram no transcript, não contam como resposta do lead no catch-up e não invalidam uma geração em andamento. Mensagens reais e mídia continuam contando como inbound.
- O atendimento da corretora abrange todo o Brasil; isso não garante abrangência nacional ou disponibilidade de qualquer produto, rede ou operadora. Regiões de utilização são distintas da residência dos beneficiários e da localização de parentes. Bairro é opcional em qualquer cidade, inclusive nas capitais, e não bloqueia a qualificação; só deve ser perguntado quando uma necessidade concreta de proximidade ou rede justificar. Cidade e estado são obrigatórios para consultar planos nacionais e regionais. A UF deve ser solicitada sempre que faltar, mesmo sem ambiguidade aparente; uma UF já informada ou identificada com segurança deve ser aproveitada sem repetição. Não deduzir estado pelo DDD. Referências de localização são suficientes para avançar sem inventar um bairro oficial. Diante de dúvida sobre a pergunta, explicar sua finalidade com delicadeza antes de avançar. Parentes mencionados não viram beneficiários por inferência; parentesco não determina idade. Idades em mensagens consecutivas ou linhas separadas devem ser aproveitadas, preservando as possibilidades de cotação que o lead ainda está comparando.
- Export/import de IA usa schema v3 autocontido. Overrides preservam `model_override_enabled`, `provider` e `model`; `configuration_examples`, campos `effective_*` e snapshots são apenas informativos e nunca são aplicados. Imports v1/v2 seguem suportados.
- Payloads de geração são montados pelo perfil do provider e da família do modelo em `_shared/ai-provider-request-profile.ts`; parâmetros incompatíveis não podem ser enviados uniformemente a todos os modelos.
- `reasoning_effort` pertence à versão da Feature: `NULL` significa automático, e valores explícitos só são oferecidos/aplicados quando o modelo efetivo declara suporte.
- Cada linha de `ai_call_attempts` registra `requested_reasoning_effort` e `applied_reasoning_effort`; o segundo representa o parâmetro do último payload HTTP realmente tentado e não pode ser inferido apenas da configuração exibida na UI.
- Features desativadas no catálogo são legadas e não podem ser reativadas por configuração residual.
- `sandbox.chat` foi aposentada: chat interativo usa `autonomous.reply`; `sandbox.scenario` fica restrita a lead simulado e juiz.
- Menor de 12 anos precisa entrar como dependente de um adulto titular, com mensalidade para ambos. Se nenhum adulto foi incluído, a V2 explica a condição e pergunta se o interlocutor gostaria de entrar junto. O aceite inclui o adulto indicado, preserva os dados da criança e segue com idade do adulto, residência e CNPJ/MEI conforme as pendências. A recusa explícita ao convite encerra com cordialidade e move o lead para `Perdido`. Dúvida ou falta de resposta não equivale a recusa.
- Antes da primeira resposta autônoma, `Contato Inicial` muda condicionalmente para `Atendimento`; nunca regredir outro status.
- A resposta autônoma só pode ser enviada se a última inbound ainda for a mesma que embasou o prompt. Nova mensagem durante a geração cancela a resposta obsoleta; o job pendente responde ao turno completo após o debounce.
- Quando a IA confirma que vai preparar/enviar a cotação após coletar a qualificação, o chat faz handoff para atendimento manual e o lead vai para `Aguardando cotação`. A tag técnica é o caminho normal; a confirmação explícita é uma proteção contra sua omissão pelo modelo.
- Ao concluir qualificação, `QUALIFICACAO_COMPLETA` faz handoff para `Aguardando cotação`, cancela respostas pendentes e impede novas mensagens até reativação manual.
- Na V2, interpretação, memória, decisão e redação são etapas distintas. A tag do modelo não autoriza conclusão: backend e RPC recalculam requisitos. Transferência antecipada por solicitação, pendência essencial persistente ou conflito preserva o status comercial e usa `PRECISA_HUMANO`. A V2 apenas qualifica/coleta dados: MEI, rede, portabilidade e composição não são avaliados como elegibilidade pela IA. Com os essenciais completos, `QUALIFICACAO_COMPLETA` encerra a coleta sem aprovar produto. Regras de contratação ficam com a corretora, inclusive as referentes a menores.
- Na qualificação inicial V2, quantidade, idade de cada beneficiário, localização de residência e existência de CNPJ/MEI são essenciais. A pergunta de localização pede cidade e bairro, nunca estado/UF. Em capitais, a localização inclui bairro/região; fora delas, a cidade é suficiente. Uma UF conhecida é aproveitada internamente, sem exigir resposta separada. Plano atual, expectativa, operadora e número de CNPJ/MEI são opcionais e perguntados uma vez quando úteis. Não responder ou recusar um opcional não bloqueia a cotação. Essenciais recebem explicação e reformulação educada, limitadas a duas perguntas enviadas por campo; sem os mínimos, a transferência é antecipada e não significa qualificação completa. A política V2 prevalece sobre as instruções de localização do motor legado descritas acima.
- A V2 usa allowlist explícita de chats, vazia por padrão. Conversa com memória V2 retirada da lista fica pausada, sem regressão silenciosa para o motor antigo. Identidade é configurada em variável de implantação autorizada, nunca escolhida pelo modelo. Memória e briefing são controle interno, sem resumo automático na ficha do lead ou mensagem de resumo para cliente/corretora na transferência.
- `ai_models` e `ai_model_pricing` são deliberadamente desacopladas. Resolva o preço vigente pelo par `(provider, model)`; não use join PostgREST `ai_model_pricing!left`.

## Formulários públicos

- `/forms/:slug` usa `public_forms`, `public_form_steps` e `public_form_submissions`; o passo `contact` é fixo e último.
- Submissão passa obrigatoriamente por `public-form-submit`: allowlist de origem, honeypot, rate limit por IP hasheado e validação server-side contra a definição real.
- Submissão válida cria um lead. Geolocalização é opcional e sempre pulável.

## Design system

- Terracota CRM é light-first; dark mode permanece opcional usando os mesmos tokens semânticos.
- Canvas bege quente, superfícies branco quente, terracota primária, dourado de destaque e marrom profundo; cores de status só para semântica funcional.
- Use Sora em títulos e Poppins em corpo/UI. Use tokens de raio `--kds-radius-*`; evite hardcodes e valide com `npm run audit:visual`.

## Produção individual

- Carteira, executor, autorizador OAuth e responsável pela venda são identidades distintas. No MCP compartilhado, o operador deve ser declarado em cada operação e nunca amplia a autorização.
- Agendamentos preservam o operador original até o despacho. Alterações e cancelamentos não transferem crédito; confirmação, retry e eco são deduplicados. Automação e WhatsApp externo não recebem crédito individual.
- A medição começa na ativação explícita; o histórico do login compartilhado permanece sem atribuição individual. Reabertura de retorno invalida a conclusão vigente e o crédito de venda é congelado no primeiro fechamento. Detalhes e ativação: [produção da equipe](team-production.md).
