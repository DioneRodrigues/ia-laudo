import { audioError, AUDIO_FORMATS, hashFile } from '../services/audioStorageService.js';
import { recordingId as validateRecordingId, publicRecording } from '../services/audioRecordingService.js';
import { createProcessingError, sanitizeMonitoring } from '../services/monitoringMetadata.js';
import { prepareClinicalDictationWithAI } from '../services/aiClinicalPipeline.js';
import { applicableMedicalCommands, resolveExamContext, resolveExamMetadata } from '../config/examCatalog.js';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createMedicalCommandProcessor } from '../services/commandProcessor.js';
import { pipeline } from 'node:stream/promises';

const formats = new Map([
  ['audio/webm', 'webm'], ['video/webm', 'webm'], ['audio/ogg', 'ogg'],
  ['audio/mp4', 'mp4'], ['audio/mpeg', 'mp3'], ['audio/wav', 'wav'], ['audio/x-wav', 'wav'],
]);
const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const safeDiagnostic = (value) => typeof value === 'string' && /^[\w.-]{1,100}$/u.test(value) ? value : undefined;

function getSafeProviderMessage(status) {
  if (status === 400) return 'A API de transcrição rejeitou os parâmetros enviados. Verifique o modelo e o contexto médico.';
  if (status === 401) return 'A autenticação da API de transcrição falhou. Verifique OPENAI_API_KEY no backend.';
  if (status === 403) return 'A conta da API não tem acesso ao modelo de transcrição configurado.';
  if (status === 404) return 'O modelo de transcrição configurado não foi encontrado ou não está disponível para a conta.';
  if (status === 429) return 'A API de transcrição atingiu o limite de uso ou de requisições. Verifique quota e billing.';
  if (status >= 500) return `A API de transcrição retornou erro temporário (HTTP ${status}). Tente novamente.`;
  return `A API de transcrição recusou a solicitação (HTTP ${status}).`;
}

export function getTranscriptionFailureDiagnostics(error) {
  const headers = error?.headers;
  let requestId;
  try { requestId = headers?.get?.('x-request-id') || error?._request_id || error?.request_id; } catch { /* sem diagnóstico de headers */ }
  return Object.fromEntries(Object.entries({
    errorName: safeDiagnostic(error?.name),
    errorCode: safeDiagnostic(error?.code),
    upstreamCode: safeDiagnostic(error?.upstreamCode ?? error?.error?.code),
    causeCode: safeDiagnostic(error?.cause?.code),
    upstreamStatus: Number.isInteger(error?.status) ? error.status : undefined,
    upstreamType: safeDiagnostic(error?.type),
    upstreamParam: safeDiagnostic(error?.param),
    upstreamRequestId: safeDiagnostic(requestId),
  }).filter(([, value]) => value !== undefined));
}

export default async function transcribeRoutes(app, { recordings, uploadsDir, transcribeAudio, processMedicalCommands, commandRuntime, processingContexts, logStore, classifyClinicalSegments, clinicalFilterConfig }) {
  app.post('/monitoring', { bodyLimit: 64000 }, async (request, reply) => {
    const event = request.body;
    if (!event || typeof event.eventId !== 'string' || !/^[\w:-]{1,180}$/.test(event.eventId) || typeof event.recordingId !== 'string') return reply.code(400).send({ success: false });
    return { success: true, logId: logStore.receive(event, request.user) };
  });
  app.post('/transcribe/:logId/status', { bodyLimit: 1024 * 1024 }, async (request, reply) => {
    const { status, completionToken, error, metadata, pipeline } = request.body || {};
    if (request.user && !logStore.isOwner(request.params.logId, request.user.id)) return reply.code(404).send({ success: false });
    const validatedPipeline = await commandRuntime.validateUsage(request, pipeline);
    const updated = logStore.finish(request.params.logId, completionToken, { status, error, metadata, pipeline: validatedPipeline });
    if (!updated) return reply.code(404).send({ success: false, error: 'Registro não encontrado ou token de conclusão inválido.' });
    const storedAudio = logStore.serverAudioFor?.(request.params.logId);
    if (storedAudio && request.user) {
      await recordings.clientResult(storedAudio.audioRecordingId, request.user.id, status === 'error', request.params.logId);
      const processing = logStore.attemptMetadata(request.params.logId);
      try {
        await recordings.auditAttempt?.(storedAudio, { logId: request.params.logId, attempt: processing.attemptCount || 1,
          error: status === 'error' ? createProcessingError(error?.stage, error) : null, status, processing, displayMetadata: logStore.attemptDisplayMetadata?.(request.params.logId),
          diagnostics: sanitizeMonitoring(metadata || {}).audio.diagnostics });
      } catch { app.log.warn({ event: 'audio_attempt_audit_failed', logId: request.params.logId }); }
    }
    return { success: true, completionToken: logStore.rotateCompletionToken(request.params.logId) };
  });

  const processAudio = async (request, reply) => {
    const archive = request.routeOptions.url.endsWith('/recordings/archive');
    if (archive && !recordings.enabled) return reply.code(404).send({ success: false, code: 'AUDIO_STORAGE_DISABLED' });
    let directory, filePath, size = 0, text, originalText, failure, effectiveDomainCode;
    let suppliedRecordingId, originalFilename, storedAudio, processingClaimed = false;
    let patientContext = null, audioDurationSeconds = 0, recordingStartedAt = null, recordingFinishedAt = null;
    let logId = null, completionToken = null;
    let transcriptionStartedAt = null, transcriptionDurationMs = 0;
    let processingContextCommandCount = 0, medicalCommandCount = 0, examResolutionSource = 'automatic';
    let clinical = {}, monitoring = null, stage = 'transcription', mimeType, failureDiagnostics = {};
    let medicalCommands = [];
    let commandProcessing = { success: true };
    let exam = resolveExamMetadata(null);
    const started = performance.now();
    const controller = new AbortController();
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    request.raw.on('aborted', abort);
    reply.raw.on('close', abort);
    try {
      if (!request.isMultipart()) throw httpError(415, 'Envie multipart/form-data com o campo audio.');
      for await (const part of request.parts()) {
        if (part.type === 'field') {
          if (part.fieldname === 'recordingId') {
            if (suppliedRecordingId !== undefined) audioError('RECORDING_ID_INVALID',400);
            suppliedRecordingId = recordings.enabled ? validateRecordingId(part.value) : part.value;
          } else if (part.fieldname === 'patientContext') {
            try { patientContext = JSON.parse(part.value); } catch { patientContext = null; }
          } else if (part.fieldname === 'audioDurationSeconds') {
            const parsed = Number(part.value);
            if (Number.isFinite(parsed)) audioDurationSeconds = Math.max(0, Math.min(parsed, 36000));
          } else if (part.fieldname === 'recordingStartedAt') recordingStartedAt = part.value;
          else if (part.fieldname === 'recordingFinishedAt') recordingFinishedAt = part.value;
          else if (part.fieldname === 'monitoring') { try { monitoring = JSON.parse(part.value); } catch { monitoring = null; } }
          else throw httpError(400, 'Campo de formulário não suportado.');
          continue;
        }
        if (part.type !== 'file' || part.fieldname !== 'audio' || filePath) { part.file?.resume(); throw httpError(400, 'Envie somente um arquivo no campo audio.'); }
        mimeType = part.mimetype; originalFilename = part.filename;
        if (recordings.enabled && !AUDIO_FORMATS.has(mimeType.split(';')[0].toLowerCase())) { part.file.resume(); audioError('AUDIO_MIME_NOT_ALLOWED',415); }
        const extension = formats.get(part.mimetype.split(';')[0]);
        if (!extension) { part.file.resume(); throw httpError(415, 'Formato de áudio não suportado.'); }
        directory = await mkdtemp(join(uploadsDir, 'audio-'));
        filePath = join(directory, `audio.${extension}`);
        await pipeline(part.file, createWriteStream(filePath, { flags: 'wx', mode: 0o600 }), { signal: controller.signal });
        if (part.file.truncated) { if (recordings.enabled) audioError('AUDIO_FILE_TOO_LARGE',413); throw httpError(413, 'O áudio excedeu o limite de 20 MB.'); }
        size = (await stat(filePath)).size;
        if (!size) throw httpError(400, 'O arquivo de áudio está vazio.');
      }
      if (!filePath) throw httpError(400, 'Arquivo audio não encontrado.');
      if (recordings.enabled) {
        suppliedRecordingId = validateRecordingId(suppliedRecordingId ?? monitoring?.recordingId);
        if (monitoring?.recordingId && validateRecordingId(monitoring.recordingId) !== suppliedRecordingId) audioError('RECORDING_ID_INVALID',400);
      }
      const patientName = [(monitoring?.identityAtStart ?? monitoring?.examSnapshot)?.patientName, patientContext?.patientName, monitoring?.patient?.name]
        .find(value => typeof value === 'string' && value.trim())?.trim();
      if (patientName) patientContext = { ...patientContext, patientName };
      const structured = patientContext?.examClinical;
      const traceOptions = { routeStudyId: monitoring?.examSnapshot?.routeStudyId };
      if (archive && (!request.user?.id || monitoring?.audio?.diagnostics?.valid !== false
        || !['AUDIO_SILENT', 'AUDIO_TOO_SHORT', 'AUDIO_TRACK_MUTED', 'AUDIO_MUTED', 'AUDIO_TRACK_ENDED'].includes(monitoring?.audio?.diagnostics?.code))) {
        throw httpError(400, 'Arquivamento requer diagnóstico local de áudio inválido.');
      }
      exam = resolveExamMetadata(patientContext?.examName, resolveExamContext(patientContext?.examName, structured, undefined, traceOptions));
      transcriptionStartedAt = performance.now();
      ({ id: logId, token: completionToken } = logStore.begin({
        recordingId: suppliedRecordingId ?? monitoring?.recordingId, attemptCount: monitoring?.processing?.attemptCount,
        doctor: request.user,
        patient: patientContext,
        exam,
        audio: { durationSeconds: audioDurationSeconds, sizeBytes: size },
        recordingStartedAt, recordingFinishedAt,
      }));
      logStore.metadata(logId, { ...monitoring, ...(suppliedRecordingId ? { recordingId: suppliedRecordingId } : {}), audio: { ...monitoring?.audio, durationSeconds: audioDurationSeconds, sizeBytes: size, mimeType } });
      if (recordings.enabled) {
        stage = 'audio_storage';
        storedAudio = await recordings.persist({ recordingId: suppliedRecordingId, user: request.user, filePath, mimeType, sizeBytes: size, durationMs: audioDurationSeconds * 1000, originalFilename, exam, patientName });
        logStore.serverAudio?.(logId, publicRecording(storedAudio));
        if (archive && storedAudio.status === 'PROCESSED') return reply.code(409).send({ success: false, code: 'RECORDING_ALREADY_PROCESSED' });
        storedAudio = await recordings.startProcessing(storedAudio.id, logId); processingClaimed = true;
        logStore.serverAudio?.(logId, publicRecording(storedAudio));
        logStore.checkpoint(logId, 'audio_storage');
        stage = 'transcription';
      }
      if (archive) {
        stage = 'audio_validation';
        throw Object.assign(httpError(422, 'Áudio preservado para revisão.'), { code: monitoring.audio.diagnostics.code });
      }
      const processingContext = await processingContexts.load(request, patientContext?.examName, structured);
      logStore.aiConfiguration?.(logId, processingContext.metadata);
      if (processingContext.metadata.degradation.length) app.log.warn({ event: 'ai_context_degraded', reasons: processingContext.metadata.degradation });
      text = await transcribeAudio(filePath, { signal: controller.signal, prompt: processingContext.transcriptionPrompt,
        onPromptUsed: metadata => { processingContext.metadata.transcription = metadata; processingContext.metadata.doctorProfileApplied ||= metadata.profileApplied; logStore.aiConfiguration?.(logId, processingContext.metadata); } });
      transcriptionDurationMs = performance.now() - transcriptionStartedAt;
      if (typeof text !== 'string' || !text.trim()) throw Object.assign(httpError(502, 'Nenhuma fala foi reconhecida.'), { code: 'TRANSCRIPTION_EMPTY' });
      logStore.checkpoint(logId, 'transcription');
      originalText = text;

      const resolvedExam = resolveExamContext(patientContext?.examName, structured, originalText, traceOptions);
      const personalCommands = applicableMedicalCommands(processingContext.medicalCommands, resolvedExam);
      processingContextCommandCount = personalCommands.length;
      processingContext.metadata.medicalCommandsAvailable = processingContextCommandCount;
      logStore.aiConfiguration?.(logId, processingContext.metadata);
      exam = resolveExamMetadata(patientContext?.examName, resolvedExam);
      examResolutionSource = resolvedExam.source || examResolutionSource;
      logStore.setExamContext(logId, exam);
      const commandContext = { examName: patientContext?.examName, resolvedExam, medicalCommands: personalCommands, clinicalFilterPrompt: processingContext.clinicalFilterPrompt,
        onClinicalPromptUsed: metadata => { processingContext.metadata.clinicalFilter = metadata; processingContext.metadata.doctorProfileApplied ||= metadata.profileApplied; logStore.aiConfiguration?.(logId, processingContext.metadata); } };
      stage = 'clinical_filter';
      clinical = await prepareClinicalDictationWithAI(originalText, commandContext, app.log, { classifier: classifyClinicalSegments, config: clinicalFilterConfig, signal: controller.signal });
      logStore.checkpoint(logId, 'clinical_filter', clinical.filterDetails?.failed ? 'failed' : 'success', clinical.filterDetails?.failed ? 'CLINICAL_FILTER_ERROR' : undefined);
      logStore.checkpoint(logId, 'measurements', clinical.filterDetails?.measurementError ? 'failed' : 'success', clinical.filterDetails?.measurementError);
      stage = 'commands';
      try {
        const details = {};
        const processor = commandRuntime.source === 'database' ? createMedicalCommandProcessor(personalCommands) : processMedicalCommands;
        const processedText = processor(clinical.text, details, app.log, commandContext);
        if (typeof processedText !== 'string' || (clinical.text.trim() && !processedText.trim())) throw new Error('Resultado inválido');
        text = processedText;
        medicalCommandCount = details.count || 0;
        medicalCommands = details.commands || [];
      } catch {
        commandProcessing = { success: false, code: 'COMMAND_PROCESSING_FAILED' };
        app.log.error('[Eden Voice] Erro ao processar comandos; mantendo transcrição original');
        text = originalText;
      }
      logStore.checkpoint(logId, 'commands', commandProcessing.success ? 'success' : 'failed', commandProcessing.code);
      logStore.addTranscript(logId, {
        originalText, filteredText: clinical.filteredText, filterDetails: clinical.filterDetails, clinicalFilter: clinical.clinicalFilter, systemCommands: clinical.systemCommands, measurements: clinical.measurements, finalText: text, commands: medicalCommands,
        durationMs: transcriptionDurationMs,
      });
    } catch (error) {
      failureDiagnostics = getTranscriptionFailureDiagnostics(error);
      if (transcriptionStartedAt !== null) transcriptionDurationMs = performance.now() - transcriptionStartedAt;
      app.log.error({ event: 'transcription_upstream_failed', ...getTranscriptionFailureDiagnostics(error) },
        'Falha na transcrição (detalhes sensíveis omitidos)');
      effectiveDomainCode = globalThis.EdenVoice.resolveProcessingCode({ codes: [error.code, error.error?.code],
        upstream: [error.upstreamCode, error.technical?.upstreamCode, error.cause?.code] });
      if (effectiveDomainCode === 'TRANSCRIPTION_EMPTY') failure = Object.assign(httpError(502, 'Nenhuma fala foi reconhecida.'), { code: effectiveDomainCode });
      else if (error.code === 'FST_REQ_FILE_TOO_LARGE') failure = Object.assign(httpError(413, 'O áudio excedeu o limite permitido.'), recordings.enabled ? { code: 'AUDIO_FILE_TOO_LARGE' } : {});
      else if (['FST_FILES_LIMIT', 'FST_FIELDS_LIMIT', 'FST_PARTS_LIMIT', 'FST_INVALID_MULTIPART_CONTENT_TYPE'].includes(error.code)) failure = httpError(400, 'Envie somente um arquivo no campo audio.');
      else if (error.name === 'APIConnectionTimeoutError' || error.name === 'AbortError') failure = Object.assign(httpError(504, 'Tempo limite excedido ou requisição cancelada.'), { code: 'TRANSCRIPTION_TIMEOUT' });
      else if (error.statusCode && error.statusCode < 600) failure = error;
      else if (stage === 'audio_storage') failure = Object.assign(httpError(503, 'Falha ao preservar áudio no servidor.'), { code: 'AUDIO_STORAGE_WRITE_FAILED' });
      else if (Number.isInteger(error.status) && error.status >= 400 && error.status < 600) {
        failure = httpError(error.status, getSafeProviderMessage(error.status));
      }
      else failure = httpError(502, 'Não foi possível transcrever. Verifique a chave, o modelo e a disponibilidade do serviço no backend.');
    } finally {
      if (filePath && logId) {
        const sha256 = storedAudio?.sha256 || await hashFile(filePath).catch(() => undefined);
        if (sha256) logStore.audioDigest?.(logId, sha256);
      }
      request.raw.off('aborted', abort);
      reply.raw.off('close', abort);
      if (directory) {
        try { await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
        catch {
          failure = httpError(500, 'Falha ao remover o áudio temporário. Verifique o diretório uploads no backend.');
          app.log.error({ event: 'audio_cleanup_failed' }, 'Falha na exclusão do áudio temporário');
        }
      }
    }
    if (storedAudio && processingClaimed) {
      try {
        const failed = !!failure || clinical.filterDetails?.failed || !!clinical.filterDetails?.measurementError || !commandProcessing.success || clinical.clinicalFilter?.aiStatus?.state === 'failed';
        storedAudio = await recordings.finishProcessing(storedAudio.id, logId, failed, failure ? undefined : exam);
        logStore.serverAudio?.(logId, publicRecording(storedAudio));
      } catch { failure ||= Object.assign(httpError(503, 'Falha ao atualizar estado do áudio preservado.'), { code: 'AUDIO_STORAGE_UNAVAILABLE' }); }
    }
    const serverAudio = storedAudio ? publicRecording(storedAudio) : undefined;
    const errorDetail = failure ? createProcessingError(stage, { code: effectiveDomainCode || failure.code || (stage === 'clinical_filter' ? 'CLINICAL_FILTER_ERROR' : [502,503,504].includes(failure.statusCode) ? `BACKEND_${failure.statusCode}` : 'PROCESS_FAILED'), technical: { httpStatus: failure.statusCode, upstreamStatus: failureDiagnostics.upstreamStatus, upstreamCode: failureDiagnostics.upstreamCode || failureDiagnostics.errorCode, originalErrorCode: failureDiagnostics.errorCode, requestId: failureDiagnostics.upstreamRequestId } }) : null;
    if (errorDetail?.code === 'TRANSCRIPTION_EMPTY' && logId) logStore.processingDecision?.(logId, { retryDecision: 'manual_action_required', retryReason: errorDetail.code, suggestedAction: 'record_again', autoRetryable: false });
    if (failure && logId) logStore.checkpoint(logId, stage, 'failed', errorDetail.code);
    if (failure && logId) logStore.fail(logId, stage, failure.message, transcriptionDurationMs, errorDetail);
    const statusCode = failure?.statusCode || 200;
    if (storedAudio && processingClaimed && recordings.auditAttempt) {
      try {
        await recordings.auditAttempt(storedAudio, { logId, attempt: monitoring?.processing?.attemptCount || 1,
          error: errorDetail, processing: logStore.attemptMetadata(logId), displayMetadata: logStore.attemptDisplayMetadata?.(logId), diagnostics: sanitizeMonitoring(monitoring || {}).audio.diagnostics });
      } catch { app.log.warn({ event: 'audio_attempt_audit_failed', logId }); }
    }
    app.log.info({ event: 'transcription', logId, durationMs: Math.round(performance.now() - started), bytes: size, success: !failure, statusCode });
    return reply.code(statusCode).send(failure ? { success: false, serverAudio, error: failure.message, code: errorDetail.code, upstreamCode: errorDetail.technical.upstreamCode, errorDetail, logId, completionToken } : {
      success: true, serverAudio, ...clinical, originalText, text, commandProcessing, medicalCommandCount, medicalCommands, exam, ...(exam?.contextIds ? { medicalCommandsAvailable: processingContextCommandCount } : {}), examResolution: { source: examResolutionSource }, logId, completionToken,
    });
  };
  app.post('/transcribe', processAudio);
  app.post('/recordings/archive', processAudio);
}
