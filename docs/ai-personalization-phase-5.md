# Fase 5 — Personalização controlada da IA

## Status e localização

Implementada na worktree `/private/tmp/eden-voice-phase4`, continuando a Fase 4 já existente. Nenhuma autenticação ou arquitetura de Medical Commands foi refeita. Nenhuma migration anterior foi alterada. A main original permanece preservada.

## Arquitetura

- `doctorAiProfileService`: CRUD administrativo de perfil/vocabulário e carregamento mínimo de contexto pessoal.
- `promptTemplateService`: versões imutáveis, ativação transacional, histórico e bootstrap.
- `promptService`: seleção da fonte, fallback e composição centralizada dos prompts; hashes dos conteúdos e payloads efetivos.
- `processingContext`: carrega comandos, exame, perfil, vocabulário e os dois templates no início do processamento. Os valores carregados são reutilizados na transcrição e no filtro. Alterações administrativas posteriores só afetam novos processamentos.
- Provedores recebem prompts prontos; rotas não concatenam texto de prompt. APIs de autenticação e de comandos permanecem as existentes.

## Prisma e migration

DoctorProfile já possuía transcriptionContext, speechNotes, active, updatedAt e updatedBy; foram reutilizados. Seu antigo customVocabulary String[] é preservado, mas não é fonte de runtime nem recebe novos cadastros nesta fase. Não há importação automática desse campo: eventuais valores antigos devem ser revisados pelo ADMIN antes do cadastro relacional.

Novos modelos:

- DoctorVocabularyTerm: UUID, doctorUserId, term, normalizedTerm, active, createdAt/updatedAt, createdBy/updatedBy. FK para User; índice `(doctorUserId, active)`; unique `(doctorUserId, normalizedTerm)` inclusive para inativos. Outro médico pode cadastrar o mesmo termo. Reative um termo inativo em vez de duplicá-lo.
- PromptTemplate: UUID, key, name, version, content, active, createdAt/createdBy e activatedAt/activatedBy. Unique `(key, version)`, índice `(key, active)` e índice único parcial por key quando active=true. Trigger SQL bloqueia DELETE e alterações de conteúdo, identidade, versão, nome ou autoria original; somente estado de ativação pode mudar.

Migration: `20261201000200_doctor_ai_prompts`. Aplicada e validada apenas em PostgreSQL descartável de teste. Sem tabela de áudio ou armazenamento de gravações no servidor.

## Endpoints (somente ADMIN)

| Método | Caminho | Operação |
|---|---|---|
| GET | `/admin/users/:doctorId/ai-profile` | Consultar perfil |
| PATCH | `/admin/users/:doctorId/ai-profile` | Atualizar transcriptionContext, speechNotes, active |
| GET | `/admin/users/:doctorId/vocabulary` | Listar ativos e inativos |
| POST | `/admin/users/:doctorId/vocabulary` | Criar termo |
| PATCH | `/admin/vocabulary/:id` | Editar term ou active |
| GET | `/admin/prompts` | Listar templates ativos |
| GET | `/admin/prompts/:key` | Consultar versão ativa |
| GET | `/admin/prompts/:key/versions` | Histórico completo |
| POST | `/admin/prompts/:key/versions` | Criar versão inativa, com name e content |
| POST | `/admin/prompts/:key/versions/:version/activate` | Ativar versão nova ou histórica |

Keys aceitas: transcription.base e clinical_filter.base. Não há edição in-place ou DELETE de versões. DOCTOR recebe 403 nas rotas administrativas; a extensão não ganhou editor de perfil nem acesso a templates.

## Composição e segurança

Nos modos novos, a ordem é CORE_SAFETY_RULES → template funcional subordinado → exame resolvido → perfil → vocabulário → aliases pessoais ativos do exame/global.

CORE_SAFETY_RULES permanece em código e não é editável no painel. Exige fidelidade, preservação de negação/lateralidade/números/medidas, ausência de invenção/inferência diagnóstica/reescrita, distinção da fala da paciente e preservação de comandos. O classificador continua retornando somente decisões por ID, validadas pelo schema e pelo pipeline determinístico; ele não fornece texto de replacement nem calcula volume.

Perfil, exame e contexto lexical são dados JSON, explicitamente não confiáveis. No classificador, os dados pessoais ficam em `input`, separados das `instructions` prioritárias. A API de transcrição tem apenas o campo `prompt`: nele os dados ficam em blocos JSON subordinados às regras fixas. A defesa é uma estrutura de instruções e validação determinística; testes de composição não demonstram imunidade absoluta de um modelo probabilístico a prompt injection.

Quando `PROMPT_SOURCE=legacy` e `DOCTOR_AI_PROFILE_ENABLED=false`, preservam-se os prompts anteriores byte a byte, inclusive suas regras de segurança já existentes. Esse é o rollback exato. O wrapper novo de CORE_SAFETY_RULES é usado quando ao menos um modo novo está habilitado, inclusive fallback de database.

A transcrição recebe termos/aliases, nunca o replacement do comando. Aliases lexicais precisam pertencer ao usuário autenticado, estar ativos e corresponder ao exame/global. Em MEDICAL_COMMAND_SOURCE=legacy, comandos sem ownership não são adicionados como aliases pessoais. O vocabulário médico global anterior continua existindo: a presença de uma palavra nele (por exemplo siliconoma) não significa vazamento de vocabulário pessoal.

## Limites

- transcriptionContext e speechNotes: 5.000 caracteres cada; strings vazias permitem limpar.
- Termo: 200 caracteres; normalização com normalizeForMatch, igual à estratégia existente de matching.
- MAX_DOCTOR_VOCABULARY_TERMS: default 300 termos ativos por médico, configurável de 1 a 1.000. Criação/reativação acima do limite responde 409. A validação é transacional Serializable.
- Limite adicional do contexto enviado: até 300 termos e 300 aliases, no máximo 12.000 caracteres por lista; deduplicados. Truncamento é informado em lexicalTruncated; vocabulário excedente após redução de configuração é informado como VOCABULARY_TRUNCATED.
- Conteúdo de template: até 30.000 caracteres; nome: 200.
- UI usa textContent/value; conteúdo não é executado como HTML. Admin recebe orientação explícita para não cadastrar paciente, CPF ou prontuário no perfil.

## Flags e falhas

Rollout inicial/default:

```env
PROMPT_SOURCE=legacy
DOCTOR_AI_PROFILE_ENABLED=false
MAX_DOCTOR_VOCABULARY_TERMS=300
```

Homologação:

```env
PROMPT_SOURCE=database
DOCTOR_AI_PROFILE_ENABLED=true
AUTH_REQUIRED=true
MEDICAL_COMMAND_SOURCE=database
```

Flags são lidas ao iniciar o backend; reinicie após mudanças. Alterações de perfil, vocabulário e ativação de versões entram no próximo processamento sem reiniciar.

Template ativo ausente ou consulta de template indisponível: utiliza texto legado, source=legacy_fallback e motivo explícito. Perfil/vocabulário indisponível: contexto pessoal vazio, DOCTOR_PROFILE_UNAVAILABLE, sem inventar dados. Motivos seguros ficam no monitoramento e em warning operacional, sem erros brutos/conteúdo clínico.

Não é possível contornar indisponibilidade que impeça autenticação ou carregamento obrigatório dos comandos pessoais da Fase 4. Nessas situações a requisição continua falhando de forma segura, sem usar comandos de outro médico. Fallback de prompt não é fallback de autorização.

TRANSCRIPTION_MEDICAL_CONTEXT_ENABLED=false continua sendo respeitado: nenhum prompt/keywords é enviado ao provedor de transcrição, com applied=false e finalPromptHash=null. O filtro clínico continua seguindo sua própria configuração. Perfil carregado e perfil efetivamente aplicado são registrados separadamente.

## Admin

A seção Usuários / Médicos reutiliza login/token administrativo existente. Após selecionar médico: Perfil de IA (textareas e active), Vocabulário personalizado (adicionar, editar, inativar/reativar). Configurações → Prompts de IA permite selecionar chave, consultar versão ativa e históricas, autoria/data, criar versão a partir da ativa ou de outra histórica, salvar inativa e ativar.

Ativação exige confirmação na UI: “Esta alteração afetará as novas transcrições.” com Cancelar/Ativar. Templates são globais, não pertencem ao médico selecionado. Configuração de prompts também está disponível quando ainda não há médicos cadastrados.

## Monitoramento e hashes

`aiConfiguration` no registro de monitoramento contém:

- doctorProfileLoaded, doctorProfileApplied e doctorProfileUpdatedAt;
- vocabularyCount e medicalCommandsAvailable;
- degradation;
- transcription e clinicalFilter: promptKey, promptTemplateId, promptVersion, promptSource, promptHash, finalPromptHash, fallbackReason e contagens efetivamente preparadas.

Callbacks dos adaptadores registram metadados apenas quando um request ao provedor é preparado. IA desabilitada/não chamada não é registrada como uma versão utilizada. Erros do provedor mantêm a referência da tentativa.

promptHash é SHA-256 do template original. Na transcrição, finalPromptHash é SHA-256 do texto exato do campo prompt enviado. No filtro, é SHA-256 de `JSON.stringify({ instructions, input })` efetivamente enviado, incluindo os segmentos originais e dados complementares. Não se armazena prompt final inteiro no monitoramento. Versões históricas permanecem no PostgreSQL; updatedAt do perfil e hash permitem identificar a configuração usada, mas não reconstituir versões passadas de perfis/vocabulário mutáveis a partir do hash sozinho.

Admin mostra perfil aplicado, versões/fontes, contagens e detalhes expansíveis de IDs/hashes. Registros antigos continuam funcionando sem aiConfiguration. Callbacks de monitoramento vindos do cliente não podem substituir esses metadados de origem servidor. O histórico de monitoramento continua em memória conforme arquitetura anterior; esta fase não cria persistência de transcrições ou áudio.

## Auditoria e cache

Perfil, vocabulário, criação e ativação de templates registram AuditEvent dentro da mesma transação da alteração. Ações: DOCTOR_PROFILE_UPDATED, DOCTOR_VOCABULARY_CREATED/UPDATED/DISABLED, PROMPT_VERSION_CREATED/ACTIVATED. Metadata contém IDs, campos modificados, key/version e origem de bootstrap, sem conteúdo completo do perfil, termo ou template. Reativação de termo é registrada como UPDATED.

Sem Redis ou cache entre requisições. Banco é fonte de verdade. Um contexto local à requisição evita consultas repetidas e troca de versões durante a mesma gravação. Não há cache a invalidar após CRUD.

## Bootstrap dos prompts

```sh
cd backend
npm ci
npm run db:generate
npm run db:migrate
npm run prompts:bootstrap
```

Usa DATABASE_URL do ambiente; `.env` é opcional para o bootstrap. O script importa exatamente ULTRASOUND_TRANSCRIPTION_CONTEXT de `config/transcriptionContext.js` e CLASSIFIER_PROMPT de `config/clinicalFilterPrompt.js`, extraído do classificador sem reconstrução de texto.

Se uma key ainda não tem qualquer versão, cria v1, ativa e audita. Se a key já existe (mesmo sem versão ativa), não altera, não ativa e não duplica nada. Não importa todos os comandos ou vocabulários para médicos. Não executar bootstrap concorrente; índices impedem duplicação caso isso ocorra.

## Testes executados

- Prisma validate/generate: aprovados.
- Suíte principal: 280 testes aprovados (inclui oito de composição/fallback/isolamento/hashes).
- Fase 5: 17 testes aprovados com PostgreSQL real descartável, provedores simulados e Chrome; testes de CRUD/RBAC, duplicidade, limites, bootstrap exato/idempotente, imutabilidade SQL, índice único ativo, rollback de auditoria, rollback de versão, isolamento A/B, fallback durante transcrição, snapshot durante alteração, hashes dos requests efetivos e admin/confirmar/cancelar ativação.
- Regressões Fases 1–4: 117 testes aprovados, incluindo banco/autenticação, comandos pessoais A/B, cálculo de volume, Chrome/TipTap, áudio IndexedDB e extensão instalada.
- Nenhum teste enviou áudio a provedor externo; não foi feita homologação manual no Eden real.

Comandos: `npm test`; `TEST_DATABASE_URL=... npm run test:phase5`; e scripts existentes de banco/auth/browser/audio/monitoramento. TEST_DATABASE_URL deve ser exclusiva de testes. As suítes de integração geram schemas aleatórios e os removem ao final. Chrome/Chromium é necessário para as verificações de UI.

## Roteiro de homologação

1. Selecionar médico piloto em ambiente de homologação; aplicar migration nova e bootstrap.
2. Cadastrar speechNotes, por exemplo uso habitual de LD/LE em tireoide.
3. Cadastrar três termos pessoais e conferir ativos.
4. Criar nova versão de transcription.base baseada em v1; salvar inativa.
5. Revisar e ativar após a confirmação do painel.
6. Habilitar PROMPT_SOURCE=database e DOCTOR_AI_PROFILE_ENABLED=true; manter autenticação e comandos pessoais habilitados. Reiniciar backend.
7. Fazer login do médico na extensão.
8. Gravar ditado de tireoide com abreviações/medidas e termos cadastrados.
9. Conferir fidelidade da transcrição: números, medidas, negação e lateralidade.
10. Conferir decisões do clinical filter, sem reescrita.
11. Conferir commands pessoais e cálculo determinístico de volume.
12. Abrir monitoramento admin: perfil aplicado, fontes, contagens e ausência de degradação inesperada.
13. Confirmar promptTemplateId, promptVersion e finalPromptHash da transcrição e filtro; processar como outro médico e confirmar isolamento.
14. Alterar prompt/perfil durante um processamento controlado e verificar que apenas o seguinte usa a nova configuração.

## Rollback

```env
PROMPT_SOURCE=legacy
DOCTOR_AI_PROFILE_ENABLED=false
```

Reiniciar backend. Mantém profiles, vocabulary e histórico de PromptTemplate; nenhuma migration é removida. Para rollback apenas de template, reativar versão histórica pela API/UI; a operação é transacional e auditada.

## Pendências para Fase 6

Nenhuma implementação de Fase 6. Não foram adicionados armazenamento permanente de áudio, S3, MinIO, retenção no servidor, diarização, biometria, ML próprio, edição de perfil pelo DOCTOR ou SYSTEM_COMMANDS no banco. Homologação com áudio e provedor reais permanece uma etapa de implantação.
