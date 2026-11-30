# Diagnóstico de áudio e monitoramento do Eden Voice

Implementação sobre MediaRecorder, AudioStore/IndexedDB, RecordingProcessor, histórico local e `/transcribe`. Sem mudança de CSP do PACS, de retenção do áudio ou das regras médicas. `scripts/` e `extension-distribution/` não foram alterados.

## Decisão local

1. Inspeciona a track antes de gravar: enabled, muted, readyState, sampleRate, channelCount e disponibilidade de deviceId, sem armazenar o identificador.
2. Um AnalyserNode lê amostras a cada 100 ms, calcula RMS/pico e atualiza o medidor. Após 5 segundos sem sinal, avisa discretamente. Não interrompe a gravação. Pausas e AudioContext suspenso não contam como silêncio.
3. Ao finalizar, captura o estado da track antes de encerrá-la voluntariamente e salva o Blob na origem da extensão.
4. Decodifica o arquivo e calcula RMS/pico sobre todos os canais e amostras. Salva o diagnóstico no mesmo registro.
5. Somente áudio inequivocamente inválido bloqueia `/transcribe`. O erro local fica em `processing.lastError`, com stage `audio_validation`. O arquivo não é apagado.

Configuração em `extension/services/audioDiagnostics.js`:

| Parâmetro | Valor | Uso |
| --- | --- | --- |
| MIN_DURATION_MS | 500 ms | Menos que isso: AUDIO_TOO_SHORT |
| MIN_BLOB_BYTES | 1000 bytes | Indicador smallBlob; não bloqueia sozinho |
| SILENCE_RMS_THRESHOLD | 0.00001 | Aproximadamente −100 dBFS |
| SILENCE_PEAK_THRESHOLD | 0.0001 | Aproximadamente −80 dBFS |
| SILENCE_WARNING_MS | 5000 ms | Aviso durante a captura |
| DECODE_TIMEOUT_MS | 8000 ms | Limite da análise local |

Silêncio requer **RMS e pico abaixo dos respectivos limites**. Tamanho positivo não comprova sinal. Arquivo de zero bytes é AUDIO_EMPTY. Fala baixa e qualquer sinal acima de um dos limites seguem para a API. Uma track encerrada/mutada ao final não invalida fala útil anteriormente capturada. Se a decodificação falhar, o diagnóstico é `decode_failed`, código AUDIO_DECODE_FAILED e `valid: true`: aqui valid significa que a transcrição pode ser tentada, não que a presença de fala foi comprovada. O checkpoint fica como desconhecido.

A análise de energia não é reconhecimento de fala: ruído também pode ter energia. Um diagnóstico `ok` responde que existe sinal acima do piso conservador; não garante inteligibilidade.

## Causas e mensagens

- AUDIO_SILENT: análise local encontrou silêncio inequívoco. Não envia para `/transcribe`; oferece reprodução, nova gravação e manutenção no histórico. Reprocessar não aparece como ação principal.
- TRANSCRIPTION_EMPTY: a transcrição foi tentada e nenhuma fala foi reconhecida. O código permanece específico mesmo quando a resposta usa HTTP 502. Permite ouvir e tentar novamente.
- BACKEND_502: indisponibilidade HTTP do serviço, distinta de TRANSCRIPTION_EMPTY. Não conclui que o áudio era silencioso. Preserva o áudio e oferece nova tentativa.
- NETWORK_OFFLINE / NETWORK_ERROR / TRANSCRIPTION_TIMEOUT: causas independentes de falha de reconhecimento.
- CLINICAL_FILTER_ERROR / MEASUREMENT_PARSER_ERROR / COMMAND_PROCESSING_FAILED / EDEN_INSERTION_ERROR: falhas nas respectivas etapas.
- EDEN_SUBMISSION_ERROR: texto já inserido, mas envio do relatório pendente; orienta envio manual, preservando as proteções contra duplicação.

`backend/public/errorMessages.js` é o mapper canônico, servido para o admin e importado no backend. `extension/utils/errorMessages.js` contém a mesma fonte para execução offline em MV3. Um teste compara os arquivos byte a byte. Ao mudar o mapper, atualizar ambas as cópias; não há dependência da rede para obter a mensagem.

`createProcessingError(stage, error)` produz `{ stage, code, title, userMessage, message, technical, timestamp }`. `message` permanece por compatibilidade. O cliente preserva etapa/código/timestamp dos erros estruturados do backend e manda essa estrutura no callback de monitoramento. O admin consome a estrutura e o mesmo mapper. Detalhes técnicos admitem somente HTTP status, upstream status/code e requestId; não incluem headers, tokens, stack ou conteúdo da resposta do proxy.

## Transporte e armazenamento

- `/transcribe` aceita um campo multipart adicional `monitoring` com diagnóstico, Recording ID, tentativas e checkpoints. O áudio continua usando o envio temporário de transcrição e a exclusão já existentes.
- `/transcribe/:logId/status` recebe a causa estruturada, o estado final local e, quando disponível, o resultado clínico atualizado por reprocessamento local. Esse resultado usa uma allowlist própria e só é aceito no callback autorizado; sincroniza texto final, filtro, comandos e medidas, sem áudio bruto. A autorização de conclusão usa token e o callback retorna um novo token para permitir atualizações posteriores após reprocessamento; o token anterior deixa de valer. Tokens não aparecem nos logs administrativos.
- `/monitoring` recebe somente metadados quando não existe log remoto, como silêncio local, offline ou proxy indisponível. Uma allowlist descarta Blob, deviceId e propriedades não previstas. `eventId` torna o reenvio do mesmo resultado idempotente.
- Falhas no envio de monitoramento ficam marcadas localmente como `monitoringPending`. São reenviadas ao inicializar a extensão e no evento online. Não bloqueiam permanentemente o processamento; a chamada tem timeout de 5 segundos.
- `attemptCount` é a quantidade exibida de tentativas. O campo legado `retryCount` continua contabilizando falhas, preservando compatibilidade.
- O admin não acessa IndexedDB de outro dispositivo nem oferece reprocessamento remoto de áudio local.
- O storage administrativo continua sendo o existente: até 100 registros **em memória do backend**. Reiniciar o servidor perde esses registros. Não foi criada persistência de áudio clínico nem nova base de dados.
- Metadados pendentes exigem navegador/extensão abertos para envio. Se apenas o servidor voltar, sem evento online, serão reenviados na próxima inicialização da extensão.

## Player

O histórico e o painel de ditado usam diretamente `storage/player.html`, na origem chrome-extension, que lê o áudio do IndexedDB da extensão. Não criam Blob URLs no contexto do PACS. Há também link para abrir o player em nova aba se o iframe não carregar. Nenhum header ou CSP do Eden é modificado.

## Admin

Resumo: status, paciente, exame/contexto/resolução, duração/tamanho/tempo de transcrição, Recording ID, tentativas, última tentativa e estado de reprocessamento recebido. Médico aparece como “Não disponível” quando não existe identificação no modelo atual; nenhum token do Eden é inspecionado para tentar inferir usuário.

Diagnóstico: status legível, duração, bytes, MIME, enabled/muted/readyState e RMS/pico em detalhes expansíveis.

Filtro: `clinicalFilter.mode`, fallbackReason, contagem de incluídos/ignorados e texto/motivo de cada segmento de `filterDetails.segments`. Compatibilidade com registros sem esses campos.

Comandos: aplicados e candidatos não aplicados/negados, id, label, alias, detectedText, negated, execute e replacement. O detector e as regras não foram alterados.

Medidas: estrutura, dimensões/unidade, eixos quando disponíveis e volume. O store adiciona `calculation` para observabilidade usando as regras existentes: calculated, formula, factor, inputValues/inputUnit, result/unit e reason quando não calculado. O parser e o calculador não foram alterados.

Checkpoints: captura, storage, validação, transcrição, filtro clínico, medidas, comandos, inserção e eventual falha de envio. Há status, tentativa, timestamp e código na falha. Registros antigos mostram “Não disponível”.

## Modelo do registro administrativo

Exemplo resumido; campos legados são mantidos, e novos campos são opcionais:

```json
{
  "id": "log-id-do-backend",
  "recordingId": "id-local-da-gravacao",
  "timestamp": "2026-11-10T00:00:00.000Z",
  "patient": { "name": "Paciente de teste", "gender": "Feminino", "age": "42 anos" },
  "exam": { "name": "Abdome", "contextId": "abdome", "contextLabel": "Abdome", "resolution": "automatic" },
  "audio": {
    "durationSeconds": 5.2,
    "durationMs": 5200,
    "sizeBytes": 123456,
    "mimeType": "audio/webm;codecs=opus",
    "diagnostics": {
      "status": "ok",
      "valid": true,
      "signal": { "rms": 0.012, "peak": 0.18, "hasUsefulSignal": true },
      "track": { "enabled": true, "muted": false, "readyState": "live", "sampleRate": 48000, "channelCount": 1 }
    }
  },
  "transcription": { "originalText": "Rim direito 11 longitudinal, 4,3 AP, 4,8 transversal.", "durationMs": 950 },
  "clinicalFilter": {
    "mode": "deterministic_fallback",
    "fallbackReason": "AI_CLASSIFIER_TIMEOUT",
    "segments": [{ "id": 0, "include": true, "reason": "clinical_measurement" }]
  },
  "filterDetails": {
    "includedSegments": 1,
    "ignoredSegments": 0,
    "segments": [{ "text": "Rim direito 11 longitudinal, 4,3 AP, 4,8 transversal.", "includeInReport": true, "reason": "clinical_measurement" }]
  },
  "commands": [],
  "commandCandidates": [],
  "measurements": [{
    "structure": "rim_direito",
    "values": [11, 4.3, 4.8],
    "unit": "cm",
    "volume": 118.7,
    "volumeUnit": "cm³",
    "calculation": {
      "calculated": true,
      "formula": "ellipsoid",
      "factor": 0.523,
      "inputValues": [11, 4.3, 4.8],
      "inputUnit": "cm",
      "result": 118.7,
      "unit": "cm³",
      "reason": null
    }
  }],
  "insertion": { "success": true, "insertedAt": "2026-11-10T00:00:07.000Z" },
  "processing": {
    "status": "success",
    "attemptCount": 2,
    "retryCount": 1,
    "lastAttemptAt": "2026-11-10T00:00:05.000Z",
    "autoRetryable": false,
    "checkpoints": [
      { "stage": "capture", "status": "success", "timestamp": "2026-11-10T00:00:00.000Z" },
      { "stage": "storage", "status": "success", "timestamp": "2026-11-10T00:00:00.000Z" },
      { "stage": "transcription", "status": "failed", "code": "BACKEND_502", "attempt": 1 },
      { "stage": "audio_validation", "status": "success", "attempt": 2 },
      { "stage": "transcription", "status": "success", "attempt": 2 },
      { "stage": "clinical_filter", "status": "success", "attempt": 2 },
      { "stage": "measurements", "status": "success", "attempt": 2 },
      { "stage": "commands", "status": "success", "attempt": 2 },
      { "stage": "insertion", "status": "success", "attempt": 2 }
    ]
  },
  "status": "success",
  "error": null
}
```

Exemplo de erro compartilhado:

```json
{
  "stage": "transcription",
  "code": "BACKEND_502",
  "title": "Serviço de transcrição temporariamente indisponível",
  "userMessage": "Seu áudio foi preservado e pode ser processado novamente. Tente novamente em instantes.",
  "message": "Serviço de transcrição temporariamente indisponível. Seu áudio foi preservado e pode ser processado novamente. Tente novamente em instantes.",
  "technical": { "httpStatus": 502 },
  "timestamp": "2026-11-10T00:00:00.000Z"
}
```

## Validação

- `npm test --prefix backend`: 239 testes aprovados, incluindo 20 novos testes de diagnóstico/contrato/integração HTTP.
- `npm run test:audio --prefix backend`: 30 testes aprovados, incluindo extensão MV3 instalada, IndexedDB real, decodificação real de WAV com sinal e silêncio, preservação e bloqueio do upload, e reprodução sob `media-src 'none'`.
- `npm run test:monitoring --prefix backend`: 1 teste visual aprovado, com IA, fallback, trechos, comandos, medidas/volume, checkpoints, código HTTP e registros antigos.
- `npm run test:browser --prefix backend`: 44 testes aprovados, incluindo MediaRecorder com microfone simulado, TipTap real, reprocessamento e mensagens de erro amigáveis.
- Total: **314 testes aprovados**, sem falhas ou skips.
- `git diff --check`: aprovado.

Os testes de navegador precisaram rodar fora do sandbox por bloqueio de lançamento do Chrome e de servidores localhost. Nenhum teste chamou serviços reais de transcrição/IA. Os fixtures de inserção foram ajustados para frases clínicas explícitas, pois frases genéricas eram descartadas pelo filtro já existente; gravações curtas usadas nos testes passaram a respeitar o mínimo de 500 ms.

## Arquivos criados

- `extension/services/audioDiagnostics.js`
- `extension/utils/errorMessages.js`
- `backend/public/errorMessages.js`
- `backend/src/services/monitoringMetadata.js`
- `backend/test/audioDiagnostics.test.js`
- `backend/test/adminMonitoring.test.js`
- `docs/audio-diagnostics-monitoring.md`

## Arquivos alterados

- `extension/manifest.json`
- `extension/content/recorder.js`
- `extension/content/content.js`
- `extension/content/ui.js`
- `extension/content/monitoring.js`
- `extension/content/apiClient.js`
- `extension/background/apiBridge.js`
- `extension/services/recordingProcessor.js`
- `extension/services/commandProcessor.generated.js` — apenas sinalização de falha de medidas e remoção de valores clínicos dos logs técnicos.
- `extension/styles/content.css`
- `backend/src/app.js`
- `backend/src/routes/transcribe.js`
- `backend/src/routes/admin.js`
- `backend/src/services/transcriptionLogStore.js`
- `backend/src/services/clinicalPipeline.js` — apenas sinalização de falha de medidas e remoção de valores clínicos dos logs técnicos.
- `backend/public/admin.js`
- `backend/public/admin.html`
- `backend/public/admin.css`
- `backend/package.json`
- `backend/test/audioRecovery.test.js`
- `backend/test/browser.test.js`
- `backend/test/extensionStorage.test.js`

Permanecem intactos: MEDICAL_COMMANDS, medicalCommandDetector, measurementParser, measurementCalculator, clinicalSegmentClassifier, commandProcessor, edenEditor, audioStore e as duas pastas de publicação. Nenhum publish/deploy foi executado.
