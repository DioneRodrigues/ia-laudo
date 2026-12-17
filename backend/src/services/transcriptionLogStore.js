import { sanitizeMonitoring, sanitizePipeline, createProcessingError } from './monitoringMetadata.js';
import { MEDICAL_COMMANDS } from './commandProcessor.js';
import { VOLUME_FORMULA } from './measurementCalculator.js';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export const MAX_LOG_ENTRIES = 100;

const safeString = (value, maximum = 120000) => typeof value === 'string' ? value.slice(0, maximum) : null;
const safeDate = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

const known = (...values) => values.find(value => typeof value === 'string' && value.trim())?.trim();
const validFields = obj => Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined));

function displayMetadata(entries) {
  const starts = entries.map(row => row.identityAtStart ?? row.examSnapshot);
  const stops = entries.map(row => row.examIdentityInvalidation?.phase === 'capture' ? null : row.identityAtStop);
  const before = entries.map(row => row.processing?.identityResult?.status === 'MISMATCH' ? null
    : row.processing?.identityBeforeInsert ?? row.identityBeforeInsert);
  const snapshots = [...starts, ...stops, ...before];
  const examDetail = field => known(...entries.map(row => row.exam?.[field] ?? row[field]),
    ...snapshots.flatMap(snapshot => [snapshot?.clinical?.[field], snapshot?.[field]]));
  return {
    patient: validFields({
      name: known(...entries.map(row => row.serverAudio?.patient?.name), ...entries.flatMap(row => [row.patient?.name, row.patientName]),
        ...snapshots.map(snapshot => snapshot?.patientName), ...entries.map(row => row.patient?.patientName)),
      patientId: known(...entries.map(row => row.patient?.patientId ?? row.patientId),
        ...snapshots.flatMap(snapshot => [snapshot?.identity?.patientId, snapshot?.patientId])),
    }),
    exam: validFields({
      name: known(...entries.map(row => row.serverAudio?.exam?.name), ...entries.flatMap(row => [row.exam?.name, row.examName]),
        ...entries.flatMap(row => [row.exam?.studyDescription, row.studyDescription]),
        ...snapshots.flatMap(snapshot => [snapshot?.examName, snapshot?.clinical?.studyDescription, snapshot?.studyDescription])),
      studyDescription: examDetail('studyDescription'), examCode: examDetail('examCode'), procedureCode: examDetail('procedureCode'),
    }),
  };
}

export function createTranscriptionLogStore({ maxEntries = MAX_LOG_ENTRIES } = {}) {
  const logs = [];
  const completionTokens = new Map();
  const trim = () => {
    while (logs.length > maxEntries) {
      const removed = logs.pop();
      completionTokens.delete(removed.id);
    }
  };
  const get = (id) => logs.find((entry) => entry.id === id);
  const tokenMatches = (expected, provided) => {
    if (typeof provided !== 'string' || !expected) return false;
    const a = Buffer.from(expected), b = Buffer.from(provided);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const mergeMetadata = (log, input) => {
    const metadata = sanitizeMonitoring(input);
    const patientName = known(input?.patient?.name, input?.patientName);
    const examName = known(input?.exam?.name, input?.examName);
    if (patientName) log.patient.name = safeString(patientName, 500);
    if (examName) log.exam.name = safeString(examName, 1000);
    for (const field of ['studyDescription', 'examCode', 'procedureCode']) {
      const value = known(input?.exam?.[field], input?.[field]);
      if (value) log.exam[field] = safeString(value, 1000);
    }
    const patientId = known(input?.patient?.patientId, input?.patientId);
    if (patientId) log.patient.patientId = safeString(patientId, 200);
    if (metadata.recordingId && !log.serverAudio) log.recordingId = metadata.recordingId;
    log.audio = { ...log.audio, ...Object.fromEntries(Object.entries(metadata.audio).filter(([, v]) => v !== undefined)) };
    if (metadata.examSnapshot && !log.examSnapshot) log.examSnapshot = metadata.examSnapshot;
    if (metadata.identityAtStop && !log.identityAtStop) log.identityAtStop = metadata.identityAtStop;
    if (metadata.examIdentityInvalidation && !log.examIdentityInvalidation) log.examIdentityInvalidation = metadata.examIdentityInvalidation;
    if (input?.processing) log.processing = { ...metadata.processing, attemptCount: log.processing?.attemptCount || metadata.processing.attemptCount };
    if (input?.insertion) log.insertion = metadata.insertion;
  };
  return Object.freeze({
    checkpoint(id, stage, status = 'success', code) { const log = get(id); if (!log) return; log.processing ||= {}; log.processing.checkpoints = [...(log.processing.checkpoints || []), { stage, status, code, timestamp: new Date().toISOString(), attempt: log.processing.attemptCount || 1 }].slice(-100); },
    rotateCompletionToken(id) { const token = randomBytes(32).toString('base64url'); completionTokens.set(id, token); return token; },
    metadata(id, input) { const log = get(id); if (log) mergeMetadata(log, input); },
    isOwner(id, userId) { return get(id)?.doctorUserId === userId; },
    receive(input, doctor) {
      const existing = logs.find(log => log.eventId === input.eventId && log.doctorUserId === (doctor?.id || null));
      if (existing) return existing.id;
      const { id } = this.begin({ doctor, patient: { patientName: input.patient?.name, gender: input.patient?.gender, age: input.patient?.age }, exam: input.exam, audio: input.audio, recordingId: input.recordingId, attemptCount: input.processing?.attemptCount || 1, recordingStartedAt: input.timestamp });
      const log = get(id); mergeMetadata(log, input);
      log.eventId = safeString(input.eventId, 180);
      log.status = input.status === 'success' ? 'success' : 'error';
      log.error = input.error ? createProcessingError(input.error.stage, input.error) : null;
      completionTokens.delete(id);
      return id;
    },
    begin({ doctor, patient, exam, audio, recordingId, recordingStartedAt, recordingFinishedAt, attemptCount }) {
      const previousAttempt = recordingId && doctor?.id ? Math.max(0, ...logs.filter(log =>
        log.recordingId === recordingId && log.doctorUserId === doctor.id).map(log => log.processing?.attemptCount || 0)) : 0;
      const attempt = Number.isSafeInteger(attemptCount) && attemptCount >= 1 ? attemptCount : previousAttempt + 1;
      const id = randomUUID();
      const token = randomBytes(32).toString('base64url');
      const now = new Date().toISOString();
      const log = {
        ...(recordingId ? { processing: { attemptCount: attempt } } : {}),
        id, recordingId: safeString(recordingId, 100) || undefined,
        doctorUserId: doctor?.id || null, doctorName: doctor?.name || null, doctorLogin: doctor?.login || null,
        timestamp: safeDate(recordingStartedAt) || now,
        date: null,
        time: null,
        patient: {
          name: safeString(patient?.patientName, 500),
          gender: safeString(patient?.gender, 100),
          age: safeString(patient?.age, 100),
          patientInfoRaw: safeString(patient?.patientInfoRaw, 500),
        },
        exam: {
          name: safeString(exam?.name, 1000),
          normalizedName: safeString(exam?.normalizedName, 1000),
          contextId: safeString(exam?.contextId, 100),
          ...(exam?.contextIds ? { contextIds: exam.contextIds } : {}),
          contextTrace: exam?.contextTrace,
          contextLabel: safeString(exam?.contextLabel, 100),
          matchedAlias: safeString(exam?.matchedAlias, 1000),
          source: ['exam_alias', 'structured', 'dictation'].includes(exam?.source) ? exam.source : null,
          resolution: ['manual', 'unresolved'].includes(exam?.resolution) ? exam.resolution : 'automatic',
        },
        audio: {
          durationSeconds: Number.isFinite(audio?.durationSeconds) ? Math.max(0, Math.min(audio.durationSeconds, 36000)) : 0,
          sizeBytes: Number.isSafeInteger(audio?.sizeBytes) ? Math.max(0, audio.sizeBytes) : 0,
        },
        recordingStartedAt: safeDate(recordingStartedAt),
        recordingFinishedAt: safeDate(recordingFinishedAt),
        transcription: { durationMs: 0, originalText: '', startedAt: now, finishedAt: null },
        commands: [],
        finalText: '',
        status: 'transcribing',
        error: null,
      };
      logs.unshift(log);
      completionTokens.set(id, token);
      trim();
      return { id, token };
    },
    serverAudio(id, metadata) { const log = get(id); if (log) { log.serverAudio = structuredClone(metadata); log.recordingId = metadata.recordingId; } },
    processingDecision(id, decision) { const log = get(id); if (log) Object.assign(log.processing ??= {}, decision); },
    audioDigest(id, sha256) { const log = get(id); if (log && /^[a-f0-9]{64}$/u.test(sha256)) log.audioSha256 = sha256; },
    attemptDisplayMetadata(id) {
      const log = get(id);
      if (!log) return undefined;
      return structuredClone({ patient: log.patient, exam: log.exam, examSnapshot: log.examSnapshot,
        identityAtStop: log.identityAtStop, examIdentityInvalidation: log.examIdentityInvalidation });
    },
    attemptMetadata(id) { return structuredClone(get(id)?.processing || {}); },
    serverAudioFor(id) { return get(id)?.serverAudio; },
    setExamContext(id, exam) {
      const log = get(id);
      if (log) Object.assign(log.exam, { contextId: exam.contextId, ...(exam.contextIds ? { contextIds: exam.contextIds } : {}), contextTrace: exam.contextTrace, contextLabel: exam.contextLabel, matchedAlias: exam.matchedAlias, source: exam.source, resolution: exam.resolution });
    },
    aiConfiguration(id, metadata) {
      const log = get(id); if (!log) return false;
      log.aiConfiguration = structuredClone(metadata); return true;
    },
    addTranscript(id, { originalText, filteredText, filterDetails, clinicalFilter, systemCommands, measurements, finalText, commands, durationMs }) {
      const log = get(id);
      if (!log) return false;
      log.transcription.originalText = safeString(originalText) || '';
      log.transcription.filteredText = filteredText;
      log.filterDetails = filterDetails;
      log.clinicalFilter = clinicalFilter;
      log.systemCommands = systemCommands || [];
      log.measurements = (measurements || []).map(m => {
        const rule = m.structure && m.volumeApplicable !== false && (m.type === 'dimensions3d' || Number.isFinite(m.volume)) ? VOLUME_FORMULA : null;
        return { ...m, calculation: { calculated: m.volumeSource !== 'physician_dictated' && Number.isFinite(m.volume), source: m.volumeSource,
          providedVolume: m.providedVolume, calculatedReferenceVolume: m.calculatedReferenceVolume, difference: m.difference, formula: rule?.formula || null, factor: rule?.factor ?? null,
          inputValues: m.values, inputUnit: m.unit, result: m.volume ?? null, unit: m.volumeUnit || null,
          reason: Number.isFinite(m.volume) ? null : m.volumeApplicable === false ? 'não aplicável' : !m.structure ? 'estrutura não identificada' : m.values?.length !== 3 ? 'dimensões insuficientes' : 'contexto, unidade ou dimensões não elegíveis' } };
      });
      log.transcription.finishedAt = new Date().toISOString();
      log.transcription.durationMs = Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : 0;
      log.commands = Array.isArray(commands) ? commands.slice(0, 1000).map((command) => ({
        id: safeString(command?.id, 200) || '',
        medicalCommandId: safeString(command?.medicalCommandId, 200) || null,
        ...(command.examContextId ? { examContextId: safeString(command.examContextId, 30) } : {}),
        doctorUserId: log.doctorUserId || null,
        executed: command?.executed ?? command?.execute ?? true,
        label: safeString(command?.label, 1000) || '',
        alias: safeString(command?.alias, 1000) || '',
        detectedText: safeString(command?.detectedText, 5000) || '',
        negated: command?.negated ?? false, execute: command?.execute ?? true,
        replacement: safeString(command?.replacement, 30000) || '',
      })) : [];
      log.commandCandidates = (filterDetails?.commandCandidates || []).map(candidate => ({ ...candidate, execute: log.commands.some(c => c.id === candidate.id && c.detectedText === candidate.detectedText) && !candidate.negated, replacement: candidate.replacement ?? MEDICAL_COMMANDS.find(c => c.id === candidate.id)?.replacement ?? '' }));
      log.finalText = safeString(finalText) || '';
      log.status = 'processing';
      return true;
    },
    finish(id, token, { status, error, metadata, pipeline } = {}) {
      const log = get(id);
      const expected = completionTokens.get(id);
      if (!log || !tokenMatches(expected, token) || !['success', 'error'].includes(status)) return false;
      const previousValidation = log.processing?.identityValidationCount || 0;
      const incomingValidation = metadata?.processing?.identityValidationCount;
      if (previousValidation && (!Number.isSafeInteger(incomingValidation) || incomingValidation < previousValidation)) return false;
      const clinical = sanitizePipeline(pipeline);
      if (clinical) {
        // Retain server-only classifier diagnostics when synchronizing a local retry.
        clinical.clinicalFilter = clinical.clinicalFilter ? { ...log.clinicalFilter, ...clinical.clinicalFilter } : log.clinicalFilter;
        this.addTranscript(id, clinical);
      }
      log.status = status;
      if (metadata) mergeMetadata(log, metadata);
      const reported = status === 'error' ? createProcessingError(error?.stage || 'transcription', error) : null;
      if (status === 'error' && log.error?.code === 'TRANSCRIPTION_EMPTY') {
        Object.assign(log.processing ??= {}, { retryDecision: 'manual_action_required', retryReason: log.error.code,
          suggestedAction: 'record_again', autoRetryable: false });
      } else log.error = reported;
      completionTokens.delete(id);
      return true;
    },
    fail(id, stage, message, durationMs, detail) {
      const log = get(id);
      if (!log) return false;
      log.status = 'error';
      log.transcription.finishedAt = new Date().toISOString();
      if (Number.isFinite(durationMs)) log.transcription.durationMs = Math.max(0, Math.round(durationMs));
      log.error = createProcessingError(stage || 'transcription', detail || {});
      return true;
    },
    list(history = []) {
      const groups = new Map();
      for (const entry of [...logs, ...history]) {
        const log = entry.error ? { ...entry, error: createProcessingError(entry.error.stage, entry.error) } : entry;
        const key = log.doctorUserId && log.recordingId ? JSON.stringify([log.doctorUserId, log.recordingId.toLowerCase()]) : log.id;
        const group = groups.get(key) || [];
        group.push(log);
        groups.set(key, group);
      }
      const results = [...groups.values()].map(group => {
        const project = (row, entries) => {
          const display = displayMetadata(entries);
          return { ...row, patient: { ...row.patient, ...display.patient }, exam: { ...row.exam, ...display.exam } };
        };
        if (!group[0].recordingId || !group[0].doctorUserId) return project(group[0], group);
        const attempts = new Map();
        for (const log of group) {
          const number = log.processing?.attemptCount || 1;
          const attempt = attempts.get(number) || { attempt: number, events: new Map() };
          const priority = (log.error?.code === 'TRANSCRIPTION_EMPTY' ? 4 : 0) + (log.eventId ? 0 : 2) + (log.status === 'success' || log.status === 'error' ? 1 : 0);
          const validation = log.processing?.identityValidationCount || 0;
          if (!attempt.log || validation > attempt.validation || (validation === attempt.validation && priority > attempt.priority)) {
            attempt.log = log; attempt.priority = priority; attempt.validation = validation;
          }
          for (const event of log.processing?.checkpoints || []) {
            const eventAttempt = event.attempt || number;
            const owner = attempts.get(eventAttempt) || (eventAttempt === number ? attempt : { attempt: eventAttempt, events: new Map() });
            const key = JSON.stringify([event.stage, event.status]);
            if (!owner.events.has(key)) owner.events.set(key, event);
            attempts.set(eventAttempt, owner);
          }
          attempts.set(number, attempt);
        }
        const all = [...attempts.values()].sort((a, b) => a.attempt - b.attempt);
        const latest = all.filter(item => item.log).at(-1).log;
        const attemptCheckpoints = attempt => [...attempt.events.values()].map(event =>
          event.stage === 'transcription' && event.status === 'failed' && attempt.log?.error?.code === 'TRANSCRIPTION_EMPTY'
            ? { ...event, code: 'TRANSCRIPTION_EMPTY' } : event);
        const checkpoints = all.flatMap(attemptCheckpoints);
        const displayRows = [latest, ...group.filter(row => row !== latest)
          .sort((a, b) => (b.processing?.attemptCount || 1) - (a.processing?.attemptCount || 1))];
        return { ...project(latest, displayRows), processing: { ...latest.processing, attemptCount: all.at(-1).attempt, checkpoints },
          attempts: all.map(item => ({ attempt: item.attempt, status: item.log?.status, error: item.log?.error,
            trigger: item.log?.processing?.attemptTrigger, retryDecision: item.log?.processing?.retryDecision,
            retryReason: item.log?.processing?.retryReason, timestamp: item.log?.processing?.lastAttemptAt || item.log?.attemptTimestamp || item.log?.timestamp,
            sha256: item.log?.audioSha256 || item.log?.serverAudio?.sha256, checkpoints: attemptCheckpoints(item) })) };
      });
      return structuredClone(results);
    },
    clear() { logs.splice(0); completionTokens.clear(); },
  });
}
