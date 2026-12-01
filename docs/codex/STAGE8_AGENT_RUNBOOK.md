# Etapa 8 — Agent Windows API-only

## Candidato atual após correção P1 do compositor — 0.1.2

Setup: `Agent/dist/LeadHunt-Agent-0.1.2-win-x64-setup.exe`.
SHA-256 setup: `d914b0efc6f0f6aa6abf161c78f92c98d3576d977f53858a91e2f5971d5db32f`.
SHA-256 ASAR: `b40590248206158c47427fc00df1074b83558c6482ea24aa66bc8d30423c014f`.

O 0.1.1 está OBSOLETO para os próximos testes. Setup, ASAR e evidências anteriores
foram preservados em `Agent/dist/candidates/0.1.1-0d97a5521609`, com os hashes
originais conferidos. As evidências históricas abaixo não aprovam o 0.1.2.

O BrowserRuntime agora resolve primeiro o painel único `#main` e seu header/footer,
localiza o compositor somente dentro desse footer e valida unicidade, estrutura,
editabilidade, visibilidade, rota `/send?phone=...`, continuidade dos nós/header
e foco antes da interação. Não há fallback global. Ambiguidade/incompatibilidade
falha fechada, sem ACK aplicado. Um guard de eventos também impede que uma troca
de foco durante a digitação escreva em busca/editores auxiliares. Após o Enter
final, o runtime verifica se o guard bloqueou o evento antes de permitir ACK;
uma troca legítima do DOM após Enter aceito continua permitida. Falha de
validação não é evidência de número inválido nem penalidade de saúde do remetente.

Regressões executadas exclusivamente em DOM sintético local, com protocolo
interceptado e rede externa bloqueada; nenhuma conta ou mensagem comercial usada.
Agent completo: 50 testes; API: 374; PostgreSQL Etapas 7/8: 30; smoke empacotado
0.1.2 aprovado. Security scan e inspect-installer aprovados (17 fontes, 2.359
arquivos do payload). A compatibilidade comercial real não foi testada; layouts
ou rotas incompatíveis recusam a operação em vez de selecionar outro editor.

Review independente P0–P3 final: sem findings acionáveis remanescentes. O reteste
do revisor aprovou 20 testes do compositor e confirmou as 17 fontes do ASAR
idênticas às atuais, pins/hashes coerentes e histórico 0.1.1 preservado.
Evidência consolidada: `Agent/dist/candidate-0.1.2.json`.

Se a instalação ainda estiver em 0.1.1, antes de retomar `smoke:stage8:installed`,
atualize manualmente para 0.1.2: encerre o Agent e execute o novo setup sobre a instalação existente.
Não é necessário desinstalar. A desinstalação comum remove credencial/logs;
a atualização preserva dados. Nenhuma atualização local foi executada pelo Codex.
O harness agora exige o ASAR 0.1.2 e recusa o 0.1.1 antes de criar a fixture.

O checkpoint manual de heartbeat do 0.1.1 é histórico. O usuário confirmou a
atualização local e aprovou manualmente o smoke de busca do **0.1.2 instalado**:
33 candidatos examinados/enviados/aceitos, lotes 32+1, dois recibos, três renews
reais com lease persistido e complete HTTP 200 correlacionado a device/sessão/
job/attempt. No cenário `limit=1`, os oito duplicados foram examinados/enviados,
o nono candidato foi alcançado e aceito: processedCount=9, savedCount=1.
Agregado informado pelo usuário: dois jobs, dois attempts, três recibos,
42 leads, zero duplicação e `SEARCH_SUITE_CONFIRMED=true`. Esta é evidência
manual relatada pelo usuário, distinta das regressões automatizadas do Codex.
Windows limpo e Gate B continuam pendentes.

## Smoke funcional interativo — reconnect/recovery do 0.1.2 instalado

Somente harness/testes/documentação foram alterados neste bloco. O setup e ASAR
0.1.2 continuam com os hashes acima; não há reinstalação para usar este harness
se a instalação já corresponde ao candidato aprovado. Não há nova migration,
executor alternativo, serviço comercial ou alteração dos tempos de produção.

Classificação obrigatória: `testType=installed-development-host`,
`cleanMachine=false`, `gateBApproved=false`. O orquestrador usa Node/repositório
no host; este smoke não comprova independência dessas ferramentas na máquina
do cliente. O smoke Windows limpo permanece obrigatório e separado.

**Antes de iniciar:** termine o ambiente de busca anterior com `cleanup`.
Mantenha exatamente uma instância normal do Agent aberta. Não feche nem altere
seu perfil normal, startup ou credencial. A nova execução criará sua própria raiz
`%TEMP%\leadhunt-stage8-installed-<UUID>` e perfil TEST MODE.

No PowerShell, na pasta `Api`:

```powershell
Set-Location 'C:\Users\Guilherme\Documents\LeadHunt\Api'
npm run smoke:stage8:installed -- --checkpoint recovery
```

Se `npm.ps1` consumir o separador, o mesmo encaminhamento explícito é validado;
alternativamente use `npm.cmd run smoke:stage8:installed -- --checkpoint recovery`.
Não passe tokens ou endereços de upstream pela linha de comando.

1. Aguarde `HEARTBEAT_CONFIRMED`. Use `status` e `focus` para conferir a janela
   TEST MODE, identidade da fixture, device/sessão, ready real, heartbeat e
   snapshot HTTP 200. Nesse ponto há zero jobs/attempts/recibos.
2. Digite `recovery-a`. Aguarde `NO_DUPLICATION_CONFIRMED` e confira `status`
   antes de prosseguir. Um renew real da primeira tentativa fica retido antes
   da mutação. O gateway corta todos os transportes da fixture antes do primeiro
   lote. Depois de nova sessão pronta, a chamada antiga é liberada e deve ser
   recusada sem estender o lease. O reaper real aguarda a expiração e agenda
   retry: duas tentativas, dois recibos e 33 leads.
3. Digite `recovery-b`. O corte ocorre na solicitação CDP do candidato 33,
   depois de o Agent consumir o recibo do lote 0 (32 resultados). O recibo
   confirmado, fingerprint, attempt e os 32 leads devem sobreviver intactos.
   A nova tentativa recebe progress savedCount=32/nextBatchOrdinal=1. Conforme
   o executor existente, a fonte é reexaminada: o lote seguinte de 32 duplicados
   salva zero, e o último salva o candidato faltante. Resultado: processed=65,
   saved=33, três recibos, duas tentativas e exatamente 33 leads. Isso prova
   deduplicação Cloud; não promete exactly-once no browser nem cursor inexistente.
4. Digite `recovery-c`. Após os 33 resultados e dois recibos, o harness retém
   o complete real antes da mutação e o próximo heartbeat real; corta o gateway
   e reinicia exclusivamente o TEST MODE. O arquivo DPAPI e a configuração
   permanecem byte a byte iguais. A sessão nova deve autenticar, receber ready,
   persistir heartbeat e snapshot 200. O heartbeat e complete antigos são
   liberados e recusados; um heartbeat novo posterior confirma que a sessão
   antiga não derrubou a nova. Após recovery, a nova tentativa conclui usando
   progress Cloud: **zero novos targets, navegações, extrações, candidatos,
   search-batches e recibos**; permanecem 33 leads e dois recibos. O complete
   final HTTP 200 deve pertencer à nova sessão e ao novo attempt.
5. Aguarde `RECOVERY_SUITE_CONFIRMED; WAITING`. `status` deve mostrar três jobs
   completed, seis attempts, sete recibos e 99 leads. Cada cenário registra
   device, sessões antiga/nova, attempts, leases, backoff e complete correlacionado.
   O ambiente fica vivo para inspeção; não há próximo cenário automático.
6. Ao terminar, use `cleanup`. Ctrl+C e expiração da credencial (uma hora,
   sem renovação silenciosa) também limpam a fixture. Não remova diretórios
   manualmente enquanto serviços/processos ainda estiverem ativos.

Durante cada cenário, `status`/`focus` permanecem disponíveis. Não há pausa
manual segurando o lease: o corte e as barreiras são automáticos, com limites.
Repetir um comando consulta sua mesma execução; comandos fora de ordem ou
concorrentes são recusados. Reserve até oito minutos por cenário e pelo menos
esse prazo restante da credencial antes de iniciar outro.

Checkpoints: `RECOVERY_JOB_CREATED`, `RECOVERY_FIRST_BATCH_CONFIRMED` (B/C),
`DISCONNECT_CONFIRMED`, `OLD_SESSION_STALE`, `RECONNECTED`, `NEW_SESSION_READY`,
`LEASE_EXPIRED`, `RECOVERY_RECONCILED`, `RETRY_CLAIMED`, `RECOVERY_COMPLETED`,
`NO_DUPLICATION_CONFIRMED`, `RECOVERY_SUITE_CONFIRMED`. A reconciliação observada
é a política existente, sem atualização manual de timestamps, attempts ou jobs.

O gateway escuta apenas em 127.0.0.1 e encaminha exclusivamente ao upstream
loopback criado pela fixture. O corte bloqueia HTTP, polling e upgrades e
destrói transportes existentes, sem fallback. Não afeta a internet do PC nem
outras sessões. Exatamente um loop chama o `jobService.recover()` real a cada
cinco segundos, com proteção contra overlap e usando o relógio do PostgreSQL.
Lease de 90 segundos, renew de 20 segundos e backoff de 30–35 segundos são os
de produção; a duração observada inclui esses tempos reais.

Cleanup corta o gateway, revoga somente o device da fixture, cancela chamadas
retidas e aguarda delegates já iniciados, recovery e cenários pendentes. Só
depois fecha TEST MODE, CDP, gateway, Cloud e PostgreSQL e remove a raiz validada.
Se a drenagem/encerramento falhar, preserva os recursos em uso e informa o
bloqueio. Nenhum token, header, cookie ou payload comercial entra na evidência.
Os recibos e leads sintéticos são descartados com o cluster, sem tocar dados reais.

Regressões: `Api/test/stage8RecoveryHarness.test.js` cobre gateway, exclusividade
do reaper, fencing da prova e drenagem; `stage8InstalledRecovery.postgres.js`
executa A, B e C em fixtures novas e também A → B → C numa única fixture. Os
cenários de resultado incerto de envio continuam cobertos pelas integrações
Etapas 7/8; este harness instalado usa somente search e CDP sintético.

Validação automatizada deste bloco: A, B e C aprovados em fixtures novas e
sequência A → B → C aprovada; API completa 384 testes, Agent 50, App 135,
PostgreSQL Etapas 7/8 29 testes mais um de heartbeat, três smokes de regressão
(heartbeat instalado, busca instalada e runtime empacotado). Scan do ASAR:
17 fontes, 2.359 arquivos e 139 dependências; hashes do setup/ASAR preservados.
O review independente P0–P3 encontrou uma corrida P2 do monitor, corrigida com
snapshot PostgreSQL único e regressão determinística de create/claim concorrente.
Reteste estático pelo mesmo revisor: nenhum finding acionável remanescente.
As tentativas iniciais API/Agent sob sandbox esbarraram em realpath/AppContainer;
as repetições autorizadas fora dessa restrição passaram, sem mudar ACLs.
Esses resultados automatizados não aprovam o checkpoint manual de recovery.

## Histórico das correções P2 — 0.1.1

O candidato 0.1.0 está OBSOLETO para os testes restantes. Seu instalador, ASAR e
evidências foram preservados sem sobrescrita em
`Agent/dist/candidates/0.1.0-a4400ed8b7de`; as referências históricas abaixo não
aprovam o novo candidato.

Novo setup: `Agent/dist/LeadHunt-Agent-0.1.1-win-x64-setup.exe`.
SHA-256 setup: `0d97a55216097fc6667836b842358f46c30a7c303fde1b201256837f16fdf012`.
SHA-256 ASAR: `e7ffba79394b890ad3d5fee6e8e56678ff5c6baabbba71c4a5571ad28ac7b006`.

Correções: formulários públicos mantêm a montagem durante login, consumidores
autenticados continuam isolados por geração; pausa é revalidada sob lock em
start e begin novo; renew/ACK/replay/conclusão permanecem para drenagem e
reconciliação. Falha durante pausa não penaliza remetente. Busca usa savedCount
Cloud como meta útil e mantém candidatos examinados/enviados separados, com
tetos de oito lotes, 32 candidatos/lote, 250 candidatos e 32KiB/request.

O EPERM do App foi confirmado antes do carregamento dos testes pelo Node; a
suíte foi executada fora da restrição do sandbox, sem alterar ACLs. A regressão
do login usa React/DOM reais em Electron isolado, origem fictícia, transporte
mockado, rede bloqueada e build com envFile:false.

Antes de continuar o harness instalado, o usuário precisa atualizar a instalação
local para 0.1.1. Não é necessário desinstalar: encerrar o Agent e executar o novo
setup permite atualização preservando dados. A desinstalação comum remove a
credencial e logs e não é o caminho recomendado para esta atualização.
Nenhuma instalação/desinstalação foi executada nesta correção. O harness recusa
o ASAR 0.1.0 com INSTALLED_AGENT_MISMATCH. O smoke manual NÃO foi executado;
Gate B e Windows limpo continuam pendentes.

Validações das correções: App completo 135, API completa 363 e Agent completo 30
aprovados; PostgreSQL Etapas 7/8/heartbeat/P2 30 aprovados; teste empacotado 0.1.1
aprovado, security scan e inspect-installer aprovados. O teste automatizado
Installed passou com a instalação antiga antes da troca de pin; ao repetir com
pin 0.1.1, bloqueou com INSTALLED_AGENT_MISMATCH antes de criar a fixture. Sua
validação com 0.1.1 instalado permanece pendente da atualização pelo usuário.
Review independente P0–P3 das correções/candidato: sem findings acionáveis.
Evidência consolidada: `Agent/dist/candidate-0.1.1.json`. Nada disso aprova Gate B.

## Estado e limites

Gate A aprovado em testes locais. O runtime e o instalador Windows foram
implementados; Gate B continua condicionado ao smoke de máquina limpa descrito
abaixo. Evidências em Agent/dist têm `cleanMachine:false` quando produzidas na
máquina de desenvolvimento. Não confundir esse resultado com aprovação final.

Nenhuma migration nova. Nenhuma operação remota foi realizada. Os únicos
clusters usados pelos testes são os descartáveis do helper localPostgres.
Não aplicar migrations, provisionar devices ou iniciar producers em produção
por este runbook. Não há alteração da operação interna enquanto a ponte existir.

Fora desta entrega: pairing final (9), perfis/onboarding/max_profiles (10),
produtores/ciclos/controles remotos e health completo (11), updater/flags (12).
O Agent não copia o fallback comercial com identidade fixa do legado.

## Componentes

- Agent/src/core: client HTTPS, socket /agent, execução, fencing e reconciliação.
- Agent/src/platform: config, DPAPI, logs e limpeza com guards de caminho.
- Agent/src/browser: Chrome externo, CDP loopback, páginas próprias e health.
- Agent/src/desktop: Electron Main, preload restrito, UI e utilityProcess.
- Api/src/services/agentExecutionService: contratos, ingestão e observações Cloud.
- Api/src/services/agentCutoverGuard: probe do lock legado em conexão reservada.
- STAGE8_QUERY_INVENTORY.md: todos os 38 comandos e seus destinos.

## Versões congeladas

Electron 45.2.1, Node embutido validado 24.22.1 no Main e utilityProcess;
electron-builder 26.18.0; NSIS 3.0.4.1 e nsis-resources 3.4.1 com hashes fixos
no config. O bundle NSIS alternativo marcado beta pelo builder não é utilizado.
7zip e ferramentas do builder são resolvidos pela versão exata do builder e
seus checksums. Puppeteer 24.38.0, puppeteer-extra 3.3.6, stealth 2.11.2 e
socket.io-client 4.8.3. Dependências transitivas estão no lockfile próprio.

Consulta e validação usaram registry público, documentação Electron e código
do builder. Electron suporta suas três últimas majors stable:
https://www.electronjs.org/docs/latest/tutorial/electron-timelines
DPAPI/async safeStorage:
https://www.electronjs.org/docs/latest/api/safe-storage

O artefato atual é Windows x64 e não está assinado. Não existe updater.
Certificados de assinatura, quando disponíveis, são entradas externas de release,
nunca conteúdo do Agent. Atualizar versões exige repetir compatibilidade/build.

## Contratos

Device Bearer e X-LeadHunt-Runtime-Session são exigidos. Workspace/device não
são aceitos do body. Sessão fresca, autorização operacional, ownership e fencing
são conferidos dentro da transação da operação. Outro workspace recebe 404.

| Contrato | Requisição / resposta mínima |
|---|---|
| C1 GET /api/agent/runtime | protocolVersion=1, accountName do workspace e até duas tentativas próprias; currentSession informa se podem ser retomadas |
| C2 GET /api/agent/jobs/:id/context?attemptId=... | search/filtros/seletores/progress ou telefone/sender/segmentos/referência; máximo 16KiB |
| C3 POST /api/agent/jobs/:id/search-batches/:ordinal | attemptId, candidates; receipt e progress; até 32KiB, 32 candidatos, oito ordinais, 250 por job |
| C4 GET /api/agent/jobs/:id?attemptId=... | estado/recibos limitados da tentativa do próprio device; não autoriza efeito |
| C5 POST .../:id/complete | attemptId, result; observation opcional reply_detected/invalid_number |
| C6 POST .../:id/fail | attemptId, code TRANSIENT/DEFINITIVE; localFailure opcional da allowlist |

Candidate: name/niche/neighborhood até 200 caracteres sem controles; phone
celular brasileiro normalizado; hasWebsite boolean; rating 0–5; reviewsCount
inteiro 0–1000000. Campos desconhecidos são recusados. Categoria/cidade/WS
vêm do job/contexto Cloud, e conflitos de telefone não sobrescrevem leads.

Cada lote insere leads e recibo acknowledged de job_effects na mesma transação.
Mesmo ordinal/fingerprint devolve recibo; conteúdo diferente dá 409. Busca
incremental usa chaves search:job:batch:ordinal, separadas dos efeitos de envio.
Complete de search deriva contagens dos recibos; contagens enviadas pelo cliente
não são autoridade. Lotes parciais sobrevivem a retry e a falha terminal.

Envios mantêm begin/ack da Etapa 7. Só execute=true autoriza envio. Begin
perdido nunca autoriza repetir. Resultado incerto permanece bloqueado para
reconciliação Cloud. Observação sem envio exige ausência de efeitos iniciados.
Eventos, atividades, contadores e conclusão são transacionais e idempotentes.

Erros usam códigos controlados. JSON inválido e corpo grande são sanitizados
antes do parser genérico. Não há endpoint SQL, edição livre de leads, escolha
de remetente pelo Agent ou bypass Admin/release channel.

## Configuração e credencial

Binários: instalação por usuário em LocalAppData/Programs/LeadHunt Agent.
Dados: LocalAppData/LeadHunt/Agent. Nenhum Node/Git/npm é necessário no cliente.

Configuração não sensível em config.json, schemaVersion=1:

- apiOrigin/webOrigin: origem HTTPS, sem usuário/senha/path/query.
- startWithWindows: boolean; padrão true somente na primeira configuração.
- search: null ou mode launch/connect, profileKey simples e port no modo connect.
- automation: mapa técnico sendingNumberId -> referência local; vazio por padrão.

Isso é infraestrutura técnica, não gerenciamento de perfis da Etapa 10.
Não editar com o Agent em execução. Configuração inválida é preservada e falha
fechado. Nenhum dado comercial é replicado como base local.

Produção aceita apenas HTTPS para Cloud. O flag explícito --test-mode permite
HTTP somente em localhost/127.0.0.1/::1; não há fallback. HTTP local de descoberta
CDP é comunicação com browser local, não transporte de dados para a Cloud.

Credencial de device fica em device.bin protegida por safeStorage/DPAPI,
vinculada à origem da API. Não há fallback plaintext. Conta/senha/tokens web,
IA e credenciais administrativas não são persistidos. DPAPI não protege de
todo processo malicioso executado pelo mesmo usuário Windows.

O entrypoint de provisionamento só consome credencial já emitida. O harness
abre named pipe Windows aleatório LeadHunt.Agent.Provision.UUID com ACL padrão
do usuário e entrega JSON limitado. O Agent é iniciado com --provision-device
e --credential-pipe=UUID, valida device/heartbeat/protocolo na API e então salva.
Somente o identificador aleatório do pipe vai em argv; nenhum segredo vai em
argv, stdout, arquivo temporário ou instalador. Não há emissor de device no PC.
O teste stage8Packaged.postgres.js demonstra esse fluxo sem imprimir segredo.
O uso de stdin em um executável GUI Windows foi substituído pelo named pipe
após falha no teste real. Não há suporte fictício a provisionamento por stdin.

Sem config/credencial válida, UI abre degraded e nenhum trabalho/browser inicia.
A Etapa 9 deve chamar a mesma interface CredentialStore.save, sem refazer o runtime.

## Runtime, browser e suporte

Handshake /agent -> ready -> primeiro heartbeat -> snapshot -> claim/start ->
context -> browser -> renew -> begin/ack quando aplicável -> complete/fail.
Heartbeat 15s, stale 45s, lease 90s, renew 20s, polling 5s com jitter.

Claim ambíguo é reconciliado pelo snapshot antes de outro claim. Nova sessão
não adota tentativas da anterior. Lease local usa orçamento derivado de
timestamps Cloud e relógio monotônico; não depende de acerto do relógio do PC.
Shutdown para novos efeitos, permite drenar recibo já aplicado e fecha somente
páginas/processos próprios. Desconexão/lease perdido bloqueiam novos efeitos.

Chrome é externo e detectado em caminhos usuais de instalação. Launch usa
perfil dedicado e CDP pipe. Connect aceita apenas endpoint websocket loopback
da porta configurada. Browser externo é desconectado; nunca encerrado pelo Agent.
Chrome ausente mantém API/socket/heartbeat e bloqueia apenas lanes dependentes.
Um sender sem referência local falha fechado, sem inventar perfil/porta da Cloud.

Logs: allowlist de eventos/IDs/códigos; cinco arquivos de 5MiB, expurgo após sete
dias na inicialização/rotação. Sem tokens, headers, cookies, mensagem/DOM, payload
completo, telefone completo ou exceção bruta. Sem upload/crash dump automático.

UI neutra/tray: abrir interface/web, reiniciar, encerrar e startup removível.
Primeira instalação habilita startup; reinstalação não reativa preferência
desligada. O Windows pode desabilitar o item e essa escolha é respeitada.

Desinstalação drena o aplicativo antes de remover binários, remove startup,
credencial/logs, preserva configuração/perfis por padrão e oferece purge.
Reinstalação/upgrade não limpa dados. Purge não segue junctions nem apaga perfis
externos. Remoção local não revoga credencial Cloud; revogação final é da Etapa 9.

## Build e testes seguros

Preparação em Agent: npm ci --ignore-scripts; node node_modules/electron/install.js.
O segundo comando baixa somente Electron fixado; não baixa Chrome. Não executar
npm install sem ignore-scripts para preparar browser de teste automaticamente.

Em Agent:

    npm test
    npm run check:security
    npm run test:desktop
    npm run test:chrome
    npm run build:win
    npm run check:installer

Em Api:

    node --require ./test/helpers/safeTestEnvironment.js --test "test/*.test.js"
    npm run test:stage7:postgres
    npm run test:stage8:postgres
    npm run test:stage8:packaged
    node --test test/integration/authSecurity.postgres.js test/integration/maintenancePasswordReset.postgres.js

Em App: npm test. Não precisa build/lint web: o frontend não mudou.
Executar node --check nos JS novos/alterados e git diff --check.

O teste desktop valida Node embutido, utilityProcess, DPAPI e renderiza UI local.
O teste Chrome abre somente about:blank/HTML sintético com perfis temporários.
O teste packaged usa o executável real, pipe, DPAPI, socket/HTTP, CDP sintético,
instância única/restart e limpeza. O parser/driver Puppeteer é real, sem Google
ou WhatsApp. Nenhum token/fixture/harness está no instalador.

Build bloqueia imports proibidos, dependência Cloud e conteúdo sensível no ASAR
extraído; check:installer extrai o instalador e compara seu payload ao build.
Saída dist é ignorada no Git. Instalação não assina/publica automaticamente.

Teste opcional no host: scripts/installer-smoke.ps1. Recusa instalação/dados
preexistentes, instala em diretório temporário, desinstala e remove apenas os
diretórios que comprovou ausentes antes. Isso NÃO substitui máquina limpa.

## Smoke funcional interativo — busca sintética no Agent instalado 0.1.2

Este bloco exige a atualização local para o candidato 0.1.2 e seus hashes aprovados.
O harness não faz instalação nem altera o perfil normal. Não valida reconnect/recovery nem
Windows limpo: `testType=installed-development-host`, `cleanMachine=false`,
`gateBApproved=false`.

Antes de começar, execute `cleanup` no terminal do smoke anterior e aguarde sua
confirmação. Não reaproveite uma fixture encerrada. Mantenha uma instância normal
do Agent aberta: o preflight exige coexistência e testa as duplicatas dos dois
perfis sem encerrar a instância normal.

No PowerShell:

```powershell
Set-Location 'C:\Users\Guilherme\Documents\LeadHunt\Api'
npm run smoke:stage8:installed -- --checkpoint search
```

Se o encaminhamento de argumentos do `npm.ps1` produzir warnings, use:

```powershell
npm.cmd run smoke:stage8:installed -- --checkpoint search
```

1. Aguarde `HEARTBEAT_CONFIRMED`. Verifique `status` e `focus`: executável 0.1.2,
   perfil TEST MODE, sessão contínua correlacionada, ready observado, heartbeat,
   snapshot 200 e contagens zeradas. Pare aqui para validar antes de criar trabalho.
2. Digite `search`. Observe claim, start, context, renew e recibos. O cenário
   mantém cada resposta de extração sintética pendente por pelo menos um segundo
   monotônico, abaixo do timeout CDP, sem alterar timers do Agent. A duração total
   precisa exceder 25 segundos e pelo menos um renew HTTP real precisa ampliar o
   lease persistido da mesma tentativa/sessão. Ausência de renew reprova o teste.
   O percurso normalmente leva cerca de 75 segundos.
3. Aguarde `SEARCH_COMPLETED`. Use `status`: 33 candidatos examinados/enviados,
   33 aceitos, dois recibos (32 + 1), um attempt concluído, complete HTTP 200
   correlacionado a device/session/job/attempt. Pare para validar esse resultado.
4. Digite `search-duplicates`. O harness prepara oito leads exclusivamente no
   PostgreSQL descartável e apresenta esses candidatos seguidos do nono novo,
   com `limit=1`. Aguarde outro `SEARCH_COMPLETED` e `SEARCH_SUITE_CONFIRMED`.
5. Use `status` e confira `examinedOrder`, `submittedOrder`, `duplicateIds` e
   `acceptedIds`. Os nove IDs precisam aparecer em ordem nas duas primeiras
   listas; os oito primeiros permanecem com os mesmos registros Cloud e somente
   `fixture-search-duplicates-9` deve aparecer como aceito. O recibo deve indicar
   nove processados e um salvo. A comparação antes/depois é a evidência individual
   de deduplicação; o recibo existente retorna contagens agregadas.
6. O estado final deve ter dois jobs completed, dois attempts, três recibos e
   42 leads (33 novos + oito preparados + o nono novo), sem duplicação. Repetir
   `search` ou `search-duplicates` consulta a mesma execução; não cria outro job.
7. Após confirmar, mantenha o terminal aberto para preservar o ambiente. Não há
   comando de reconnect/recovery neste bloco. A credencial continua limitada a
   uma hora desde sua emissão; não há extensão silenciosa.
8. Para encerrar, digite `cleanup` ou Ctrl+C. O harness revoga somente seu device,
   encerra somente Agent temporário/CDP/Cloud/cluster próprios e remove sua raiz
   TEMP, incluindo a evidência temporária. Se um recurso não encerrar, preserva
   o diretório e reporta o bloqueio. O perfil normal continua preservado.

`status` e `focus` permanecem disponíveis durante a busca. Checkpoints são
observações; não seguram HTTP ou lease aguardando interação. Execução fora de
ordem/concorrente é recusada. Qualquer método, parâmetro, script de inicialização
ou operação CDP não catalogado reprova o cenário, mesmo se o Puppeteer ignorar o
erro. O peer só atende loopback e não executa os scripts recebidos. A URL de Maps
é apenas um parâmetro sintético; não há Chrome real, proxy ou navegação externa.

O harness não mantém a credencial em texto após provisionar e não faz claim,
start, batch, renew ou complete em nome do Agent. Os observadores da Cloud
registram somente operações autenticadas, IDs, ordens, contagens, tempos e leases;
não registram headers, tokens ou payloads completos. A verificação final combina
esses registros com attempts, recibos e leads persistidos.

Teste automatizado equivalente (também exige uma instância normal aberta):

```powershell
node --test test/integration/stage8InstalledSearch.postgres.js
```

Ele executa os dois cenários e faz cleanup no final. O comando interativo acima
permanece reservado à validação manual do usuário.

Histórico da validação deste bloco no 0.1.1: API 374 testes, Agent 30, focais do harness/CDP
18 e PostgreSQL Etapas 7/8 30 aprovados. Heartbeat do executável instalado, busca
instalada e smoke empacotado também passaram. A busca instalada comprovou três
renews, 33 resultados em dois recibos e o nono candidato aceito após oito duplicados.
Instalador e ASAR mantêm os hashes aprovados do 0.1.1. O smoke manual de busca e
o Windows limpo continuam pendentes; esses resultados não aprovam o Gate B.

## Smoke funcional interativo do executável instalado — somente heartbeat

Este é um smoke funcional no PC de desenvolvimento, com Node/npm/repositório e
harness no host. Evidências: `testType: installed-development-host`,
`cleanMachine: false`, `gateBApproved: false`. NÃO substitui o Windows limpo.

Pré-requisitos: Node 22+, dependências existentes da API/Agent e binários locais
PostgreSQL 17+. Manter exatamente uma instância normal do Agent instalado aberta.
Não encerrá-la durante o preflight. O executável é resolvido exclusivamente em
`%LOCALAPPDATA%\Programs\LeadHunt Agent\LeadHunt Agent.exe`, sem fallback para
`dist/win-unpacked`. Seu ASAR precisa corresponder ao candidato corrigido:
`e7ffba79394b890ad3d5fee6e8e56678ff5c6baabbba71c4a5571ad28ac7b006` (0.1.1).
O instalador candidato continua identificado pelo SHA-256
`0d97a55216097fc6667836b842358f46c30a7c303fde1b201256837f16fdf012`.

Em um PowerShell comum, com o Agent normal aberto:

```powershell
Set-Location 'C:\Users\Guilherme\Documents\LeadHunt\Api'
npm run smoke:stage8:installed -- --checkpoint heartbeat
```

Algumas versões de `npm.ps1` no PowerShell consomem o separador `--` e imprimem
warnings sobre `checkpoint`/`heartbeat`. O harness aceita esse encaminhamento
somente quando o npm informa explicitamente o mesmo checkpoint heartbeat. Para
evitar esses warnings, a forma equivalente é
`npm.cmd run smoke:stage8:installed -- --checkpoint heartbeat`.

O harness verifica coexistência e bloqueio de duplicatas do perfil normal e do
perfil temporário antes de criar Cloud/device. Uma falha interrompe o smoke;
nenhum lock de produção é alterado. Uma duplicata normal apenas solicita a
reabertura da janela existente. Nenhum processo normal é encerrado.

A sessão de teste usa `--test-mode` e `--data-dir` temporário exclusivo; não lê,
copia ou modifica configuração/credencial do perfil normal e não altera startup.
A raiz `%TEMP%\leadhunt-stage8-installed-<UUID>` contém perfil, logs, cluster e
`evidence.json` sanitizado. `search: null` e `automation: {}` impedem browsers;
nenhum job é criado. Somente a Cloud descartável em `127.0.0.1` é iniciada.

Credencial aleatória de uma hora é emitida somente na fixture, com digest no
banco descartável. Sua entrega usa o named pipe existente; DPAPI real protege
`device.bin`. Não há token em argv, stdout ou JSON em disco. O HTTP sem credencial
deve retornar 401. Provisionamento e sessão contínua são identificados separadamente.

Esperar a janela de teste, identificada em Conta por
`TEST MODE — Etapa 8 / <identificador>`, e a saída:

```text
[TEST MODE] Single-instance: coexistence and both duplicate checks passed
[TEST MODE] Device provisioned through named pipe and real DPAPI
[CHECKPOINT] HEARTBEAT_CONFIRMED
[WAITING] No jobs created. Commands: status | focus | cleanup. Keep this terminal open.
```

Parar aqui para validação manual; manter o terminal aberto. Servidor deve estar
Conectado; Agent Degradado é esperado com browsers desabilitados. O harness não
oferece comando de job/reconnect nesta fase. Não há necessidade de editar JSON.

No mesmo terminal, como comandos do harness (não em outro PowerShell):

```text
status
focus
cleanup
```

`status` mostra evidências correlacionadas e contagens zero. O wrapper de teste
carrega o servidor real com observador `onAnyOutgoing` instalado antes do handler
original: registra o evento `runtime:ready` efetivamente emitido e seu device/sessão.
O heartbeat persistido e o snapshot HTTP 200 dessa mesma sessão confirmam seu
processamento pelo cliente. Isso NÃO é instrumentação interna do executável:
`runtimeReadyObserved` é observação direta no servidor e `readyConfirmedByClient`
é confirmação pelo protocolo real. Heartbeat sozinho não aprova o checkpoint.

Enviar somente a saída sanitizada de `status` e os estados da janela para revisão.
Não enviar arquivos de credencial, logs de browser ou dados do perfil normal.
`focus` reabre exclusivamente a janela de teste; o texto do tray é o original.

`cleanup`, Ctrl+C ou a expiração da credencial revogam apenas o device da fixture,
encerram a sessão temporária e a Cloud/cluster e removem somente a raiz dessa
execução. Se o processo temporário não encerrar, preservam os dados em uso e
reportam o bloqueio. Não fechar o terminal à força: isso não garante cleanup.
Nenhuma varredura apaga outros diretórios temporários. A instância normal permanece.

Testes focais, sempre no diretório Api:

```powershell
node --require ./test/helpers/safeTestEnvironment.js --test test/stage8ManualHarness.test.js
node --test test/integration/stage8Heartbeat.postgres.js
node --test test/integration/stage8Installed.postgres.js
```

O último verifica automaticamente o executável instalado, requer a instância
normal aberta e faz cleanup ao final; continua classificado como host de
desenvolvimento. Nenhum desses resultados aprova o Gate B.

Validação da implementação deste harness: API 363 testes; Agent 24; PostgreSQL
Etapas 7/8 e observação do heartbeat 26; teste empacotado 1; teste do executável
instalado 1. Comando operacional validado em PowerShell/npm.ps1 e npm.cmd, com
heartbeat contínuo, contagens zero, `status`, `focus`, `cleanup` e Ctrl+C. O primeiro
preflight encontrou a janela ocultada pela opção de lançamento do próprio
harness; a opção foi corrigida somente no harness e os retestes reais passaram.
A instância normal coexistiu e permaneceu aberta; duplicatas de ambos os perfis
foram bloqueadas. O instalador e o código de produção permaneceram intactos.

## Cutover e rollback operacional

Não ativar produção por execução destes testes. Antes de credencial operacional:
parar/drenar Worker; reconciliar envios incertos; confirmar processo encerrado e
lock liberado; provisionar Agent; validar sintético; liberar producers somente
na Etapa 11. A ponte recusa device ativo e a Cloud recusa o lock exclusivo legado.

Para voltar à ponte: parar Agent, impedir nova admissão, aguardar/reconciliar
leases/effects e retirar autorização de device pelo processo controlado Cloud.
Somente depois iniciar a ponte interna. Nunca apagar recibos ou histórico para
forçar retomada. Nenhuma alteração de schema/dados remotos é necessária aqui.

## Máquina limpa — checklist BLOQUEANTE

Registrar hash do instalador e Windows x64. Usar VM/Sandbox/máquina sem Node,
npm, Git, VS Code ou repositório. A API/harness de teste autorizado pode ficar
fora dessa máquina; jamais apontar para dados reais. Fornecer credencial efêmera
por harness controlado, sem incluí-la em scripts de distribuição.

1. Instalar como usuário comum; conferir atalhos e entrada de desinstalação.
2. Sem credencial: UI degraded, sem jobs/browser.
3. Sem Chrome: provisionar teste, confirmar API/socket/heartbeat e degraded;
   nenhuma lane de browser deve executar. Não desinstalar Chrome do PC real.
4. Com Chrome instalado: detectar executável; abrir about:blank em perfil
   descartável, conectar por CDP, fechar próprias páginas/processos, preservar
   Chrome externo. Sem contas reais.
5. Com peer CDP sintético de teste: executar job search inteiro, conferir
   attempts/recibos Cloud, sem conexão a serviços comerciais.
6. Derrubar rede/socket, restaurar, reiniciar Agent e Windows; conferir nova
   sessão, recuperação Cloud e nenhum efeito repetido.
7. Testar tray, abrir/restaurar, segunda instância, reinício, encerrar e toggle
   de startup. Conferir login Windows real após reinício.
8. Desinstalar; startup/credencial/logs removidos. Repetir com preservar/purge
   e confirmar que perfil externo permanece intacto.
9. Revogar credencial efêmera e destruir somente fixtures/VM de teste.

Ausência desse checklist executado impede Gate B e Etapa 8 100%, mesmo com
build e testes de desenvolvimento aprovados. Não havia ferramenta Sandbox/VM
detectável disponível durante a implementação; nenhum smoke limpo foi presumido.

## Review P0–P3 e pendências

Review inclui ownership, transações, efeitos incertos, locks, TLS, imports,
credencial, logs, limites de payload, shutdown e installer. Correções cobertas:
probes compartilhados sem disputar entre si; observação após begin recusada;
wire parser sanitizado; snapshot inicial/claim perdido reconciliados; relógio
monotônico; cancelamento bloqueia novos efeitos sem impedir ack em andamento;
comandos do subprocesso serializados; named pipe validado no executável real.

Dívidas fora desta etapa: reset diário/timezone histórica; seletores e precisão
de detecção de respostas do legado; múltiplos gateways; dependências transitivas
antigas trazidas pelo stealth existente. Não houve atualização ampla desses
subsistemas. Perfil/controle comercial continuam para etapas 10/11.

Pendências finais: máquina limpa (ambos os cenários Chrome), reinício real do
Windows, interação manual de tray/startup/purge e assinatura de release.

## Evidências da implementação

- API unitária/regressão após correções do review: 356 testes; frontend: 135;
  Agent: 24.
- PostgreSQL descartável: Etapa 7 (9), Auth security (4), manutenção (1),
  contratos Etapa 8 (7) e regressões dos findings (9). Fixtures A/B não são
  workspaces reais.
- Executável empacotado: provisionamento por named pipe, DPAPI, utilityProcess,
  heartbeat, job CDP sintético, instância única, restart e cleanup aprovados.
- Electron 45.2.1/Node 24.22.1 e Chrome instalado validados no Windows do host.
- Instalador/desinstalador executados em diretório temporário: primeiro startup
  registra o executável; quit grácil e remoção do startup aprovados. Todo processo,
  instalação e dado criado pelo smoke do host foi removido.
- O smoke inicial do instalador encontrou uma corrida na leitura de propriedade
  de registro ainda inexistente; o script foi corrigido e a instalação temporária
  foi removida antes da repetição aprovada.
- Scan inspeciona 16 arquivos aplicativos, grafo de 139 dependências de produção
  e 2358 arquivos no ASAR extraído. O instalador é extraído separadamente e seu
  ASAR comparado ao build; os binários também passam por scan de padrões sensíveis.
- Review de start replay acrescentou serverTime atual da Cloud para não estender
  o lease local ao repetir start. Teste com lease quase vencido bloqueia browser.
- Evidências JSON e captura de UI estão em Agent/dist, ignorado pelo Git.

Esses resultados são de desenvolvimento; nenhum arquivo de evidência marca
máquina limpa como aprovada. Gate A passou; Gate B permanece pendente.

## Correções dos três findings antes do smoke limpo

1. O access token identifica a geração do login com um identificador não secreto
   derivado da família de refresh existente. `/auth/me` fornece esse identificador,
   `authVersion`, IDs do usuário/workspace e vínculo autoritativo. Refresh A→A
   confirma o sujeito antes do replay sem mudar a geração local. Mudança de
   usuário/workspace/vínculo/login/authVersion aborta operações antigas como
   `STALE_AUTH_OPERATION`, publica a identidade atual e remonta todos os consumers
   por `sessionVersion`, descartando caches e formulários anteriores. API e App
   devem ser publicados em conjunto. Tokens legados continuam válidos na API;
   não fornecem prova suficiente para retry no App até um refresh válido.
2. Uma única rotina Cloud verifica os recibos obrigatórios completos, incluindo
   ordinal, chave, fingerprint e ACK aplicado. Sob lock de lane/job, persiste
   lead, contador, atividade, evento e agendamento e conclui na mesma transação.
   Fail/cancel/reaper/restart/claim não podem apagar esse fato. Replays e duas
   recuperações concorrentes não repetem as escritas. Recovery também alcança
   terminais antigos que tenham todos os ACKs. Efeitos parciais/incertos mantêm
   a política de incerteza e nunca são tratados como conclusão total.
3. Se lead/remetente/configuração necessários à persistência desaparecerem,
   mantém recibos e estado `running`, vence o lease e registra
   `RESULT_RECONCILIATION_REQUIRED`, com backoff Cloud de 30 segundos. A lane
   fica fechada para novos efeitos até reparar a dependência. O Agent não ganha
   autoridade nem pode declarar sucesso nesse estado. Após reparo, o reaper
   conclui transacionalmente. Não há schema novo ou Migration 009.
4. Apenas `SenderResourceError` explicitamente atribuível ao recurso local gera
   `localFailure` allowlisted (`CHROME_UNAVAILABLE`, `BROWSER_CLOSED`,
   `WHATSAPP_UNAVAILABLE`). Abort/shutdown/cancelamento e erros genéricos de
   rede/Cloud/timeout não penalizam remetente. Refusal CDP é classificado apenas
   no endpoint loopback validado. Timeout de navegação nunca prova número
   inválido. Cloud ignora penalidade em cancelamento e rejeita códigos genéricos.
   Número inválido do destinatário também não altera a saúde do remetente.

Regressões adicionais em `Api/test/integration/stage8ReviewFixes.postgres.js`
cobrem ACK × fail/cancel/expiry/disconnect, restart, replay, recuperações
concorrentes, rollback transacional e pausa após três falhas locais válidas.
Todos os fixtures usam PostgreSQL local descartável. O novo candidato segue
diretamente para o smoke obrigatório em Windows limpo, conforme decisão do
responsável. Nenhuma evidência de desenvolvimento substitui esse gate.

O claim que reconcilia um job antigo retorna sem arrendar outro job na mesma
chamada, preservando o cooldown comercial recém-gravado. Regressão específica
valida esse pacing após recuperação de recibos completos em job queued.

Validação do candidato após as correções:

- Review P0–P3 retomado pelo mesmo revisor: sem findings acionáveis remanescentes
  nas correções revisadas.
- PostgreSQL Etapas 7/8: 25 testes aprovados; Auth/manutenção: 5 aprovados.
- Agent empacotado: fluxo DPAPI/socket/heartbeat/CDP sintético/restart aprovado;
  os 16 arquivos aplicativos no ASAR correspondem byte a byte ao código atual.
- `inspect-installer`: aprovado; SHA-256 do novo candidato
  `a4400ed8b7de5c503e7cc6875f9c894a7969c130ab2acba484bc91357e9cf82e`.
- Smoke local do novo instalador: NÃO EXECUTADO por proteção do ambiente
  existente. O harness recusou iniciar instalação/desinstalação ao detectar
  instalação/dados existentes e Agent em execução. Por decisão explícita do
  responsável, preservar integralmente instalação, processos e dados atuais:
  não encerrar, atualizar, desinstalar ou alterar essa instalação para o teste.
  O resultado do smoke do candidato anterior não aprova este.
- Próxima validação: usar diretamente o candidato intacto identificado pelo
  SHA-256 acima no smoke obrigatório em Windows limpo, incluindo os cenários
  com e sem Chrome. O smoke local permanece pendente; sua execução no ambiente
  existente não é pré-requisito para iniciar essa validação isolada.
- Smoke Windows limpo: NÃO executado. Gate B NÃO aprovado; Etapa 8 pendente até
  concluir e aprovar esse smoke como evidência final.
