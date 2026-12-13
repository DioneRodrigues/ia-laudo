# Eden Voice · Consolidação

Abra `/app`. A rota `/admin` redireciona para a mesma aplicação. O monitoramento antigo por senha e cookie saiu do runtime. A aplicação restaura o token por aba e valida a conta em `GET /auth/me`. Entrada e saída usam `POST /auth/login` e `POST /auth/logout`. As APIs validam papel e, no histórico e nas frases do médico, a propriedade do registro.

## Configuração

| Variável | Uso | Obrigatória | Padrão do código |
| --- | --- | --- | --- |
| DATABASE_URL | Prisma, sessões e gestão | Sim, para o painel | Nenhum |
| OPENAI_API_KEY | Inicialização e IA | Sim, para iniciar o servidor | Nenhum |
| HOST, PORT | Servidor HTTP | Não | 127.0.0.1, 3001 |
| CORS_ORIGIN | Origens autorizadas | Não | https://pacs.evacenter.com |
| OPENAI_TIMEOUT_MS | Transcrição | Não | 120000 |
| OPENAI_TRANSCRIPTION_MODEL | Transcrição | Não | gpt-transcribe |
| OPENAI_BASE_URL | SDK e diagnóstico de IA | Não | Endpoint padrão do SDK |
| TRANSCRIPTION_MEDICAL_CONTEXT_ENABLED | Contexto da transcrição | Não | true |
| ENABLE_AI_FILTER, USE_DETERMINISTIC_FALLBACK | Filtro clínico | Não | true |
| CLINICAL_FILTER_TIMEOUT_MS, CLINICAL_FILTER_MODEL | Filtro clínico | Não | 8000, gpt-4o-mini |
| AUTH_REQUIRED | Autenticação no ditado | Não | false no código, true no exemplo |
| SESSION_IDLE_MINUTES, SESSION_ABSOLUTE_HOURS | Sessões | Não | 480, 24 |
| BOOTSTRAP_ADMIN_LOGIN, BOOTSTRAP_ADMIN_NAME, BOOTSTRAP_ADMIN_PASSWORD | Primeiro ADMIN pelo CLI | Apenas no bootstrap | Nenhum |
| MEDICAL_COMMAND_SOURCE | Frases usadas no ditado | Configure database para usar frases do painel | legacy no código, database no exemplo |
| PROMPT_SOURCE, DOCTOR_AI_PROFILE_ENABLED | IA personalizada | Não | legacy, false |
| MAX_DOCTOR_VOCABULARY_TERMS | Limite de vocabulário | Não | 300 |
| SERVER_AUDIO_STORAGE_ENABLED | Persistência e player | Não | false |
| AUDIO_STORAGE_DRIVER, AUDIO_STORAGE_PATH | Driver e volume | Volume gravável quando habilitado | filesystem, /data/eden-voice/audio |
| AUDIO_RETENTION_DAYS, AUDIO_MAX_FILE_SIZE_MB | Retenção e limite | Não | 30, 50 |

`ADMIN_SESSION_SECRET` e `ADMIN_COOKIE_SECURE` foram removidas do runtime. `ADMIN_PASSWORD` não controla o painel. O CLI mantém compatibilidade com `ADMIN_LOGIN`, `ADMIN_NAME` e `ADMIN_PASSWORD`. Prefira `BOOTSTRAP_ADMIN_*` e retire a senha do ambiente após criar a conta. Nenhuma migration nova nesta entrega. Aplique as migrations existentes antes de usar o painel.

## Homologação

1. Entre como ADMIN. Em Usuários, crie um DOCTOR. Teste editar nome, redefinir senha, revogar sessões e inativar usando uma conta de teste.
2. Abra Médicos, selecione a conta e verifique Frases, Perfil IA e Vocabulário. Em Prompts de IA, crie e ative uma versão de teste.
3. Confira Transcrições, Gravações e Auditoria. O histórico de transcrições continua limitado aos logs disponíveis na memória do servidor. Após reiniciar o servidor, os áudios persistidos continuam listados, mas o nome do paciente pode ficar indisponível.
4. Entre na extensão como DOCTOR. Abra Meus comandos e use Editar frases. O botão abre `/app/my/commands` e a aba nova autentica pelo login web. O handoff automático não foi implementado. Salve uma frase e reabra Meus comandos na extensão. O catálogo também é consultado antes do processamento.
5. Verifique o acesso DOCTOR a Histórico e Meu perfil e confirme que Usuários e demais áreas ADMIN não aparecem.

Para rollback, faça redeploy do commit anterior. O banco, sessões e volume de áudio usam os modelos existentes.

## Estrutura da interface

O painel `/app` continua sem build. Os scripts de `backend/public` são carregados nesta ordem de responsabilidade:

- `ui.js`: componentes compartilhados (`EdenUI`): botões, campos, tabelas, filtros, diálogos, painel lateral e formatação.
- `pages.js`: uma função por tela (`EdenPages`).
- `app.js`: sessão, rotas e menu.
- `ai.js`, `audio.js`, `bi.js` e `transcriptionDetails.js`: áreas específicas, montadas pelas páginas.

Um asset novo em `backend/public` precisa ser registrado em `backend/src/routes/admin.js`. A CSP bloqueia recursos remotos e atributos `style`.

O catálogo de frases é compartilhado com a extensão. Edite `extension/content/medicalCommandCatalog.js` e rode `npm run build:extension` em `backend`.

Na extensão, violeta indica ação e laranja indica voz. A onda desenha o nível real do microfone, por isso fica plana quando não há som.
