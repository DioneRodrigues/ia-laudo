# Fase 6 — Áudio original persistente no servidor

## Status e escopo

Implementada na worktree `/private/tmp/eden-voice-phase4`, continuando as Fases 4 e 5. A main original e sua configuração local permanecem preservadas. Nenhuma autenticação, sessão, arquitetura de comandos, perfil IA, templates ou cálculo determinístico foi refeita.

## Arquitetura

IndexedDB → POST /transcribe autenticado → upload temporário validado → SHA-256 → reserva de AudioRecording no PostgreSQL → arquivo final no filesystem → confirmação STORED → processamento → monitoramento/Eden → reprodução pelo ADMIN.

- `audioStorageService`: driver filesystem com save, exists, getStream, delete, getMetadata, initialize e health. Arquivos são binários no volume; PostgreSQL nunca recebe BLOB.
- `audioRecordingService`: ownership, idempotência, reserva de metadata, confirmação de storage e controle de processamento.
- `audioRetentionService`: seleção de expirados, exclusão individual e limpeza paginada, com dry-run e execução explícita.
- `adminRecordings`: metadata e streaming autenticado/RBAC, incluindo Range.

A abstração permite um futuro driver remoto, mas esta fase aceita somente filesystem. `getStream()` permite implementar reprocessamento futuro sem nova captura. Não há reprocessamento automático em massa.

## Modelo AudioRecording e migration

Migration nova: `20261202000100_server_audio`. Não modifica migrations anteriores.

Campos: UUID id, recordingId único, doctorUserId (FK User), storageKey relativo único, originalFilename sanitizado, mimeType, sizeBytes Int, durationMs, sha256, status, examName/contextId, timestamps, retentionUntil nullable, deletedAt/deleteReason, processingToken/processingUntil.

Índices: recordingId único; storageKey único; `(doctorUserId, createdAt)`; `(deletedAt, retentionUntil)`. CHECK de status e tamanho positivo. Limite configurável máximo de 1.000 MB mantém sizeBytes compatível com Int PostgreSQL.

Não existe modelo persistente de transcrição na base atual. A ligação é pelo recordingId presente no registro de monitoramento e pela metadata serverAudio. O monitoramento/transcrições continua em memória; arquivos e AudioRecording sobrevivem ao reinício. O admin também possui uma lista de áudios persistidos para consultá-los sem depender desses logs temporários.

## Diretórios, permissões e escrita

Exemplo de chave gerada pelo servidor:

```text
2026/12/<doctorUserId>/<audioRecordingId>.webm
```

A chave é relativa a AUDIO_STORAGE_PATH. UUID do AudioRecording é gerado pelo servidor. recordingId e nome original nunca controlam o caminho. Nome original serve somente como metadata; API pública administrativa também omite storageKey e caminho físico.

Uploads temporários permanecem no diretório uploads já existente. A gravação permanente usa `.tmp-<uuid>` no mesmo diretório final, cópia, verificação de SHA, fsync do arquivo e rename atômico. Arquivos têm modo 0600; diretórios novos 0700. Chaves seguem whitelist estrita; traversal, caminhos absolutos e symlinks em componentes subordinados são rejeitados. Não há directory listing ou rota estática para o volume.

O backend permite audio/webm (inclusive parâmetro codecs), audio/ogg, audio/wav, audio/x-wav, audio/mp4 e audio/mpeg. A extensão final depende da whitelist MIME, nunca do filename. Não há antivírus nem validação completa de codec/decodificação: MIME declarado é validado contra whitelist; um upload silencioso ou que resulte em TRANSCRIPTION_EMPTY permanece preservado se validado e recebido.

## Consistência entre banco e filesystem

1. Upload completo é validado e hash calculado.
2. Reserva de metadata RECEIVED + audit é confirmada no banco, com chave/hash imutáveis pelo fluxo.
3. Transação bloqueia a linha (`SELECT FOR UPDATE`), grava/verifica arquivo final e confirma STORED + audit.
4. Só depois começa a chamada de transcrição. O provedor lê o upload temporário cujos bytes foram verificados contra o arquivo durável, evitando depender de um caminho público.

Se o processo cair após rename mas antes do commit STORED, a reserva RECEIVED continua e o retry confirma o arquivo já existente pelo hash. Se o arquivo estiver ausente, o mesmo upload pode concluir a gravação. Arquivo existente com hash diferente nunca é sobrescrito silenciosamente. Erros normais removem temporários em finally. Um kill/power loss pode deixar `.tmp-*`/uploads interrompidos; não são arquivos publicados e não são removidos por uma rotina agressiva nesta fase. Inspecionar/remover temporários abandonados somente com serviço parado e conferência operacional.

Não existe transação distribuída filesystem/PostgreSQL. A recuperação usa reservas e estados duráveis; os testes cobrem falhas de auditoria após rename e após unlink.

## Idempotência e estados

Com flag habilitada, recordingId precisa ser UUID e vem do mesmo registro IndexedDB. É enviado como campo multipart antes do arquivo. Clientes anteriores podem enviá-lo em monitoring.recordingId; se ambos existem, devem concordar. Campo ausente/inválido retorna erro e não chama IA. doctorUserId vem exclusivamente de request.user.id; campos extras como doctorUserId/storageKey são recusados.

- Mesmo ID/mesmo médico/mesmo hash, tamanho e MIME: mesma linha/chave/arquivo permanente; transcrição pode ser tentada novamente.
- Mesmo ID/outro usuário: 409 RECORDING_OWNERSHIP_CONFLICT e evento de segurança.
- Mesmo ID/conteúdo diferente: 409 RECORDING_CONTENT_MISMATCH.
- Retry após retenção: 410 RECORDING_AUDIO_DELETED; não ressuscita arquivo removido.
- Uploads concorrentes são serializados por linha; processamento simultâneo ativo responde 409 RECORDING_PROCESSING. O Blob local permanece disponível.

Estados: RECEIVED → STORED → PROCESSING → PROCESSED ou FAILED; retenção usa DELETING → DELETED. Uma lease de processamento de 10 minutos evita exclusão enquanto a requisição está ativa e permite recuperação após queda. processingToken identifica a tentativa; respostas tardias de tentativas anteriores não substituem estado da atual. Após lease expirar, uma nova tentativa pode assumir o processamento.

Falhas de transcrição, TRANSCRIPTION_EMPTY, filtro, medidas, comandos e callback de erro de inserção no Eden preservam o arquivo. O status indica falha. Áudio silencioso bloqueado no dispositivo antes do upload não cria registro no servidor.

## ENV e rollout

```env
SERVER_AUDIO_STORAGE_ENABLED=false
AUDIO_STORAGE_DRIVER=filesystem
AUDIO_STORAGE_PATH=/data/eden-voice/audio
AUDIO_RETENTION_DAYS=30
AUDIO_MAX_FILE_SIZE_MB=50
```

- Flag false é default: /transcribe mantém o comportamento anterior, inclusive limite antigo de 20 MB; campo recordingId adicional é aceito.
- Flag true: autenticação obrigatória, banco/schema disponíveis e storage gravável no startup. Erro de persistência bloqueia a IA e retorna código explícito. A extensão preserva o Blob e permite retry; erros transitórios de storage entram no mecanismo limitado de retry já existente.
- AUDIO_RETENTION_DAYS=0: retentionUntil=null, sem exclusão automática.
- Limite do backend habilitado é AUDIO_MAX_FILE_SIZE_MB (default 50 MB). O bridge da extensão mantém seu limite anterior de 20 MB; proxy/reverse proxy também precisa permitir o tamanho utilizado. Esta fase não aumenta silenciosamente o limite local de gravação/upload.
- Configurações são lidas no startup; reiniciar backend após alterar ENV. Retenção é calculada na criação e não é prorrogada por retries nem alterada retroativamente ao mudar a ENV.

## Endpoints ADMIN

| Endpoint | Comportamento |
|---|---|
| GET /admin/recordings?page=1 | Metadata paginada, 50 por página; filtro opcional recordingId |
| GET /admin/recordings/:id | Metadata, médico, exame e retenção, sem storageKey/path |
| GET /admin/recordings/:id/audio | Stream protegido por sessão opaca + ADMIN |
| GET /admin/transcription-logs | Monitoramento existente acessível à sessão opaca ADMIN |
| GET /health/audio-storage | Estado do storage sem expor caminho |

Streaming aceita um Range de bytes fechado, aberto ou sufixo. Respostas 206 têm Content-Range e Content-Length; ranges inválidos/múltiplos retornam 416. Headers: Accept-Ranges: bytes, Cache-Control: private, no-store e X-Content-Type-Options: nosniff. Sem autenticação: 401; DOCTOR: 403; áudio removido: 410. Não existe URL pública/token em query string.

## Admin e player

Detalhes da transcrição mostram Áudio original, duração, tamanho, formato, status, retenção e Reproduzir. Registros anteriores mostram Áudio não disponível. A biblioteca Áudios recebidos no servidor exibe os 50 mais recentes independentemente do histórico em memória; API oferece paginação.

O admin usa a conta ADMIN já existente na seção Usuários / Médicos. O player faz fetch com Bearer e cria uma URL blob local ao navegador; não utiliza caminho físico nem URL pública do servidor. O download tem tamanho limitado pelo upload máximo. Seek ocorre no blob local; clientes que usam o endpoint diretamente também têm Range. Logout interrompe o player e revoga a URL blob imediatamente; respostas atrasadas não são anexadas à nova sessão. O refresh periódico não interrompe reprodução carregada.

Login legado de monitoramento continua válido para suas funções anteriores, mas não autoriza reprodução: é necessária a conta ADMIN auditável. Metadata de retenção é consultada novamente ao reproduzir; após exclusão a UI informa data/motivo. Nenhuma alteração no mecanismo de autenticação/sessões.

## Monitoramento e auditoria

`serverAudio` inclui persisted, audioRecordingId, recordingId, sizeBytes, mimeType, durationMs, status, retentionUntil e estado de exclusão. Dados são derivados do servidor; callback do cliente não altera o vínculo recordingId quando há áudio persistido. Prompts/versões, comandos e medidas continuam no mesmo registro de monitoramento.

Eventos: AUDIO_RECORDING_RECEIVED, AUDIO_RECORDING_STORED, RECORDING_OWNERSHIP_CONFLICT, ADMIN_AUDIO_ACCESSED e RECORDING_DELETED_RETENTION. Metadata contém IDs, tamanho, formato ou retenção; nunca bytes, texto de áudio, tokens ou paths. Cada request de streaming autorizado é auditado antes do envio, inclusive requisições de Range; erro de auditoria bloqueia o stream.

## Retenção e comandos manuais

```sh
cd backend
npm run audio:cleanup -- --dry-run
npm run audio:cleanup -- --execute
```

Sem um desses argumentos, o comando recusa executar. Dry-run lista IDs, recordingIds, tamanhos e resumo sem excluir/modificar dados. Execute exige storage habilitado e a mesma DATABASE_URL/AUDIO_STORAGE_PATH do ambiente escolhido. Não foi configurado cron.

O serviço busca expirados em lotes de 100, ignorando leases ativas. Marca intenção DELETING em transação antes de remover o arquivo; depois confirma deletedAt, deleteReason=RETENTION, DELETED e auditoria transacional. Falha de unlink ou de confirmação mantém DELETING e pode ser retomada; arquivo já ausente é tratado de forma idempotente. O registro PostgreSQL nunca é apagado. Resumo contém count, sizeBytes, deleted e failed; falhas produzem exit code não zero.

## Health e startup

Startup habilitado cria diretório quando permitido, testa escrita/fsync/leitura/exclusão de um pequeno probe e verifica a tabela AudioRecording. Falha cedo se banco/migration/storage não estiverem disponíveis. O probe não contém áudio.

`/health/audio-storage` verifica acesso read/write/search ao diretório sem criar arquivo por request. Retorna ok, unavailable (503) ou disabled. Esse check não mede espaço livre; erro real de escrita, incluindo disco cheio, continua bloqueando transcrição. Os endpoints /health e /health/database existentes permanecem compatíveis.

## Docker, volume e backup

Dockerfile prepara `/data/eden-voice/audio` para o usuário node e declara VOLUME. **Monte um volume nomeado/bind persistente antes de habilitar a feature.** Não dependa de camada descartável do container nem de volumes anônimos sem gestão. Em EasyPanel, configurar o mount nesse destino e garantir permissões para UID/GID do usuário node (normalmente 1000:1000 na imagem).

Exemplo conceitual de Compose:

```yaml
services:
  backend:
    build: ./backend
    environment:
      SERVER_AUDIO_STORAGE_ENABLED: "true"
      AUDIO_STORAGE_DRIVER: filesystem
      AUDIO_STORAGE_PATH: /data/eden-voice/audio
      AUDIO_RETENTION_DAYS: "30"
      AUDIO_MAX_FILE_SIZE_MB: "50"
    volumes:
      - eden_voice_audio:/data/eden-voice/audio
volumes:
  eden_voice_audio:
```

Adicionar DATABASE_URL, credenciais e flags já existentes pelo mecanismo seguro do deploy. Antes da ativação: instalar dependências, gerar Prisma Client e executar `npm run db:migrate` no ambiente correto.

Backup de PostgreSQL e backup do volume de áudio são componentes separados. Planejar snapshots/restauração consistentes, preservando storageKey, arquivos e permissões; verificar restauração num ambiente isolado. Nenhum backup próprio foi implementado em Node. Não executar cleanup durante restauração/reconciliação sem revisão.

## Erros

AUDIO_STORAGE_DISABLED, AUDIO_STORAGE_UNAVAILABLE, AUDIO_STORAGE_WRITE_FAILED, AUDIO_STORAGE_READ_FAILED, AUDIO_STORAGE_DELETE_FAILED, AUDIO_FILE_TOO_LARGE, AUDIO_MIME_NOT_ALLOWED, RECORDING_OWNERSHIP_CONFLICT, RECORDING_CONTENT_MISMATCH, RECORDING_NOT_FOUND, RECORDING_AUDIO_DELETED. Adicionais: RECORDING_ID_INVALID e RECORDING_PROCESSING. Mensagens públicas não incluem paths ou erros brutos do filesystem.

## Testes e resultados

- Prisma generate/validate e git diff --check aprovados.
- Suíte principal: 286 testes aprovados.
- Fase 6: 18 testes agrupados aprovados, cobrindo os cenários obrigatórios de storage/metadata/ownership/hash/idempotência/concorrência/limites/falhas/Range/RBAC/auditoria/retenção/temporários/traversal e comandos CLI.
- Regressões Fases 1–5: 125 testes aprovados na rodada ampla; a fixture antiga de monitoramento precisou carregar o novo módulo audio.js e passou na reexecução (126 cenários ao todo).
- Teste integrado em Chrome: salva Blob no IndexedDB, envia pelo apiBridge real, confirma arquivo/linha antes do provedor simulado, utiliza perfil/prompt v1, filtro clínico, comando pessoal e volume determinístico, insere no TipTap real e reproduz o WAV original no admin. Tudo ligado pelo mesmo recordingId.
- Testes simulam falha de auditoria depois do rename e depois do unlink; retries recuperam estado sem duplicar arquivos/linhas ou eventos de exclusão.
- Somente banco, schemas e arquivos descartáveis. Não houve upload clínico real, IA externa ou implantação em produção.

Comandos: `npm test`; `TEST_DATABASE_URL=... npm run test:phase6`; suites existentes de banco, auth, medical commands, personalização IA, browser, áudio e monitoramento. TEST_DATABASE_URL deve apontar exclusivamente para PostgreSQL de teste; suites de navegador exigem Chrome/Chromium. As migrations foram aplicadas somente nesse ambiente descartável.

## Homologação

1. Aplicar migration nova, mantendo SERVER_AUDIO_STORAGE_ENABLED=false.
2. Configurar volume persistente, permissões, limites do proxy e backups separados.
3. Habilitar flag, reiniciar backend e verificar /health/database e /health/audio-storage.
4. Login do médico piloto, gravar no Eden e confirmar Blob no histórico local.
5. Transcrever; conferir recordingId, médico, SHA/tamanho, status e retenção no admin.
6. Conferir versões de prompts, filtro, comandos pessoais, medidas/volume e inserção no Eden.
7. Entrar com conta ADMIN e reproduzir o áudio original; confirmar ADMIN_AUDIO_ACCESSED.
8. Reenviar o mesmo recordingId/áudio; confirmar mesma linha/chave. Testar mismatch e outro médico em ambiente de teste.
9. Simular falha do provedor/storage; conferir preservação após storage e bloqueio antes da IA quando persistência falha.
10. Reiniciar container mantendo volume e banco; conferir áudio pela biblioteca persistente.
11. Em dados descartáveis, executar dry-run de retenção, revisar IDs e só então execute; confirmar tombstone/auditoria/410.
12. Homologar manualmente com o Eden/provedor reais antes do rollout amplo.

## Rollback e Fase 7

`SERVER_AUDIO_STORAGE_ENABLED=false` + restart restaura o /transcribe anterior. Não remover migrations, registros ou arquivos. Metadata existente continua consultável; streaming e exclusão ficam desabilitados pela flag, preservando arquivos. Reabilitar com o volume correto para reproduzir/limpar.

Nenhuma Fase 7 implementada. Não há S3, MinIO, AWS, replicação, worker distribuído, Redis, diarização, biometria, backup próprio ou reprocessamento automático em massa.
