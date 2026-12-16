(() => {
  const EV = globalThis.EdenVoice;
  if (EV.initialized) return;
  EV.initialized = true;
  const logger = EV.Logger || { info: (...args) => console.info('[Eden Voice]', ...args), warn: (...args) => console.warn('[Eden Voice]', ...args), error: (...args) => console.error('[Eden Voice]', ...args), timestamp: () => new Date().toISOString(), formatDateTime: () => ({ date: '', time: '' }), text: () => {} };
  logger.info('Extensão carregada');
  let ui, recorder, context, blob, timer, stopPauseWatch, stopIdentityWatch;
  let state = 'idle', error = '', text = '', epoch = 0;
  let medicalCommandCount = 0;
  let medicalCommands = [];
  let progressStage;
  let currentRecording = null;
  let closeRequested = false;
  let preservedAudio = false, lastOwnerId;
  const draw = () => { ui?.auth(EV.Auth.getState(), preservedAudio); ui?.render({ state, progressStage, error, text, medicalCommandCount, medicalCommands, exam: currentRecording?.exam, recordingId: currentRecording?.persisted ? currentRecording.id : null, errorCode: currentRecording?.errorCode, verifyExam: currentRecording?.verifyExam }); };
  const safePatientContext = () => {
    try { return EV.getPatientContext?.() || { patientName: null, gender: null, age: null, examName: null, patientInfoRaw: null }; }
    catch (failure) { logger.warn('Falha ao capturar contexto do paciente', failure); return { patientName: null, gender: null, age: null, examName: null, patientInfoRaw: null }; }
  };
  const createRecording = () => {
    const startedAt = new Date();
    const patient = safePatientContext();
    return {
      id: globalThis.crypto?.randomUUID?.() || `ev-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      ownerUserId: EV.Auth.getCurrentUser()?.id,
      timestamp: logger.timestamp(startedAt), ...logger.formatDateTime(startedAt),
      patient: { name: patient.patientName, gender: patient.gender, age: patient.age, patientInfoRaw: patient.patientInfoRaw },
      exam: { name: patient.examName }, audio: { durationSeconds: 0, sizeBytes: 0 },
      transcription: { durationMs: 0, originalText: '', startedAt: null, finishedAt: null },
      commands: [], finalText: '', status: 'recording', error: null,
      recordingStartedAt: startedAt.toISOString(), recordingFinishedAt: null, recordingStartedPerf: performance.now(),
      currentStage: 'microphone',
    };
  };
  const saveCurrentLog = (status, failure = null) => {
    if (!currentRecording || currentRecording.persisted) return;
    const log = { ...currentRecording, status, error: failure ? EV.createProcessingError(failure.stage, failure) : null };
    delete log.recordingStartedPerf; delete log.currentStage; delete log.stopCapture;
    try {
      const saving = EV.LogStore?.saveLog(log);
      if (saving?.catch) saving.catch((storageError) => logger.warn(`Falha de monitoramento (storage): ${storageError.message}`));
      else if (!EV.LogStore) logger.warn('Falha de monitoramento (storage): armazenamento local indisponível');
    } catch (storageError) { logger.warn(`Falha de monitoramento (storage): ${storageError.message}`); }
    return log;
  };
  const recordFailure = (stage, failure) => {
    if (currentRecording) {
      if (!currentRecording.audio.recordingFinishedAt) {
        const now = new Date();
        currentRecording.recordingFinishedAt = now.toISOString();
        currentRecording.audio.recordingFinishedAt = now.toISOString();
        currentRecording.audio.durationSeconds = recorder?.durationSeconds() ?? currentRecording.audio.durationSeconds;
      }
      currentRecording.transcription.finishedAt ||= currentRecording.transcription.startedAt ? new Date().toISOString() : null;
      if (currentRecording.transcription.startedPerf) {
        currentRecording.transcription.durationMs = performance.now() - currentRecording.transcription.startedPerf;
        delete currentRecording.transcription.startedPerf;
      }
      const detail = EV.createProcessingError(failure?.code?.startsWith('AUDIO_') ? 'audio_validation' : stage, failure || {});
      saveCurrentLog('error', detail);
      if (!currentRecording.persisted && failure?.code?.startsWith('AUDIO_')) {
        const record = currentRecording;
        void EV.ApiClient.request({ path: '/monitoring', method: 'POST', json: {
          eventId: `${record.id}:capture:error`, recordingId: record.id, timestamp: record.timestamp,
          patient: { name: record.patient?.name, gender: record.patient?.gender, age: record.patient?.age }, exam: record.exam,
          audio: { durationSeconds: record.audio.durationSeconds, sizeBytes: record.audio.sizeBytes },
          processing: { status: 'failed', attemptCount: 0, checkpoints: [{ stage: detail.stage, status: 'failed', code: detail.code }] }, status: 'error', error: detail,
        } }).catch(() => {});
      }
    }
  };
  const fail = (message, next = 'error') => {
    error = message; state = next;
    logger.error(message);
    draw();
  };
  const releaseAudio = () => {
    stopPauseWatch?.(); stopPauseWatch = null;
    stopIdentityWatch?.(); stopIdentityWatch = null;
    clearInterval(timer);
    recorder?.dispose(); recorder = null; blob = null;
  };
  const reset = () => {
    epoch++;
    releaseAudio(); context = null; currentRecording = null; text = ''; error = ''; state = 'idle';
    medicalCommandCount = 0;
    medicalCommands = [];
    ui?.time(0); draw();
  };
  const start = async () => {
    if (!EV.Auth.canAccess()) { draw(); return; }
    if (state !== 'idle' || EV.RecordingProcessor.processingIds.size) return;
    closeRequested = false;
    const operation = ++epoch;
    try {
      currentRecording = createRecording();
      context = EV.captureContext();
      logger.info('Editor TipTap encontrado');
      state = 'requesting'; error = ''; draw();
      await EV.ensureEdenPaused(context, () => operation === epoch);
      if (operation !== epoch) return;
      const examSnapshot = await EV.captureInitialExamIdentity();
      if (operation !== epoch) return;
      if (!EV.contextIsCurrent(context)) throw new Error('A página mudou. Inicie um novo ditado.');
      currentRecording.identityAtStart = currentRecording.examSnapshot = examSnapshot;
      currentRecording.exam.name = examSnapshot.examName || currentRecording.exam.name;
      currentRecording.patient.name = examSnapshot.patientName || currentRecording.patient.name;
      const recordingSnapshot = currentRecording;
      await EV.AudioStore.beginRecording(recordingSnapshot);
      if (operation !== epoch) return;
      stopIdentityWatch = EV.watchExamIdentity(examSnapshot, (snapshot, result) => {
        recordIdentityChange(recordingSnapshot, snapshot, result);
        if (operation === epoch && ['recording', 'paused'].includes(state)) void stop();
      });
      stopPauseWatch = EV.watchEdenPaused(context,
        () => operation === epoch && ['requesting', 'recording', 'paused'].includes(state),
        async (failure) => {
          if (['recording', 'paused'].includes(state)) {
            // Finaliza e preserva o áudio já capturado para reprodução/transcrição.
            await stop();
            if (operation === epoch && state === 'ready') fail(failure.message, 'ready');
          } else {
            recordFailure('microphone', failure); epoch++; releaseAudio(); fail(failure.message);
          }
        });
      recorder = new EV.AudioRecorder((failure) => {
        recordFailure('recording', failure); epoch++; releaseAudio(); fail(failure.message);
      }, async (finalBlob, durationSeconds, trackInfo) => {
        recordingSnapshot.audio.track = trackInfo;
        recordingSnapshot.recordingFinishedAt = new Date().toISOString();
        recordingSnapshot.audio.durationSeconds = durationSeconds;
        recordingSnapshot.stopCapture ||= captureStopIdentity(recordingSnapshot);
        if (currentRecording === recordingSnapshot) {
          blob = finalBlob;
        }
        await persistFinalAudio(recordingSnapshot, finalBlob);
      }, (level) => ui?.microphoneLevel(level));
      await recorder.start(() => {
        if (operation !== epoch || !EV.contextIsCurrent(context) || captureIdentityChanged())
          throw new Error('A página, o paciente ou o exame mudou. Inicie um novo ditado.');
      });
      if (operation !== epoch) return;
      state = 'recording'; draw();
      currentRecording.currentStage = 'recording';
      const startedAt = new Date();
      currentRecording.recordingStartedAt = startedAt.toISOString();
      currentRecording.recordingStartedPerf = performance.now();
      currentRecording.timestamp = logger.timestamp(startedAt);
      Object.assign(currentRecording, logger.formatDateTime(startedAt));
      saveCurrentLog('recording');
      logger.info('Gravação iniciada');
      timer = setInterval(() => ui?.time(Math.floor(recorder?.durationSeconds() || 0)), 250);
    } catch (failure) {
      if (operation !== epoch) return;
      recordFailure('microphone', failure);
      releaseAudio(); fail(failure.message);
    }
  };
  const togglePause = () => {
    if (!['recording', 'paused'].includes(state)) return;
    if (!EV.contextIsCurrent(context) || captureIdentityChanged()) { void stop(); return; }
    try {
      if (state === 'recording') { recorder.pause(); state = 'paused'; }
      else { recorder.resume(); state = 'recording'; }
      ui?.time(Math.floor(recorder.durationSeconds()));
      draw();
    } catch (failure) {
      recordFailure('recording', failure); epoch++; releaseAudio(); fail(failure.message);
    }
  };
  const recordIdentityChange = (record, snapshot, result) => {
    if (record.examIdentityInvalidation) return;
    record.examIdentityInvalidation = { phase: 'capture', snapshot, ...result, timestamp: new Date().toISOString(),
      navigationReason: result.reason === 'MISMATCH_PATIENT' ? 'PATIENT_CHANGED_DURING_CAPTURE' : 'EXAM_CHANGED_DURING_CAPTURE' };
    void EV.AudioStore.updateRecording(record.id, { examIdentityInvalidation: record.examIdentityInvalidation }).catch(() => {});
  };
  const captureStopIdentity = async record => {
    const snapshot = await EV.captureExamSnapshot().catch(() => ({ source: 'unavailable', captureReason: 'IDENTITY_CAPTURE_FAILED', capturedAt: new Date().toISOString() }));
    const result = EV.observeExamIdentity(record.identityAtStart, snapshot);
    if (result.status === 'MISMATCH') recordIdentityChange(record, snapshot, result);
    return { snapshot, result };
  };
  const persistFinalAudio = async (record = currentRecording, finalBlob = blob) => {
    if (!record || record.persisted) return;
    const now = new Date().toISOString();
    const stopped = await (record.stopCapture ||= captureStopIdentity(record));
    const row = {
      id: record.id, ownerUserId: record.ownerUserId, createdAt: record.recordingStartedAt, updatedAt: now,
      date: record.date, time: record.time, status: 'pending',
      patient: record.patient, exam: record.exam, examSnapshot: record.examSnapshot,
      identityAtStart: record.identityAtStart, identityAtStop: stopped.snapshot, examIdentityInvalidation: record.examIdentityInvalidation,
      audio: { blob: finalBlob, mimeType: finalBlob.type, sizeBytes: finalBlob.size, durationSeconds: record.audio.durationSeconds, track: record.audio.track },
      recording: { startedAt: record.recordingStartedAt, finishedAt: record.recordingFinishedAt || now },
      processing: { identityEvents: [
        { code: 'EXAM_IDENTITY_CAPTURED_START', timestamp: record.identityAtStart.capturedAt, reason: record.identityAtStart.captureReason },
        { code: 'EXAM_IDENTITY_CAPTURED_STOP', timestamp: stopped.snapshot.capturedAt, ...stopped.result },
      ], checkpoints: [{ stage: 'capture', status: 'success', timestamp: now }, { stage: 'storage', status: 'success', timestamp: now }], retryCount: 0, attemptCount: 0, autoAttempts: 0, lastAttemptAt: null, lastError: null },
      transcription: { originalText: null, processedText: null, durationMs: null }, commands: [],
      insertion: { success: false, insertedAt: null, error: null },
    };
    await EV.AudioStore.saveRecording(row);
    record.persisted = true;
    const diagnostics = await EV.analyzeRecordedAudio({ blob: finalBlob, durationMs: row.audio.durationSeconds * 1000, mediaTrackInfo: row.audio.track });
    await EV.AudioStore.updateRecording(row.id, { audio: { diagnostics } });
    if (!diagnostics.valid) {
      const failed = await EV.RecordingProcessor.processRecording(row.id);
      record.errorCode = failed?.processing?.lastError?.code;
    }
    logger.info(`Áudio salvo localmente. Recording ID: ${row.id}. Status: pending`);
    void refreshPending();
  };
  const stop = async (autoTranscribe = false) => {
    if (!['recording', 'paused'].includes(state)) return;
    stopPauseWatch?.(); stopPauseWatch = null;
    const operation = epoch;
    clearInterval(timer); state = 'stopping'; draw();
    try {
      captureIdentityChanged();
      stopIdentityWatch?.(); stopIdentityWatch = null;
      currentRecording.stopCapture ||= captureStopIdentity(currentRecording);
      const result = await recorder.stop();
      blob = result;
      if (currentRecording) {
        currentRecording.recordingFinishedAt = new Date().toISOString();
        currentRecording.audio.recordingFinishedAt = currentRecording.recordingFinishedAt;
        currentRecording.audio.durationSeconds = recorder?.durationSeconds() ?? currentRecording.audio.durationSeconds;
        currentRecording.audio.sizeBytes = blob.size;
      }
      await persistFinalAudio();
      if (operation !== epoch) return;
      state = 'ready';
      if (currentRecording?.errorCode) error = EV.createProcessingError('audio_validation', { code: currentRecording.errorCode }).message;
      logger.info('Gravação finalizada');
      draw();
      if (autoTranscribe && !closeRequested && !currentRecording?.errorCode) await transcribe();
    } catch (failure) { if (operation === epoch) { recordFailure('storage', failure); fail(currentRecording?.persisted ? `${failure.message} Áudio preservado localmente; consulte o histórico.` : `${failure.message} O áudio NÃO está protegido até a confirmação do salvamento. Mantenha esta página aberta e tente Transcrever novamente.`, blob ? 'ready' : 'error'); } }
  };
  const transcribe = async () => {
    if (!EV.Auth.canAccess()) { draw(); return; }
    if (state !== 'ready' || !currentRecording || currentRecording.errorCode === 'TRANSCRIPTION_EMPTY') return;
    const operation = epoch;
    state = 'transcribing'; progressStage = 'preparing'; error = ''; draw();
    try {
      if (!currentRecording.persisted) await persistFinalAudio();
      currentRecording.attempted = true;
      const recordingId = currentRecording.id;
      let row = await EV.RecordingProcessor.processRecording(currentRecording.id, {
        automatic: false,
        isActive: () => operation === epoch,
        onStage: (next) => {
          if (operation !== epoch) return;
          progressStage = next;
          state = next === 'submitting' ? 'submitting' : 'transcribing';
          draw();
        },
      });
      if (operation !== epoch) return;
      if (!row) {
        progressStage = 'waiting';
        draw();
        const deadline = Date.now() + EV.CONFIG.REQUEST_TIMEOUT_MS + 30000;
        while (operation === epoch && EV.Auth.canAccess() && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 750));
          if (operation !== epoch || !EV.Auth.canAccess()) return;
          const saved = await EV.AudioStore.getRecording(recordingId);
          if (!saved || saved.ownerUserId !== EV.Auth.getCurrentUser()?.id) break;
          if (['success', 'failed', 'auth_required'].includes(saved.status) ||
              (saved.status === 'pending' && saved.processing?.lastError)) {
            row = saved;
            break;
          }
        }
        if (operation !== epoch) return;
        if (!row) { fail('O áudio continua salvo. Confira o andamento no histórico antes de tentar novamente.', 'ready'); return; }
      }
      currentRecording.exam = row.exam;
      text = row.transcription?.processedText || '';
      medicalCommands = row.commands || []; medicalCommandCount = medicalCommands.length;
      if (row.status === 'success') {
        currentRecording.status = 'success'; releaseAudio(); text = '';
        state = row.insertion?.skipped ? 'filtered' : EV.CONFIG.AUTO_SUBMIT ? 'sent' : 'success'; draw();
      } else {
        const lastError = row.processing?.lastError;
        const effectiveError = lastError && EV.createProcessingError(lastError.stage, lastError);
        currentRecording.errorCode = effectiveError?.code;
        currentRecording.verifyExam = EV.canRevalidateRecording(row);
        fail(effectiveError?.message || 'Áudio salvo localmente. Aguardando conexão; consulte o histórico.', 'ready');
      }
    } catch (failure) { if (operation === epoch) fail(failure.message, 'ready'); }
  };
  const showHistory = async () => {
    if (!EV.Auth.canAccess()) return;
    ui?.showHistory();
    try {
      await EV.AudioStore.cleanupRecordings();
      const recordings = (await EV.AudioStore.getRecentRecordings()).filter(row => row.ownerUserId === EV.Auth.getCurrentUser()?.id);
      const recordedIds = new Set(recordings.map((row) => row.id));
      const legacy = (await EV.LogStore.getLogs()).filter((row) => !recordedIds.has(row.id));
      EV.Monitoring.renderRecordings(ui.historyContent(), recordings, {
        onRetry: async (id) => { await EV.RecordingProcessor.processRecording(id); await showHistory(); },
        onDelete: async (id) => {
          if (!globalThis.confirm('Tem certeza que deseja excluir esta gravação local?')) return;
          if (!await EV.AudioStore.claim(id)) throw new Error('Gravação em processamento. Aguarde para excluir.');
          try { await EV.AudioStore.deleteRecording(id); } finally { await EV.AudioStore.release(id); }
          await showHistory(); await refreshPending();
        },
        onBack: () => { EV.Monitoring.releasePlayers(); ui?.hideHistory(); },
      });
      ui.historyContent().querySelector('.ev-legacy-history')?.remove();
      if (legacy.length) {
        const section = document.createElement('div'); section.className = 'ev-legacy-history'; ui.historyContent().append(section);
        let selectedId = null;
        const render = () => EV.Monitoring.render(section, legacy, selectedId, {
          onSelect: (id) => { selectedId = id; render(); }, onBack: () => { selectedId = null; render(); },
          onClear: async () => { if (globalThis.confirm('Apagar os logs antigos? Os áudios locais serão preservados.')) { await EV.LogStore.clearLogs(); legacy.splice(0); render(); } },
        }); render();
      }
    } catch (failure) { fail(`Falha ao abrir histórico: ${failure.message}`); }
  };
  const refreshPending = async () => {
    if (!EV.Auth.canAccess()) { ui?.auth(EV.Auth.getState(), preservedAudio); return; }
    try {
      const rows = (await EV.AudioStore.getRecentRecordings()).filter(row => row.ownerUserId === (EV.Auth.getCurrentUser()?.id || lastOwnerId));
      preservedAudio = rows.some(row => row.status === 'auth_required') || currentRecording?.persisted && currentRecording?.status !== 'success';
      ui?.auth(EV.Auth.getState(), preservedAudio);
      ui?.pending(rows.filter((row) => row.status !== 'success').length);
    } catch (failure) { logger.warn(`Armazenamento de áudio indisponível: ${failure.message}`); }
  };
  const showMedicalCommands = async () => {
    if (!EV.Auth.canAccess()) return;
    ui?.showCommands();
    const target = ui?.commandsContent();
    if (!target || !EV.MedicalCommandCatalog) return;
    const owner = EV.Auth.getCurrentUser()?.id;
    const valid = () => owner === EV.Auth.getCurrentUser()?.id && EV.Auth.canAccess();
    const render = options => {
      if (!valid()) return;
      const onOpenWeb = EV.Auth.getCurrentUser()?.role === 'DOCTOR' ? () => {
        const url = new URL('/app/my/commands', EV.CONFIG.API_BASE_URL);
        if (url.hostname === '0.0.0.0') url.hostname = '127.0.0.1';
        window.open(url.href, '_blank', 'noopener,noreferrer');
      } : undefined;
      EV.MedicalCommandCatalog.render(target, { ...options, onOpenWeb });
    };
    render({ loading: true });
    try {
      if (EV.Auth.getCurrentUser()?.role !== 'DOCTOR') { render({ error: 'Use Usuários / Médicos no painel administrativo para gerenciar comandos.' }); return; }
      const commands = await EV.PersonalCommands.list();
      await EV.PersonalCommands.load();
      render({ commands, source: EV.PersonalCommands.snapshot()?.source, onRetry: showMedicalCommands,
        onSave: async (command, body) => {
          if (!valid()) throw new Error('A sessão mudou.');
          await EV.PersonalCommands.save(command, body); if (valid()) await showMedicalCommands();
        } });
    } catch (failure) { render({ error: failure.message, onRetry: showMedicalCommands }); }
  };
  const closePanel = async () => {
    closeRequested = true;
    if (['recording', 'paused'].includes(state)) await stop();
    else if (state === 'requesting') {
      reset();
    } else if (['transcribing', 'submitting'].includes(state)) {
      // Cancelar antes de liberar o editor impede sobrescrever uma edição manual posterior.
      const stage = currentRecording?.currentStage || 'transcription';
      recordFailure(stage, new Error('Operação cancelada ao fechar o painel.'));
      epoch++;
      state = text ? 'recovery' : blob ? 'ready' : 'idle';
      draw();
    }
    EV.Monitoring.releasePlayers(); ui?.close();
  };
  const captureIdentityChanged = () => {
    if (!currentRecording?.identityAtStart) return false;
    const live = EV.getExamSnapshot();
    const result = EV.observeExamIdentity(currentRecording.identityAtStart, live);
    if (result.status === 'MISMATCH') recordIdentityChange(currentRecording, live, result);
    return Boolean(currentRecording.examIdentityInvalidation);
  };
  const reconcile = () => {
    let editor;
    try { editor = EV.findEdenEditor(); } catch { ui?.attach(null); return; }
    if (!ui) {
      if (!document.body || document.getElementById('eden-voice-transcriber-root')) return;
      ui = EV.createUI({ login: (login, password) => EV.Auth.login(login, password), validateSession: () => EV.Auth.validateSession(), logout: async () => { if (['recording', 'paused'].includes(state)) await stop(); await EV.Auth.logout(); }, start, pause: togglePause, resume: togglePause, stop: () => stop(), transcribe, reset, recordAgain: () => { reset(); return start(); }, close: closePanel, history: showHistory, commands: showMedicalCommands }); draw(); void refreshPending();
    }
    ui.attach(editor);
  };
  EV.bindEdenControls({
    busy: () => EV.RecordingProcessor.processingIds.size > 0 || ['requesting', 'recording', 'paused', 'stopping', 'transcribing', 'submitting'].includes(state),
    toggle: () => {
      ui?.open();
      if (!EV.Auth.canAccess()) return;
      if (['recording', 'paused'].includes(state)) { void stop(true); return; }
      if (state === 'ready') { void transcribe(); return; }
      if (['success', 'sent', 'filtered', 'error'].includes(state)) reset();
      if (state === 'idle') { reconcile(); void start(); }
    },
  });
  let scheduled = false;
  const observer = new MutationObserver((mutations) => {
    if (mutations.every((mutation) => ui?.root.contains(mutation.target))) return;
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(() => { scheduled = false; reconcile(); });
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
  // pushState não emite popstate; a sondagem cobre mudanças de URL sem mutação DOM.
  let routeTimer = setInterval(reconcile, 500);
  window.addEventListener('popstate', reconcile);
  window.addEventListener('hashchange', reconcile);
  window.addEventListener('pagehide', () => {
    if (currentRecording && !['success', 'error'].includes(currentRecording.status)) {
      const stage = currentRecording.currentStage || 'recording';
      recordFailure(stage, new Error('Página fechada durante a operação.'));
    }
    reset(); ui?.suspend(); observer.disconnect(); clearInterval(routeTimer);
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      routeTimer = setInterval(reconcile, 500);
      reconcile();
    }
  });
  let historyRefreshTimer;
  window.addEventListener('eden-recordings-changed', () => {
    void refreshPending();
    clearTimeout(historyRefreshTimer);
    if (ui?.isHistoryVisible()) historyRefreshTimer = setTimeout(() => { if (ui?.isHistoryVisible()) void showHistory(); }, 100);
  });
  window.addEventListener('eden-auth-audio-preserved', () => { preservedAudio = true; draw(); });
  window.addEventListener('eden-auth-changed', async () => {
    const nextOwner = EV.Auth.getCurrentUser()?.id;
    if (!EV.Auth.canAccess() || nextOwner !== lastOwnerId) ui?.commandsContent()?.replaceChildren();
    if (nextOwner && lastOwnerId && nextOwner !== lastOwnerId) {
      if (['recording', 'paused'].includes(state)) await stop();
      reset(); preservedAudio = false;
    }
    if (nextOwner) lastOwnerId = nextOwner;
    if (!EV.Auth.canAccess()) {
      preservedAudio ||= !!currentRecording?.persisted;
      if (['recording', 'paused'].includes(state)) await stop();
      EV.Monitoring.releasePlayers();
      if (state !== 'stopping') reset();
    }
    draw();
    if (EV.Auth.canAccess()) { await refreshPending(); await EV.RecordingProcessor.initialize(); }
  });
  void EV.Auth.initialize();
  void EV.RecordingProcessor.initialize().catch((failure) => logger.error(`Falha de recuperação local: ${failure.message}`));
  reconcile();
})();
