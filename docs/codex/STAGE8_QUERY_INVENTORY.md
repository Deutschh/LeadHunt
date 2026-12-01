# Etapa 8 — inventário fechado do runtime legado

Baseline: `6097f3f1c9b43da5cffaa27817644bb6f939901f`, branch `feature/multiuser-v1`.
Fontes: AGENTS.md, V1.4 e código versionado. Nenhum banco remoto foi consultado.

São 38 comandos SQL, não 38 chamadas em tempo de execução. O wrapper de
numberRouting e o wrapper de pool não adicionam SQL próprio. As linhas abaixo
referem-se ao baseline; esses arquivos legados foram preservados nesta etapa.

Todos os arquivos da tabela estão em `Api/src/services/`. SQL normalizado;
os predicados completos permanecem disponíveis no baseline indicado.
WS significa workspace autenticado na Cloud. J significa job + attempt +
device + sessão + lease válidos, verificados na mesma transação da operação.

Contratos: C1 runtime snapshot; C2 execution context; C3 search batch; C4 job
status/receipts; C5 complete; C6 fail. Claim/start/begin/ack são da Etapa 7.

| Arquivo:linha | Função | SQL / entidade / acesso | Escopo | Substituição / destino |
|---|---|---|---|---|
| scraper.js:40 | startScraping | SELECT tags FROM scraper_config; leitura | global técnico, acesso por device | C2 / J search; Cloud |
| scraper.js:201 | startScraping | SELECT id FROM leads WHERE phone e workspace; leitura | WS | C3 dedup transacional / J search |
| scraper.js:210 | startScraping | INSERT leads ON CONFLICT(workspace_id,phone) DO NOTHING; escrita | WS explícito | C3 / J search; Cloud |
| automationEngine.js:40 | assertSendingAllowed | SELECT lead com status/archive/reply guards; leitura | WS + lead | elegibilidade start/begin / J |
| automationEngine.js:45 | assertSendingAllowed | SELECT sum(sent_today) FROM sending_numbers; leitura | WS | quota Cloud / J |
| automationEngine.js:111 | getNextPendingLead | SELECT lead pending/verificado/AI ready ORDER BY RANDOM LIMIT 1; leitura | WS | producer Cloud futuro; Agent recebe claim, não seleciona leads |
| automationEngine.js:241 | handleDetectedReply | INSERT lead_activities SELECT lead; escrita | WS + lead | C5 observation / J |
| automationEngine.js:256 | markInvalidNumber | UPDATE leads is_invalid_number/status/pipeline/lost_reason/next_followup; escrita | WS + lead | C5 observation / J |
| automationEngine.js:281 | markInvalidNumber | INSERT lead_activities SELECT lead; escrita | WS + lead | C5, mesma transação |
| automationEngine.js:399 | handleInitialApproach | UPDATE leads contacted/last_contact/next_followup/count/assigned_number; escrita | WS + lead | C5 normal / J send_message |
| automationEngine.js:433 | handleInitialApproach | INSERT atividade contact; escrita | WS + lead | C5, mesma transação |
| automationEngine.js:461 | handleFollowup | UPDATE lead count/last_followup/last_contact/assigned_number; escrita | WS + lead | C5 / J followup |
| automationEngine.js:493 | handleFollowup | INSERT atividade followup; escrita | WS + lead | C5, mesma transação |
| automationEngine.js:615 | loop | INSERT atividade followup_error para remetente ausente; escrita | WS + lead | C6 falha local / J; impedimentos pré-job pertencem ao producer Cloud |
| automationEngine.js:787 | getAutomationSettings | SELECT settings JOIN workspace.timezone; leitura | WS | política Cloud; C2 devolve somente contexto necessário |
| followupService.js:37 | getFollowupSettings | SELECT followup_enabled/max_count/delays; leitura | WS | política/conclusão Cloud / J |
| followupService.js:87 | scheduleNextFollowup | UPDATE leads next_followup_at=NULL por limite; escrita | WS + lead | C5 / J |
| followupService.js:100 | scheduleNextFollowup | UPDATE leads next_followup_at=NOW()+delay; escrita | WS + lead | C5 / J |
| followupService.js:112 | clearNextFollowup | UPDATE leads next_followup_at=NULL; escrita | WS + lead | C5 observation / J |
| followupService.js:126 | getEligibleFollowupLead | SELECT contacted vencido/não respondido/limite ORDER BY next_followup LIMIT 1; leitura | WS | producer Cloud futuro + claim |
| followupService.js:161 | markLeadAsReplied | UPDATE leads responded/last_reply/next_followup; escrita | WS + lead | C5 observation, com guards |
| followupService.js:178 | stopFollowupForLead | UPDATE leads next_followup_at=NULL; escrita | WS + lead | export sem caller no runtime auditado; permanece helper Cloud/ponte, não distribuído |
| followupService.js:187 | stopFollowupForLead | INSERT atividade followup_stop; escrita | WS + lead | mesmo helper sem caller; não criar endpoint só para esse export |
| numberRoutingService.js:5 | resetDailyCountersIfNeeded | UPDATE sending_numbers sent_today/last_reset_at; escrita | WS | manutenção Cloud no claim automation |
| numberRoutingService.js:9 | getAvailableSendingNumber | SELECT remetente disponível ORDER BY sent_today,created_at LIMIT 1; leitura | WS | seleção do producer Cloud futuro; C2 referencia sender do job |
| numberRoutingService.js:12 | assignNumberToLead | UPDATE leads assigned_number com EXISTS sender; escrita | WS + lead + sender | C5 normal; validação de sender no job |
| numberRoutingService.js:14 | incrementNumberUsage | UPDATE sending_numbers sent_today+1; escrita | WS + sender | C5 normal, uma vez |
| numberRoutingService.js:15 | getLeadAssignedNumber | SELECT assigned_number FROM leads; leitura | WS + lead | C2 / J; sender do job |
| numberRoutingService.js:16 | getSendingNumberByPhone | SELECT sending_numbers por phone; leitura | WS + sender | C2 / J, DTO mínimo |
| numberRoutingService.js:17 | markNumberHealthy | UPDATE health/errors/failures/pausa; escrita | WS + sender | C5 normal; não desfaz pausa manual vigente |
| numberRoutingService.js:20 | markNumberFailure | UPDATE failures/health/paused_until/last_error; escrita | WS + sender | C6 / J, uma vez por attempt |
| numberRoutingService.js:22 | clearExpiredPauses | UPDATE health/pausa vencida; escrita | WS | manutenção Cloud no claim automation |
| eventService.js:25 | createLeadEvent | INSERT lead_events SELECT leads; escrita | WS obrigatório no novo fluxo | C5/C6, evento derivado no servidor |
| legacyWorkerLease.js:9 | assertActive | SELECT workspace interno operacional; leitura | interno 1 | somente ponte; Agent usa device auth real |
| legacyWorkerLease.js:11 | assertActive | SELECT to_regclass(devices); leitura | técnico global | somente ponte; Cloud inicializa schema |
| legacyWorkerLease.js:12 | assertActive | SELECT device ativo; leitura | interno 1 | proteção de cutover da ponte |
| legacyWorkerLease.js:16 | close | SELECT pg_advisory_unlock; controle | lock da ponte | somente ponte; nunca distribuído |
| legacyWorkerLease.js:20 | acquire | SELECT pg_try_advisory_lock; controle | lock da ponte | somente ponte; nunca distribuído |

## Fechamento do grafo

`worker.js` chama lease e automationEngine. automationEngine chama followupService,
numberRoutingService e eventService. Estes alcançam database/db.js, pg e dotenv.
scraper.js também alcança database/db.js diretamente. A importação lazy dos
exports de conveniência é dependência DB mesmo quando a função é aparentemente
pura. Nenhum desses arquivos está no pacote Agent.

O runtime novo importa apenas módulos de Agent/src, built-ins e dependências
de browser/socket permitidas. O scanner verifica código aplicativo e grafo de
dependências de produção, e o build inspeciona o ASAR realmente extraído.

Não existem queries de oportunidades na cadeia Worker/scraper. Oportunidades,
catálogo, IA, usuários, Auth/Admin e seus repositories continuam exclusivamente
na Cloud. Não se criou API genérica de tabelas/SQL nem scheduler paralelo.

O legacy Worker permanece não distribuível até a Etapa 11 substituir os ciclos
comerciais. Seu advisory lock exclusivo conflita com probes Cloud compartilhados,
reservados e liberados na mesma conexão; estado indeterminado destrói a conexão
e falha fechado. Probes Cloud simultâneos não se confundem com um Worker ativo.
