/* Canonical error contract. The extension copy is checked byte-for-byte by tests. */
(() => {
  const messages = {
    AUTH_REQUIRED: ['Entre novamente', 'Seu áudio foi preservado. Entre novamente para continuar o processamento.'],
    AUTH_SESSION_EXPIRED: ['Sua sessão expirou', 'Seu áudio foi preservado. Entre novamente para continuar o processamento.'],
    AUTH_SESSION_REVOKED: ['Sua sessão foi encerrada', 'Seu áudio foi preservado. Entre novamente para continuar o processamento.'],
    AUTH_USER_DISABLED: ['Usuário inativo', 'Seu áudio foi preservado. Entre em contato com o administrador.'],
    AUDIO_STORAGE_UNAVAILABLE: ['Armazenamento indisponível', 'O áudio permanece no dispositivo. Tente novamente quando o servidor estiver disponível.'],
    AUDIO_STORAGE_WRITE_FAILED: ['Falha ao salvar no servidor', 'O áudio permanece no dispositivo. Tente novamente.'],
    AUDIO_FILE_TOO_LARGE: ['Áudio acima do limite', 'O arquivo excede o tamanho permitido pelo servidor. O áudio local foi preservado.'],
    AUDIO_MIME_NOT_ALLOWED: ['Formato não aceito', 'O formato enviado não é aceito pelo servidor. O áudio local foi preservado.'],
    RECORDING_CONTENT_MISMATCH: ['Gravação inconsistente', 'Este identificador já possui outro conteúdo no servidor. O áudio local foi preservado para revisão.'],
    RECORDING_OWNERSHIP_CONFLICT: ['Gravação indisponível nesta sessão', 'Confira a conta utilizada. O áudio local foi preservado.'],
    RECORDING_PROCESSING: ['Gravação em processamento', 'Aguarde a tentativa anterior e tente novamente.'],
    RECORDING_AUDIO_DELETED: ['Áudio removido por retenção', 'O registro foi preservado, mas o arquivo foi removido do servidor.'],
    AUDIO_EMPTY: ['Gravação vazia', 'Nenhum áudio foi capturado. Verifique o microfone e grave novamente.'],
    AUDIO_TOO_SHORT: ['Gravação muito curta', 'Grave por pelo menos meio segundo antes de finalizar.'],
    AUDIO_SILENT: ['Nenhuma fala foi detectada', 'A gravação foi concluída, mas não detectamos áudio suficiente. Verifique se o microfone está conectado, selecionado corretamente e sem mudo antes de gravar novamente.'],
    AUDIO_TRACK_MUTED: ['Microfone sem áudio', 'O microfone selecionado não está enviando som. Verifique se ele está ativado e sem mudo.'],
    AUDIO_TRACK_ENDED: ['Microfone desconectado', 'A captura do microfone foi interrompida. Verifique a conexão antes de gravar novamente.'],
    AUDIO_DECODE_FAILED: ['Não foi possível analisar o áudio', 'A análise local não está disponível. Você pode ouvir a gravação e tentar transcrever.'],
    NETWORK_OFFLINE: ['Sem conexão com a internet', 'O áudio foi preservado localmente. Quando a conexão voltar, você poderá reprocessar a gravação.'],
    RATE_LIMIT: ['Serviço temporariamente ocupado', 'Aguarde um pouco antes de tentar novamente.'],
    NETWORK_ERROR: ['Sem conexão com o serviço', 'Seu áudio foi preservado e pode ser processado novamente. Verifique a conexão e tente novamente.'],
    TRANSCRIPTION_TIMEOUT: ['A transcrição demorou demais', 'Seu áudio foi preservado. Tente novamente em instantes.'],
    TRANSCRIPTION_EMPTY: ['Não foi possível reconhecer a fala', 'O áudio foi gravado, mas não foi possível compreender fala humana suficiente para gerar a transcrição. Ouça a gravação ou grave novamente.'],
    CLINICAL_FILTER_ERROR: ['Falha no filtro clínico', 'A transcrição foi preservada para revisão. Tente novamente.'],
    MEASUREMENT_REVIEW_REQUIRED: ['Confira a medida no ditado', 'O trecho foi preservado no histórico. Ouça a gravação e confirme os valores antes de inserir o laudo.'],
    MEASUREMENT_PARSER_ERROR: ['Falha no processamento das medidas', 'A transcrição foi preservada. Revise as medidas antes de continuar.'],
    EDEN_INSERTION_ERROR: ['Não foi possível inserir o texto no Eden', 'O áudio e a transcrição foram preservados. Confira o exame aberto antes de tentar novamente.'],
    EDEN_SUBMISSION_ERROR: ['Texto inserido; envio pendente', 'Envie pelo Eden manualmente após conferir o laudo. O áudio e o texto foram preservados.'],
    CONTEXT_INVALIDATED: ['Recarregue a página', 'A extensão foi atualizada. O áudio permanece salvo; recarregue a página e abra o histórico.'],
    EDITOR_BUSY: ['Outro ditado está sendo inserido', 'Aguarde a conclusão e tente novamente.'],
    INSERTION_UNCONFIRMED: ['Confira o texto no Eden', 'O conteúdo do editor mudou. Confira o laudo e envie pelo Eden manualmente.'],
    SUBMIT_UNCONFIRMED: ['Confira o relatório no Eden', 'O envio anterior não foi confirmado. Confira o relatório antes de reenviar.'],
    EXAM_CONTEXT_CHANGED: ['Confira o contexto clínico', 'O ditado e o exame indicam especialidades diferentes. Revise o texto antes de continuar.'],
    EXAM_CONTEXT_AMBIGUOUS: ['Confira o contexto clínico', 'O contexto clínico do exame não pôde ser confirmado. Revise o texto antes de continuar.'],
    CONTEXT_MISMATCH: ['Confira o paciente e o exame', 'Abra o exame original desta gravação antes de tentar novamente.'],
    EXAM_IDENTITY_UNAVAILABLE: ['Não foi possível confirmar o exame aberto', 'O texto preparado fica no histórico. Com o exame original aberto, use Verificar exame novamente.'],
    EDITOR_CONTEXT_UNAVAILABLE: ['Não foi possível confirmar o editor do exame', 'Abra o editor no exame original e verifique novamente para inserir o texto preparado.'],
    COMMAND_PROCESSING_FAILED: ['Falha nos comandos médicos', 'A transcrição foi preservada. Tente novamente.'],
    PROCESS_FAILED: ['Não foi possível concluir o processamento', 'Confira o histórico e tente novamente.'],
  };
  for (const code of ['BACKEND_502', 'BACKEND_503', 'BACKEND_504', 'PROXY_ERROR']) messages[code] = ['Serviço de transcrição temporariamente indisponível', 'Seu áudio foi preservado e pode ser processado novamente. Tente novamente em instantes.'];
  const domain = code => typeof code === 'string' && Object.hasOwn(messages, code) && !/^(?:BACKEND_|HTTP_|PROXY_ERROR$|PROCESS_FAILED$)/u.test(code);
  function resolveProcessingCode({ codes = [], upstream = [], status, fallback } = {}) {
    return codes.find(domain) || upstream.find(domain)
      || (status === 429 ? 'RATE_LIMIT' : [502, 503, 504].includes(status) ? `BACKEND_${status}` : fallback || (status ? `HTTP_${status}` : undefined));
  }
  const actionFor = code => ['TRANSCRIPTION_EMPTY', 'AUDIO_SILENT', 'AUDIO_TOO_SHORT', 'AUDIO_EMPTY', 'AUDIO_TRACK_MUTED', 'AUDIO_TRACK_ENDED', 'AUDIO_DECODE_FAILED'].includes(code) ? 'record_again' : 'retry';
  function getUserFriendlyError(error = {}) {
    const code = error.code === 'CONTEXT_MISMATCH' && error.technical?.reason === 'EXAM_IDENTITY_UNAVAILABLE' ? 'EXAM_IDENTITY_UNAVAILABLE' : error.code;
    const [title, message] = messages[code] || messages.PROCESS_FAILED;
    if (code === 'EXAM_IDENTITY_UNAVAILABLE' && error.technical?.reason === 'ORIGINAL_IDENTITY_INSUFFICIENT') {
      return { title, message: 'A gravação não tem uma identidade original suficiente. O texto preparado fica no histórico para revisão.' };
    }
    return { title, message, primaryAction: actionFor(code) };
  }
  function createProcessingError(stage, error = {}) {
    if (!['authentication', 'capture', 'microphone', 'recording', 'storage', 'audio_storage', 'audio_validation', 'transcription', 'clinical_filter', 'measurements', 'commands', 'command-processing', 'insertion', 'eden-editor', 'eden_submission', 'context', 'recovery'].includes(stage)) stage = 'unknown';
    const aliases = { HTTP_502: 'BACKEND_502', HTTP_503: 'BACKEND_503', HTTP_504: 'BACKEND_504', TIMEOUT: 'TRANSCRIPTION_TIMEOUT', FILTER_FAILED: 'CLINICAL_FILTER_ERROR', INVALID_BLOB: 'AUDIO_EMPTY' };
    const code = resolveProcessingCode({ codes: [aliases[error.code] || error.code], upstream: [error.upstreamCode, error.technical?.upstreamCode], status: error.technical?.httpStatus, fallback: aliases[error.code] || error.code }) || (error.name === 'AbortError' ? 'TRANSCRIPTION_TIMEOUT' : stage === 'eden_submission' ? 'EDEN_SUBMISSION_ERROR' : stage === 'eden-editor' || stage === 'insertion' ? 'EDEN_INSERTION_ERROR' : 'PROCESS_FAILED');
    const friendly = getUserFriendlyError({ code, technical: error.technical });
    const technical = {};
    for (const key of ['httpStatus', 'upstreamStatus']) if (Number.isInteger(error.technical?.[key])) technical[key] = error.technical[key];
    for (const key of ['upstreamCode', 'requestId', 'originalErrorCode', 'resolvedErrorCode']) if (/^[\w.-]{1,100}$/.test(error.technical?.[key] || '')) technical[key] = error.technical[key];
    if (['PATIENT_CHANGED', 'EXAM_CHANGED', 'ACCESSION_CHANGED', 'STUDY_CHANGED', 'EXAM_CONTEXT_CHANGED', 'EXAM_CONTEXT_AMBIGUOUS', 'EXAM_IDENTITY_UNAVAILABLE',
      'MISMATCH_PATIENT', 'MISMATCH_EXAM', 'ORIGINAL_IDENTITY_INSUFFICIENT', 'CURRENT_IDENTITY_INSUFFICIENT', 'NO_SHARED_EXAM_IDENTIFIER'].includes(error.technical?.reason)) technical.reason = error.technical.reason;
    if (['CONTEXT_MISMATCH', 'EXAM_IDENTITY_UNAVAILABLE', 'EDITOR_CONTEXT_UNAVAILABLE', 'EXAM_CONTEXT_CHANGED', 'EXAM_CONTEXT_AMBIGUOUS'].includes(code)) {
      const { contextReason, contextCheck } = error.technical || {};
      if ((technical.reason && technical.reason === contextReason) || ['SESSION_CHANGED', 'OPERATION_INACTIVE', 'EDITOR_CONTEXT_NOT_CAPTURED', 'EDITOR_CONTEXT_UNAVAILABLE',
        'EDITOR_CHANGED', 'URL_CHANGED', 'EXAM_SELECTOR_CHANGED', 'SAVED_PATIENT_MISSING', 'SAVED_EXAM_MISSING',
        'CURRENT_PATIENT_MISSING', 'PATIENT_CHANGED', 'CURRENT_EXAM_MISSING', 'EXAM_CHANGED'].includes(contextReason)) {
        technical.contextReason = contextReason;
      }
      if (['AFTER_TRANSCRIPTION', 'REVALIDATE_EXAM_IDENTITY', 'BEFORE_INSERTION', 'BEFORE_SUBMISSION'].includes(contextCheck)) {
        technical.contextCheck = contextCheck;
      }
    }
    return { stage, code, title: friendly.title, userMessage: friendly.message, message: `${friendly.title}. ${friendly.message}`, technical, timestamp: typeof error.timestamp === 'string' && Number.isFinite(Date.parse(error.timestamp)) ? error.timestamp : new Date().toISOString() };
  }
  globalThis.EdenVoice ||= {};
  Object.assign(globalThis.EdenVoice, { getUserFriendlyError, createProcessingError, resolveProcessingCode, isKnownProcessingCode: code => Object.hasOwn(messages, code) });
})();
