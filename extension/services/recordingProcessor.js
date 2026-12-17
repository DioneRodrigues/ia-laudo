(() => {
  const EV = globalThis.EdenVoice;
  const processingIds = new Set();
  const running = new Map();
  let timer;
  const normalize = (value) => String(value || '').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('pt-BR');
  function validateClinicalContext(saved, current, dictation) {
    const initial = EV.resolveExamContext(saved?.examName, saved?.clinical, dictation, { routeStudyId: saved?.routeStudyId });
    const exam = EV.resolveExamContext(current.examName, current.clinical, dictation, { routeStudyId: current.routeStudyId });
    const spoken = EV.resolveDictatedExam(dictation);
    if (initial.ambiguous || exam.ambiguous) return { code: 'EXAM_CONTEXT_AMBIGUOUS', reason: 'EXAM_CONTEXT_AMBIGUOUS' };
    const startCandidate = initial.trace?.candidate ?? initial.id;
    const currentCandidate = exam.trace?.candidate ?? exam.id;
    if ((startCandidate && currentCandidate && startCandidate !== currentCandidate)
      || (spoken && [initial.id, exam.id].some(id => id && id !== spoken))) {
      return { code: 'EXAM_CONTEXT_CHANGED', reason: 'EXAM_CONTEXT_CHANGED' };
    }
    return null;
  }
  const emit = () => window.dispatchEvent(new Event('eden-recordings-changed'));
  const structuredError = (stage, error) => EV.createProcessingError(stage, error);
  const terminal = code => /^AUDIO_(?:SILENT|TOO_SHORT|EMPTY|MUTED|TRACK_MUTED|TRACK_ENDED|DECODE_FAILED)$/.test(code || '')
    || ['TRANSCRIPTION_EMPTY', 'RECORDING_CONTENT_MISMATCH', 'CONTEXT_MISMATCH', 'AUTH_REQUIRED'].includes(code);
  const lastCode = row => {
    const error = row.processing?.lastError;
    return error && structuredError(error.stage, error).code;
  };
  const retryBlocked = row => terminal(lastCode(row));
  const revalidationCodes = new Set(['EXAM_IDENTITY_UNAVAILABLE', 'CONTEXT_MISMATCH', 'EDITOR_CONTEXT_UNAVAILABLE', 'EXAM_CONTEXT_AMBIGUOUS', 'EXAM_CONTEXT_CHANGED']);
  const prepared = row => row.pipelineVersion === 5 && typeof row.transcription?.processedText === 'string'
    && Boolean(row.transcription.originalText);
  const awaitingIdentity = row => prepared(row) && (row.processing?.identityPhase === 'awaiting_revalidation'
    || revalidationCodes.has(row.processing?.lastError?.code));
  EV.canRevalidateRecording = row => awaitingIdentity(row) && row.examIdentityInvalidation?.phase !== 'capture';
  const identityEvent = (code, result = {}) => ({ code, timestamp: new Date().toISOString(), ...result });
  const appendIdentityEvents = (row, ...events) => [...(row.processing?.identityEvents || []), ...events].slice(-30);
  const identityCode = status => status === 'UNAVAILABLE' ? 'EXAM_IDENTITY_UNAVAILABLE' : `EXAM_IDENTITY_${status}`;
  const uploadFields = row => ({
    patientContext: JSON.stringify({ patientName: row.patient.name, gender: row.patient.gender, age: row.patient.age, examName: row.exam.name, examClinical: row.examSnapshot?.clinical }),
    monitoring: JSON.stringify(metadata(row)), audioDurationSeconds: String(row.audio.durationSeconds || 0),
    recordingStartedAt: row.recording.startedAt, recordingFinishedAt: row.recording.finishedAt,
  });
  const failure = (message, code, retryable = false) => Object.assign(new Error(message), { code, retryable });
  async function saveLog(row) {
    const { blob, ...audio } = row.audio;
    const log = { ...row, timestamp: row.createdAt, audio, status: row.status === 'failed' ? 'error' : row.status,
      finalText: row.transcription?.processedText || '', error: row.processing?.lastError || null };
    delete log.remoteCompletionToken;
    try { await EV.LogStore?.saveLog(log); } catch { console.warn('[Eden Voice] Falha de observabilidade; gravação preservada'); }
  }
  function monitoringSnapshot(snapshot, includePatientName = false) {
    if (!snapshot) return undefined;
    const { identity, examName, examContextId, capturedAt, source, captureReason, enrichmentStatus, enrichmentReason, fields, clinical, routeStudyId } = snapshot;
    return { identity, examName, examContextId, capturedAt, source, captureReason, enrichmentStatus, enrichmentReason, fields, routeStudyId,
      patientName: includePatientName ? snapshot.patientName : undefined,
      clinical: { procedureCode: clinical?.procedureCode, examCode: clinical?.examCode, studyDescription: clinical?.studyDescription } };
  }
  function metadata(row) {
    const processing = row.processing || {};
    const invalidation = row.examIdentityInvalidation;
    return { recordingId: row.id, timestamp: row.createdAt, patient: { name: row.patient?.name, gender: row.patient?.gender, age: row.patient?.age }, exam: row.exam,
      examSnapshot: monitoringSnapshot(row.identityAtStart ?? row.examSnapshot, true), identityAtStop: monitoringSnapshot(row.identityAtStop, row.examIdentityInvalidation?.phase !== 'capture'),
      examIdentityInvalidation: invalidation && { ...invalidation, snapshot: monitoringSnapshot(invalidation.snapshot) },
      audio: { durationSeconds: row.audio?.durationSeconds, sizeBytes: row.audio?.sizeBytes ?? row.audio?.blob?.size, mimeType: row.audio?.mimeType, diagnostics: row.audio?.diagnostics },
      processing: { ...processing, status: row.status, identityCurrent: monitoringSnapshot(processing.identityCurrent),
        identityBeforeInsert: monitoringSnapshot(processing.identityBeforeInsert, processing.identityResult?.status === 'MATCH'), finalExamSnapshot: monitoringSnapshot(processing.finalExamSnapshot),
        identityRevalidations: processing.identityRevalidations?.map(({ snapshot, ...check }) => ({ ...check, snapshot: monitoringSnapshot(snapshot) })) }, insertion: row.insertion };
  }
  async function report(row, status, error) {
    if (navigator.onLine === false) { await EV.AudioStore.updateRecording(row.id, { processing: { monitoringPending: true } }); return; }
    const controller = new AbortController();
    const needsArchive = EV.Auth?.canAccess() && row.audio?.sizeBytes > 0 && row.audio.diagnostics?.valid === false && !row.audio.archived;
    const timeout = setTimeout(() => controller.abort(), needsArchive ? EV.CONFIG.REQUEST_TIMEOUT_MS : 5000);
    try {
      let response;
      if (needsArchive) {
        const archive = await EV.ApiClient.request({ path: '/recordings/archive', method: 'POST', recordingId: row.id, fields: uploadFields(row) }, { signal: controller.signal });
        if (archive.data?.serverAudio?.persisted && archive.data?.completionToken) {
          await EV.AudioStore.updateRecording(row.id, { remoteLogId: archive.data.logId, remoteCompletionToken: archive.data.completionToken, audio: { archived: true } });
          row = { ...row, remoteLogId: archive.data.logId, remoteCompletionToken: archive.data.completionToken };
        } else if (![404, 409].includes(archive.status)) {
          await EV.AudioStore.updateRecording(row.id, { processing: { monitoringPending: true } });
          return;
        }
      }
      const pipeline = typeof row.transcription?.processedText === 'string' ? {
        originalText: row.transcription.originalText, filteredText: row.transcription.filteredText,
        finalText: row.transcription.processedText, durationMs: row.transcription.durationMs,
        clinicalFilter: row.clinicalFilter, filterDetails: row.filterDetails, commands: row.commands, systemCommands: row.systemCommands, measurements: row.measurements,
      } : undefined;
      if (row.remoteLogId && row.remoteCompletionToken) {
        response = await EV.ApiClient.request({ path: `/transcribe/${encodeURIComponent(row.remoteLogId)}/status`, method: 'POST', json: { status, completionToken: row.remoteCompletionToken, metadata: metadata(row), ...(pipeline ? { pipeline } : {}), ...(error ? { error } : {}) } }, { signal: controller.signal });
      } else {
        response = await EV.ApiClient.request({ path: '/monitoring', method: 'POST', json: {
          ...metadata(row), status, error, eventId: `${row.id}:${row.processing?.attemptCount || 0}:${row.processing?.identityValidationCount || 0}:${status}` } }, { signal: controller.signal });
      }
      await EV.AudioStore.updateRecording(row.id, { ...(response.data?.completionToken ? { remoteCompletionToken: response.data.completionToken } : {}), processing: { monitoringPending: !response.ok } });
    } catch {
      await EV.AudioStore.updateRecording(row.id, { processing: { monitoringPending: true } }).catch(() => {});
      console.warn('[Eden Voice] Monitoramento pendente; áudio preservado');
    } finally { clearTimeout(timeout); }
  }
  async function flushMonitoring() {
    if (navigator.onLine === false || EV.Auth && EV.Auth.getState().state !== 'authenticated') return;
    for (const candidate of await EV.AudioStore.getRecentRecordings()) {
      if (!candidate.processing?.monitoringPending || !await EV.AudioStore.claim(candidate.id)) continue;
      try {
        const row = await EV.AudioStore.getRecording(candidate.id);
        if (row?.processing?.monitoringPending) await report(row, row.status === 'success' ? 'success' : 'error', row.processing.lastError);
      } finally { await EV.AudioStore.release(candidate.id); }
    }
  }
  async function processRecording(id, { automatic = false, isActive = () => true, onStage = () => {} } = {}) {
    const existing = running.get(id);
    if (existing) {
      if (automatic) return;
      existing.listeners.add(onStage);
      try {
        onStage(existing.stage);
        return await existing.result;
      } finally { existing.listeners.delete(onStage); }
    }
    const job = { stage: 'preparing', listeners: new Set([onStage]) };
    running.set(id, job);
    try {
      job.result = runRecording(id, { automatic, isActive, onStage(next) {
        job.stage = next;
        for (const listener of job.listeners) listener(next);
      } });
      return await job.result;
    } finally { running.delete(id); }
  }
  async function runRecording(id, { automatic, isActive, onStage }) {
    processingIds.add(id);
    const operationUrl = globalThis.location?.href;
    let locked = false, editorLocked = false, row, stage = 'storage', attempted = false;
    let stopIdentityWatch, guardWrite, navigationChange, revalidation;
    try {
      locked = await EV.AudioStore.claim(id);
      if (!locked) return;
      row = await EV.AudioStore.getRecording(id);
      if (!row || ['recording', 'success'].includes(row.status)) return row;
      if (EV.Auth && row.ownerUserId !== EV.Auth.getCurrentUser()?.id) return row;
      if (lastCode(row) === 'TRANSCRIPTION_EMPTY') {
        const lastError = structuredError(row.processing.lastError.stage, row.processing.lastError);
        if (row.processing.autoRetryable || row.processing.retryDecision !== 'manual_action_required' || row.processing.lastError.code !== lastError.code) {
          row = await EV.AudioStore.updateRecording(id, { status: 'failed', processing: { lastError, autoRetryable: false,
            nextAttemptAt: null, retryDecision: 'manual_action_required', retryReason: lastError.code, suggestedAction: 'record_again' } });
          emit();
        }
        return row;
      }
      if (automatic && (awaitingIdentity(row) || retryBlocked(row) || !['pending', 'failed'].includes(row.status)
        || (row.processing?.autoAttempts || 0) >= EV.AUDIO_RETENTION.MAX_AUTO_RETRIES
        || (row.status === 'failed' && !row.processing?.autoRetryable))) return row;

      const original = row.identityAtStart ?? row.examSnapshot;
      revalidation = awaitingIdentity(row);
      stopIdentityWatch = EV.watchExamIdentity(original, (snapshot, result) => {
        navigationChange = { ...result, snapshot, phase: 'processing', timestamp: new Date().toISOString(),
          navigationReason: result.reason === 'MISMATCH_PATIENT' ? 'PATIENT_CHANGED_DURING_PROCESSING' : 'EXAM_CHANGED_DURING_PROCESSING' };
        guardWrite = EV.AudioStore.updateRecording(id, { examIdentityInvalidation: navigationChange }).catch(() => {});
      });
      if (EV.Auth) {
        stage = 'authentication';
        const auth = navigator.onLine === false ? EV.Auth.getState() : await EV.Auth.validateSession();
        if (auth.state === 'unauthenticated') throw failure('Autenticação necessária.', auth.code || 'AUTH_REQUIRED');
        if (auth.state !== 'authenticated') throw failure('Sem conexão.', 'NETWORK_OFFLINE', true);
      }
      let editorContext, verifiedStudy;
      const identityFailure = (result, snapshot, contextCheck, attempts) => Object.assign(
        failure('A validação do exame bloqueou o ditado.', result.status === 'MISMATCH' ? 'CONTEXT_MISMATCH' : 'EXAM_IDENTITY_UNAVAILABLE'),
        { technical: { reason: result.reason, contextReason: result.reason, contextCheck },
          identityCheck: { snapshot, result: { ...result, contextCheck, attempts } } });
      const invalidation = () => navigationChange
        ?? (row.examIdentityInvalidation?.phase === 'capture' || !revalidation ? row.examIdentityInvalidation : null);
      const requireMatch = (snapshot, result, contextCheck, attempts) => {
        const invalidated = invalidation();
        if (invalidated && result.reason !== 'MISMATCH_PATIENT') {
          const { snapshot: observed, phase, timestamp, ...reason } = invalidated;
          throw identityFailure(reason, observed, contextCheck, attempts);
        }
        if (result.status !== 'MATCH') throw identityFailure(result, snapshot, contextCheck, attempts);
        const clinical = validateClinicalContext(original, snapshot, row.transcription.originalText);
        if (clinical) {
          throw Object.assign(failure('O contexto clínico do exame bloqueou o ditado.', clinical.code),
            { technical: { reason: clinical.reason, contextCheck } });
        }
      };
      const validate = (contextCheck = 'BEFORE_INSERTION') => {
        const current = EV.getExamSnapshot(verifiedStudy);
        requireMatch(current, EV.observeExamIdentity(original, current), contextCheck);
        let contextReason;
        if (EV.Auth && (!EV.Auth.canAccess() || row.ownerUserId !== EV.Auth.getCurrentUser()?.id)) contextReason = 'SESSION_CHANGED';
        else if (!isActive()) contextReason = 'OPERATION_INACTIVE';
        else if (operationUrl !== globalThis.location?.href
          && (!original?.routeStudyId || original.routeStudyId !== current.routeStudyId)) contextReason = 'URL_CHANGED';
        else if (!editorContext) contextReason = 'EDITOR_CONTEXT_NOT_CAPTURED';
        else if (!EV.contextIsCurrent(editorContext)) contextReason = EV.editorContextFailure?.(editorContext) || 'EDITOR_CONTEXT_UNAVAILABLE';
        if (!contextReason) return true;
        throw Object.assign(failure('O editor do exame não está ativo.', 'EDITOR_CONTEXT_UNAVAILABLE'),
          { technical: { contextReason, contextCheck } });
      };
      const checkpoint = async (patch) => {
        let saved;
        try { saved = await EV.AudioStore.updateRecording(id, patch); }
        catch (error) { stage = 'storage'; throw error; }
        if (!saved) throw failure('Gravação local não encontrada.', 'RECORDING_MISSING');
        row = { ...saved, audio: { ...row.audio, ...saved.audio } }; emit(); return row;
      };
      const confirm = async contextCheck => {
        const primary = contextCheck !== 'BEFORE_INSERTION';
        if (primary) await checkpoint({ processing: {
          identityValidationCount: (row.processing?.identityValidationCount || 0) + 1,
          identityPhase: 'awaiting_revalidation',
        } });
        const { snapshot, result, attempts, retryReason } = await EV.confirmExamIdentity(original);
        const resolution = EV.resolveExamContext(snapshot.examName, snapshot.clinical, row.transcription.originalText,
          { routeStudyId: snapshot.routeStudyId });
        const savedResolution = EV.resolveExamContext(original?.examName, original?.clinical, row.transcription.originalText,
          { routeStudyId: original?.routeStudyId });
        await checkpoint({ processing: { contextTrace: savedResolution.ambiguous ? savedResolution.trace : resolution.trace } });
        const check = { ...result, contextCheck, attempts, validation: row.processing.identityValidationCount };
        const reads = (row.processing.identityCaptureCount || 0) + attempts;
        verifiedStudy = snapshot.source === 'pacs_study' ? {
          studyId: snapshot.routeStudyId, patientId: snapshot.identity.patientId, description: snapshot.clinical?.studyDescription,
        } : undefined;
        await checkpoint({ processing: { identityCaptureCount: reads,
          ...(contextCheck === 'BEFORE_INSERTION' ? { identityBeforeInsert: snapshot, identityEvents: appendIdentityEvents(row,
            identityEvent('EXAM_IDENTITY_CAPTURED_BEFORE_INSERT', check)) } : {}),
        } });
        if (result.status === 'MATCH' && !invalidation()) {
          await checkpoint({ processing: { identityCurrent: snapshot, identityResult: check,
            ...(revalidation && primary ? { identityRevalidations: [...(row.processing.identityRevalidations || []), { ...check, snapshot }].slice(-10) } : {}),
            identityEvents: appendIdentityEvents(row,
              ...(retryReason ? [identityEvent('EXAM_IDENTITY_UNAVAILABLE', { status: 'UNAVAILABLE', reason: retryReason, contextCheck, attempts: attempts - 1 })] : []),
              identityEvent('EXAM_IDENTITY_MATCH', check),
              ...(revalidation && primary ? [identityEvent('EXAM_IDENTITY_REVALIDATED', check)] : [])) } });
        }
        requireMatch(snapshot, result, contextCheck, attempts);
        return resolution;
      };
      const mark = async (name, status = 'success') => {
        if ((row.processing?.checkpoints || []).some(c => c.stage === name && c.status === status && c.attempt === row.processing?.attemptCount)) return;
        await checkpoint({ processing: { checkpoints: [...(row.processing?.checkpoints || []), { stage: name, status, timestamp: new Date().toISOString(), attempt: row.processing?.attemptCount || 0 }].slice(-100) } });
      };
      if (!revalidation) {
        attempted = true;
        await checkpoint({ processing: { attemptCount: (row.processing?.attemptCount || 0) + 1,
          autoAttempts: (row.processing?.autoAttempts || 0) + (automatic ? 1 : 0), lastAttemptAt: new Date().toISOString(), lastError: null, nextAttemptAt: null, attemptTrigger: automatic ? 'automatic' : 'user' } });
        stage = 'audio_validation';
        if (!row.audio?.diagnostics) {
          const diagnostics = await EV.analyzeRecordedAudio({ blob: row.audio?.blob, durationMs: row.audio?.durationSeconds * 1000, mediaTrackInfo: row.audio?.track });
          await checkpoint({ audio: { diagnostics } });
        }
        if (!row.audio.diagnostics.valid) {
          throw failure('Áudio sem sinal utilizável.', row.audio.diagnostics.code);
        }
        await mark('audio_validation', row.audio.diagnostics.status === 'ok' ? 'success' : 'unknown');
        if (!row.transcription?.originalText) {
          stage = 'transcription';
          if (navigator.onLine === false) throw failure('Offline', 'NETWORK_OFFLINE', true);
          await checkpoint({ remoteLogId: null, remoteCompletionToken: null }); await checkpoint({ status: 'uploading' }); onStage('transcribing');
          console.info('[Eden Voice] Enviando gravação pendente', id, 'Tentativa:', row.processing.attemptCount);
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), EV.CONFIG.REQUEST_TIMEOUT_MS);
          let response;
          try {
            response = await EV.ApiClient.request({ path: '/transcribe', method: 'POST', recordingId: id,
              fields: uploadFields(row) }, { signal: controller.signal });
          } catch (error) {
            if (error.name === 'AbortError' || error.code === 'TRANSCRIPTION_TIMEOUT') throw failure('Tempo limite de transcrição excedido.', 'TRANSCRIPTION_TIMEOUT', true);
            if (/context invalidated/i.test(error.message)) { stage = 'context'; throw failure('Extension context invalidated. Recarregue a página; áudio preservado.', 'CONTEXT_INVALIDATED'); }
            throw failure(error.message, navigator.onLine === false ? 'NETWORK_OFFLINE' : 'NETWORK_ERROR', true);
          } finally { clearTimeout(timeout); }
          stage = 'transcription';
          const data = response.data;
          const codes = [data?.code, data?.error?.code, data?.errorDetail?.code];
          const upstream = [data?.upstreamCode, data?.error?.upstreamCode, data?.errorDetail?.technical?.upstreamCode];
          const explicit = EV.resolveProcessingCode({ codes, upstream });
          const empty = response.ok && data?.success === true && (typeof data.text !== 'string' || (!data.text.trim() && !data.originalText?.trim()));
          if (explicit || !response.ok || data?.success !== true || empty) {
            if (data?.logId) await checkpoint({ remoteLogId: data.logId, remoteCompletionToken: data.completionToken || null });
            stage = data?.errorDetail?.stage || 'transcription';
            const code = explicit || (empty ? 'TRANSCRIPTION_EMPTY' : EV.resolveProcessingCode({ codes, upstream,
              status: response.status, fallback: data?.code || data?.error?.code || response.code || 'PROCESS_FAILED' }));
            if (code.startsWith('AUTH_')) stage = 'authentication';
            throw Object.assign(failure('Falha na transcrição.', code,
              ['AUDIO_STORAGE_UNAVAILABLE', 'AUDIO_STORAGE_WRITE_FAILED', 'RECORDING_PROCESSING', 'BACKEND_502', 'BACKEND_503', 'BACKEND_504', 'NETWORK_ERROR', 'NETWORK_OFFLINE', 'TRANSCRIPTION_TIMEOUT'].includes(code)),
            { technical: { ...data?.errorDetail?.technical, upstreamCode: upstream.find(value => EV.resolveProcessingCode({ upstream: [value] })) || upstream.find(value => typeof value === 'string'),
              originalErrorCode: codes.find(value => typeof value === 'string') || response.code, resolvedErrorCode: code, httpStatus: response.status },
              timestamp: data?.errorDetail?.timestamp });
          }
          // commandProcessor already runs in POST /transcribe. Persist its complete result with the raw text.
          await checkpoint({ status: 'transcribed', transcription: { originalText: data.originalText || data.text, processedText: data.commandProcessing?.success === false ? null : data.text,
            filteredText: data.filteredText, measurementText: data.measurementText, durationMs: Date.now() - Date.parse(row.processing.lastAttemptAt) },
            filterDetails: data.filterDetails, clinicalFilter: data.clinicalFilter, systemCommands: data.systemCommands, measurements: data.measurements, pipelineVersion: data.pipelineVersion,
            commands: Array.isArray(data.medicalCommands) ? data.medicalCommands : [],
            exam: { ...data.exam, name: row.exam.name }, remoteLogId: data.logId || null, remoteCompletionToken: data.completionToken || null });
          await mark('transcription');
          if (data.pipelineVersion === 5) {
            if (!data.filterDetails?.failed) await mark('clinical_filter');
            if (!data.filterDetails?.measurementError) await mark('measurements');
          }
          console.info('[Eden Voice] Checkpoint salvo: transcribed', id);
          if (data.commandProcessing?.success === false) { stage = 'command-processing'; throw failure('Falha ao processar comandos. Transcrição original preservada; reprocessar retoma os comandos localmente.', 'COMMAND_PROCESSING_FAILED'); }
        }
        stage = 'command-processing';
        if (row.pipelineVersion !== 5 || typeof row.transcription.processedText !== 'string') {
          await checkpoint({ status: 'processing' });
          const details = {};
          const resolvedExam = EV.resolveExamContext(row.exam.name, row.examSnapshot?.clinical, row.transcription.originalText);
          onStage('commands_lookup');
          const medicalCommands = EV.PersonalCommands ? await EV.PersonalCommands.load() : [];
          const commandContext = { examName: row.exam.name, medicalCommands, resolvedExam };
          stage = 'clinical_filter';
          onStage('clinical_processing');
          const clinical = row.pipelineVersion === 5 && row.clinicalFilter && typeof row.transcription.measurementText === 'string'
            ? { text: row.transcription.measurementText, filteredText: row.transcription.filteredText, clinicalFilter: row.clinicalFilter,
                filterDetails: row.filterDetails, systemCommands: row.systemCommands, measurements: row.measurements, pipelineVersion: row.pipelineVersion }
            : EV.prepareClinicalDictation(row.transcription.originalText, commandContext, console,
                row.clinicalFilter && (row.pipelineVersion === 5 || row.clinicalFilter.mode === 'ai') ? { classification: { segments: row.clinicalFilter.segments }, mode: row.clinicalFilter.mode } : {});
          stage = 'commands';
          const processedText = EV.processMedicalCommands(clinical.text, details, { info() {}, warn() {} }, commandContext);
          if (typeof processedText !== 'string' || (clinical.text.trim() && !processedText.trim())) throw failure('Resultado dos comandos inválido; transcrição preservada.', 'COMMAND_PROCESSING_FAILED');
          await checkpoint({ pipelineVersion: clinical.pipelineVersion, filterDetails: clinical.filterDetails, clinicalFilter: clinical.clinicalFilter, systemCommands: clinical.systemCommands, measurements: clinical.measurements, transcription: { processedText, filteredText: clinical.filteredText, measurementText: clinical.text }, commands: details.commands || [], exam: { ...details.exam, name: row.exam.name } });
        }
      }
      stage = 'clinical_filter';
      if (row.filterDetails?.failed) throw failure('Filtro indisponível. Transcrição preservada para revisão; inserção automática bloqueada.', 'FILTER_FAILED');
      if (!revalidation) await mark('clinical_filter');
      stage = 'measurements';
      if (row.filterDetails?.measurementError && row.filterDetails.measurementError !== 'MEASUREMENT_REVIEW_REQUIRED') throw failure('Falha nas medidas.', 'MEASUREMENT_PARSER_ERROR');
      if (!revalidation) { await mark('measurements'); await mark('commands'); }
      if (!row.transcription.processedText.trim()) {
        await checkpoint({ status: 'success', processing: { lastError: null, autoRetryable: false }, insertion: { skipped: true, reason: 'NO_REPORT_SEGMENTS' } });
        await saveLog(row); await report(row, 'success'); return row;
      }
      await checkpoint({ status: 'processing' });
      stage = 'context';
      if (revalidation) onStage('identity_revalidation');
      const currentContext = await confirm(revalidation ? 'REVALIDATE_EXAM_IDENTITY' : 'AFTER_TRANSCRIPTION');
      const originalContext = EV.resolveExamContext(original?.examName, original?.clinical, row.transcription.originalText,
        { routeStudyId: original?.routeStudyId });
      const resolvedContext = originalContext.id || originalContext.trace?.status === 'UNSUPPORTED' ? originalContext : currentContext;
      const preparedContexts = row.exam.contextIds ?? (row.exam.contextId ? [row.exam.contextId] : []);
      const currentContexts = resolvedContext.contexts ?? (resolvedContext.id ? [resolvedContext.id] : []);
      const contextsChanged = preparedContexts.length !== currentContexts.length || currentContexts.some(id => !preparedContexts.includes(id));
      if (revalidation && ((resolvedContext.id ?? null) !== (row.exam.contextId ?? null) || contextsChanged) && !row.insertion?.success) {
        const medicalCommands = EV.PersonalCommands ? await EV.PersonalCommands.load() : [];
        const commandContext = { examName: row.exam.name, resolvedExam: resolvedContext, medicalCommands };
        const clinical = EV.prepareClinicalDictation(row.transcription.originalText, commandContext);
        if (clinical.filterDetails.failed || clinical.filterDetails.measurementError) {
          throw failure('O texto atualizado requer revisão.', clinical.filterDetails.measurementError || 'FILTER_FAILED');
        }
        const details = {};
        const processedText = EV.processMedicalCommands(clinical.text, details, console, commandContext);
        await checkpoint({ exam: { ...details.exam, name: row.exam.name }, transcription: { processedText, filteredText: clinical.filteredText },
          commands: details.commands, clinicalFilter: clinical.clinicalFilter, filterDetails: clinical.filterDetails,
          systemCommands: clinical.systemCommands, measurements: clinical.measurements });
      }
      await mark('context');
      if (row.filterDetails?.measurementError === 'MEASUREMENT_REVIEW_REQUIRED') {
        stage = 'measurements';
        throw failure('Trecho clínico preservado para revisão.', 'MEASUREMENT_REVIEW_REQUIRED');
      }
      stage = 'eden-editor';
      editorLocked = await EV.AudioStore.claim('__eden_editor__');
      if (!editorLocked) throw failure('Outro ditado está sendo inserido. Aguarde e reprocesse esta gravação.', 'EDITOR_BUSY');
      if (!row.insertion?.success) {
        onStage('inserting');
        await checkpoint({ status: 'inserting' });
        await confirm('BEFORE_INSERTION');
        try { editorContext = EV.captureContext(); } catch { /* Checked before any write. */ }
        validate();
        await EV.insertTextIntoEden(row.transcription.processedText, editorContext, validate);
        await checkpoint({ insertion: { success: true, insertedAt: new Date().toISOString(), error: null } });
        await mark('insertion');
      }
      if (EV.CONFIG.AUTO_SUBMIT && !row.insertion?.submittedAt) {
        stage = 'eden_submission';
        if (!editorContext) {
          try { editorContext = EV.captureContext(); } catch { /* Checked before submission. */ }
        }
        validate('BEFORE_SUBMISSION');
        if (normalize(editorContext.editor?.innerText) !== normalize(row.transcription.processedText)) throw failure('O conteúdo do editor mudou após a inserção. Confira e envie pelo Eden manualmente.', 'INSERTION_UNCONFIRMED');
        // Never automatically repeat a click whose result could have been lost during reload.
        if (row.insertion?.submitStartedAt) throw failure('Envio anterior ao Eden não confirmado. Confira o relatório no Eden manualmente.', 'SUBMIT_UNCONFIRMED');
        onStage('submitting');
        const button = await EV.waitForEdenSubmit(editorContext, () => validate('BEFORE_SUBMISSION'));
        validate('BEFORE_SUBMISSION');
        await checkpoint({ insertion: { submitStartedAt: new Date().toISOString() } });
        validate('BEFORE_SUBMISSION');
        EV.clickEdenSubmit(button, editorContext);
        await checkpoint({ insertion: { submittedAt: new Date().toISOString() } });
      }
      await checkpoint({ status: 'success', processing: { identityPhase: 'validated', retryDecision: null, retryReason: null, lastError: null, autoRetryable: false } });
      console.info('[Eden Voice] Inserção concluída; gravação marcada como success', id);
      await saveLog(row);
      await report(row, 'success');
      await EV.AudioStore.cleanupRecordings().catch(() => console.warn('[Eden Voice] Limpeza adiada'));
      return row;
    } catch (error) {
      if (!row) throw error;
      const requiresAuth = error.code?.startsWith('AUTH_');
      const offline = ['NETWORK_ERROR', 'NETWORK_OFFLINE'].includes(error.code);
      if (['CONTEXT_MISMATCH', 'EXAM_IDENTITY_UNAVAILABLE', 'EDITOR_CONTEXT_UNAVAILABLE', 'EXAM_CONTEXT_CHANGED', 'EXAM_CONTEXT_AMBIGUOUS'].includes(error.code)) stage = 'context';
      if (requiresAuth) stage = 'authentication';
      const detail = structuredError(stage, error);
      const checkpoints = [...(row.processing?.checkpoints || []), { stage, status: 'failed', code: detail.code, timestamp: detail.timestamp, attempt: row.processing?.attemptCount || 0 }].slice(-100);
      const autoAttempts = row.processing?.autoAttempts || 0;
      const retryable = !!error.retryable && !terminal(detail.code);
      const emptySpeech = detail.code === 'TRANSCRIPTION_EMPTY';
      const nextAttemptAt = retryable && autoAttempts < EV.AUDIO_RETENTION.MAX_AUTO_RETRIES
        ? new Date(Date.now() + (autoAttempts < 2 ? 5000 : 15000)).toISOString() : null;
      try {
        const check = error.identityCheck;
        const revalidated = revalidation && check?.result.contextCheck === 'REVALIDATE_EXAM_IDENTITY';
        const result = check && { ...check.result, validation: row.processing.identityValidationCount };
        const identity = check ? { identityCurrent: check.snapshot, identityResult: result,
          ...(revalidated ? { identityRevalidations: [...(row.processing.identityRevalidations || []), { ...result, snapshot: check.snapshot }].slice(-10) } : {}),
          identityEvents: appendIdentityEvents(row, identityEvent(identityCode(result.status), result),
            ...(revalidated ? [identityEvent('EXAM_IDENTITY_REVALIDATED', result)] : [])) } : {};
        const recoverable = prepared(row) && row.examIdentityInvalidation?.phase !== 'capture' && revalidationCodes.has(detail.code);
        const identityPhase = recoverable || (revalidation && (offline || requiresAuth)) ? 'awaiting_revalidation'
          : row.processing?.identityPhase ? (check ? 'blocked' : 'validated') : undefined;
        await guardWrite;
        row = await EV.AudioStore.updateRecording(id, { status: requiresAuth ? 'auth_required' : offline ? 'pending' : 'failed', processing: { ...identity, ...(identityPhase ? { identityPhase } : {}),
          ...(!revalidation ? { checkpoints } : {}), retryCount: (row.processing?.retryCount || 0) + (attempted ? 1 : 0), lastError: detail, retryDecision: emptySpeech ? 'manual_action_required' : recoverable ? 'revalidate_exam' : nextAttemptAt ? 'scheduled' : 'stopped', suggestedAction: emptySpeech ? 'record_again' : null, retryReason: detail.code, autoRetryable: retryable, nextAttemptAt },
          ...(stage === 'eden-editor' ? { insertion: { error: detail } } : {}) });
      } catch (storageError) { console.error('[Eden Voice] Falha ao salvar checkpoint; Blob original permanece no armazenamento', id); throw storageError; }
      console.warn('[Eden Voice] Falha no processamento; áudio preservado localmente', id, stage, detail.code);
      await saveLog(row);
      emit();
      if (requiresAuth) { window.dispatchEvent(new Event('eden-auth-audio-preserved')); EV.Auth?.require(error.code); }
      else await report(row, 'error', detail);
      return row;
    } finally {
      stopIdentityWatch?.();
      await guardWrite;
      if (editorLocked) await EV.AudioStore.release('__eden_editor__').catch(() => {});
      if (locked) await EV.AudioStore.release(id).catch(() => {});
      processingIds.delete(id);
      void schedule().catch(() => {});
    }
  }
  async function schedule() {
    clearTimeout(timer);
    if (navigator.onLine === false || EV.Auth && EV.Auth.getState().state !== 'authenticated') return;
    const rows = await EV.AudioStore.getRecentRecordings();
    const next = rows.filter((row) => (!EV.Auth || row.ownerUserId === EV.Auth.getCurrentUser()?.id) && !processingIds.has(row.id) && ['pending', 'failed'].includes(row.status)
      && !awaitingIdentity(row) && !retryBlocked(row) && (row.status === 'pending' || row.processing?.autoRetryable)
      && (row.processing?.autoAttempts || 0) < EV.AUDIO_RETENTION.MAX_AUTO_RETRIES);
    if (!next.length) return;
    const when = Math.min(...next.map((row) => row.processing?.nextAttemptAt ? Date.parse(row.processing.nextAttemptAt) : Date.now()));
    timer = setTimeout(() => { void processPendingRecordings().catch(() => {}); }, Math.max(100, when - Date.now()));
  }
  async function processPendingRecordings() {
    if (navigator.onLine === false || EV.Auth && EV.Auth.getState().state !== 'authenticated') return;
    for (const row of await EV.AudioStore.getRecentRecordings()) {
      if (row.processing?.nextAttemptAt && Date.parse(row.processing.nextAttemptAt) > Date.now()) continue;
      if (['pending', 'failed'].includes(row.status)) await processRecording(row.id, { automatic: true });
    }
    await schedule();
  }
  async function initialize() {
    await EV.AudioStore.recoverInterruptedRecordings(); await flushMonitoring(); await EV.AudioStore.cleanupRecordings(); emit(); await schedule();
  }
  window.addEventListener('online', () => { void flushMonitoring().catch(() => {}); if (!EV.Auth) void processPendingRecordings().catch(() => {}); });
  window.addEventListener('pagehide', () => clearTimeout(timer));
  EV.RecordingProcessor = { processRecording, processPendingRecordings, flushMonitoring, initialize, processingIds };
})();
