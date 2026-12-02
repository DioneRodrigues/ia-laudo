# Fase 4 — Medical Commands pessoais

Implementação baseada na branch `teste` (commit `abb4bcd`, Fases 1–3). A `main` disponível não continha Prisma/autenticação. Trabalho isolado na worktree `/private/tmp/eden-voice-phase4`, branch `fase-4-medical-commands`; configuração local da main preservada.

## Arquitetura implementada

`createMedicalCommandService` concentra CRUD, ownership, validação, auditoria e transações. `createCommandRuntime` seleciona a fonte única para `/medical-commands`, `/transcribe` e `/classify-clinical-segments`. Nenhum catálogo pessoal é compartilhado entre usuários. Autenticação e sessões existentes são reutilizadas.

Em `database`, o proprietário vem de `request.user.id`. ADMIN recebe catálogo de ditado vazio (não possui comandos pessoais), mas pode administrar médicos pelas rotas administrativas. Rotas `/me` exigem DOCTOR. Recurso pertencente a outro médico responde 404. `doctorUserId` no body é rejeitado. Destino de escrita precisa existir, ser DOCTOR e estar ativo; admin pode consultar médicos inativos.

## Modelos Prisma e migration

Adicionados `MedicalCommand` e `MedicalCommandAlias`; relação `User.medicalCommands`. Command contém UUID, doctorUserId, label, replacement Text, examContextId, active, timestamps e IDs de autores. Alias contém UUID, comando, alias original, normalizedAlias, active e timestamps.

Migration nova: `20261201000100_personal_medical_commands`. Nenhuma migration antiga foi alterada. Não há seed/importação automática.

Índices/constraints:

- FK owner → User com Restrict; alias → command com Cascade.
- Índice `(doctorUserId, active, examContextId)`.
- Unique `(medicalCommandId, normalizedAlias)` e índice `(normalizedAlias, active)`.
- CHECK de contexto conhecido no PostgreSQL.
- Unicidade de alias ativo entre comandos do mesmo médico/contexto é validada pelo serviço em transação Serializable, com retry de conflitos P2034. Não é uma unique SQL entre tabelas; escritas devem passar pelo serviço. Teste concorrente verifica uma única criação vencedora.

`normalizeForMatch()` é compartilhado com o matcher: acentos, pontuação, espaços e preposições seguem exatamente a implementação existente. Replacement não é normalizado nem trimado. Contextos: mama, tireoide, transvaginal, abdome, global. Global segue a regra preexistente de executar em qualquer exame; alias global conflitante com contexto específico também é recusado para evitar execução ambígua. Expressões reservadas de SYSTEM_COMMANDS são rejeitadas como aliases pessoais.

## Endpoints DOCTOR

- `GET /me/medical-commands` (ativos); `?includeInactive=true` inclui inativos.
- `POST /me/medical-commands`.
- `GET /me/medical-commands/:id`.
- `PATCH /me/medical-commands/:id` — inclusive `{ "active": false/true }`.

Criação exige label, examContextId, aliases (array de strings), replacement. active opcional, default true. Edição aceita esses mesmos campos. Sem DELETE físico de comandos.

## Endpoints ADMIN

- `GET /admin/users/:doctorId/medical-commands` inclui inativos.
- `POST /admin/users/:doctorId/medical-commands`.
- `GET /admin/medical-commands/:id`.
- `PATCH /admin/medical-commands/:id` (inclusive active).
- `GET /admin/medical-commands/:id/audit` (200 eventos mais recentes).

## Extensão e admin

A aba Máscaras passa a Meus comandos. Listagem: nome, contexto, aliases, status, replacement e última alteração. Formulário compartilhado com admin: label, select de contexto, múltiplas expressões com adicionar/remover, textarea multiline e checkbox ativo. Criação, edição e ativação/inativação salvam no servidor e recarregam sem reload da página Eden.

No admin existente, seção Usuários / Médicos → Comandos médicos usa `/auth/login`, token opaco em memória e APIs com RBAC ADMIN. O login legado de monitoramento continua disponível; não autoriza CRUD. Nenhum novo mecanismo de autenticação no backend. A seção permite selecionar médico e consultar auditoria. Não persiste token no navegador. O editor é compartilhado; `build:extension` gera a cópia servida pelo admin, incluída no Docker.

## Cache e processamento

Cache apenas em memória, vinculado ao ID da sessão. Login/restauração carrega catálogo; logout, perda de autenticação ou troca de usuário limpa cache e editor. Respostas atrasadas são invalidadas por geração e ID do usuário. Requests da extensão também carregam expectedUserId, comparado com a sessão no service worker (é uma proteção contra troca de sessão, nunca fonte de autorização).

Após CRUD, invalida/recarrega catálogo. Backend consulta banco a cada ditado/classificação; alterações administrativas entram no próximo processamento. Recuperação local busca catálogo atualizado, sem fallback para comandos embutidos. Se indisponível, preserva áudio/checkpoint e falha sem executar catálogo de outro usuário. Dados de áudio continuam no IndexedDB.

`GET /medical-commands` mantém `commands` no topo para clientes anteriores e adiciona `data: { commands, source, doctorUserId }`. DTO: id, label, exams, aliases strings, replacement, active e doctorUserId. Inativos nunca entram no runtime de banco.

`createMedicalCommandProcessor(commands)` e detector recebem o mesmo catálogo. Clinical filter protege apenas aliases dessa coleção. SYSTEM_COMMANDS e cálculo de volume permanecem operacionais e separados. Nenhuma mudança de prompt/vocabulário de transcrição.

## Feature flag e rollback

`MEDICAL_COMMAND_SOURCE=legacy` é o default e rollback operacional. Retoma o catálogo compartilhado anterior, **não oferece isolamento pessoal no ditado**. A UI informa quando esse modo está ativo. Não apaga dados nem migrations.

`MEDICAL_COMMAND_SOURCE=database` usa somente comandos pessoais e exige autenticação mesmo com AUTH_REQUIRED=false. Médico sem comandos recebe lista vazia, nunca fallback legado. Recomendado `AUTH_REQUIRED=true` no piloto. Não há hybrid nem seleção por usuário nesta fase: para piloto isolado, use instância/ambiente próprio configurado com database.

Deploy: executar `npm ci`, `npm run db:generate`, `npm run db:migrate` com DATABASE_URL do ambiente, e `npm run build:extension` no checkout completo. Publicar backend/atualizar extensão conforme processo existente. Migration foi aplicada somente no PostgreSQL descartável de teste nesta entrega.

## Auditoria e monitoramento

CRUD+aliases+AuditEvent usam uma única transação. CREATED/UPDATED e transições ACTIVATED/DISABLED. Metadata registra doctorUserId, campos alterados e contagens aliasesAdded/aliasesRemoved, sem replacement nem texto de aliases. Falha da auditoria desfaz comando/aliases.

Uso não cria AuditEvent. Runtime/monitoramento contém medicalCommandId, doctorUserId, label, alias, detectedText, replacement, executed e negated. Negados ficam em commandCandidates com executed=false; aplicados ficam em commands. Callbacks de recuperação validam ownership dos medicalCommandIds e derivam identidade da sessão. Registros antigos sem IDs novos continuam exibindo id/label/replacement legados.

## Testes e validação

- `npm run db:validate`, `npm run db:generate`, `npm run build:extension`.
- `npm test`: regressão principal, matcher, detector, clinical filter, parser/calculadora, RBAC clínico e cache.
- `TEST_DATABASE_URL=... npm run test:phase4`: PostgreSQL real em schema aleatório, CRUD/ownership/admin/duplicidade/conflito concorrente/rollback/ditado A-B e editor real no Chrome.
- `TEST_DATABASE_URL=... node --test test/database.integration.test.js test/auth.integration.test.js`: fases anteriores.
- `node --test test/browser.test.js test/audioRecovery.test.js`: ditado completo em Chrome/TipTap com microfone simulado e recuperação IndexedDB.
- `node --test test/adminMonitoring.test.js test/extensionStorage.test.js test/extensionAuth.browser.test.js`: monitoramento, extensão instalada, sessão/logout e cache A-B.

TEST_DATABASE_URL deve apontar exclusivamente para banco de teste. Nenhum teste usa DATABASE_URL de produção como fallback. Testes de navegador exigem Chrome/Chromium instalado. Testes não enviam áudio para IA real.

### Resultados executados nesta entrega

- Schema Prisma válido; cliente e bundles gerados; `git diff --check` sem erros.
- Suíte principal: 272 testes aprovados.
- Ditado completo + recuperação local no Chrome: 73 testes aprovados.
- Integração da Fase 4 com PostgreSQL e editor no Chrome + extensão instalada/autenticação/troca A-B: 20 testes aprovados.
- Regressões de banco, autenticação, armazenamento da extensão e monitoramento também aprovadas. Falhas iniciais em fixtures que dependiam de catálogo estático foram corrigidas para receber explicitamente o catálogo do teste; suas suítes foram repetidas com sucesso.

### Teste médico A × médico B

Dois usuários reais de teste, mesmo alias `cisto simples`, replacements `FRASE A` e `FRASE B`. Login A/transcribe → FRASE A; logout revoga token; login B/transcribe → FRASE B. Testes adicionais verificam cache limpo no logout, resposta atrasada A rejeitada, e extensão instalada processando exclusivamente B após troca de conta. Tentativas de leitura/alteração/inativação de B por A falham.

### Validação manual para homologação

1. Aplicar migration no ambiente de homologação, ativar database e AUTH_REQUIRED=true.
2. Usar ADMIN para criar um comando específico para A e outro para B (sem importar todo legado).
3. Login A na extensão, abrir Mama, ditar o alias, conferir texto A e monitoramento.
4. Editar replacement/aliases, ditar novamente sem reload; conferir novo texto.
5. Inativar e confirmar que replacement deixa de executar; reativar.
6. Logout A/login B, ditar mesmo alias, conferir exclusivamente B.
7. Tentar URLs/requests de B com sessão A; esperar 404/403.
8. Consultar auditoria e abrir registro antigo no monitoramento.
9. Alterar flag para legacy/reiniciar backend; conferir comportamento legado e dados pessoais preservados.

Não foi feita homologação manual no Eden real nem reconhecimento com provedor de IA real. Os fluxos foram validados por testes automatizados locais.

## Pendências para Fase 5

Não implementados: perfil de IA por médico, customVocabulary, PromptTemplate, prompt personalizado ou áudio permanente no servidor. Campos de DoctorProfile que já existiam na base não foram modificados. Importação piloto por CLI permanece opcional; use o CRUD para cadastrar somente comandos explicitamente aprovados para cada médico.
