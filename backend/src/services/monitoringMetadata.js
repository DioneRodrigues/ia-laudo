import '../../public/errorMessages.js';
export const createProcessingError = globalThis.EdenVoice.createProcessingError;
const string = (v, max = 200) => typeof v === 'string' ? v.slice(0, max) : undefined;
const number = (v) => Number.isFinite(v) && v >= 0 ? v : undefined;
const bool = (v) => typeof v === 'boolean' ? v : undefined;
const reason = value => typeof value === 'string' && /^[a-zA-Z_0-9.-]{1,100}$/.test(value) ? value : undefined;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const identityFields = ['patientId', 'accessionNumber', 'studyInstanceUID', 'studyId', 'examId', 'procedureId'];
const evidenceFields = value => Array.isArray(value) ? identityFields.filter(field => value.includes(field)) : undefined;
const stages = new Set(['capture', 'storage', 'audio_storage', 'audio_validation', 'transcription', 'clinical_filter', 'measurements', 'commands', 'command-processing', 'insertion', 'eden-editor', 'eden_submission', 'context']);
const traceList = input => Array.isArray(input) ? input.slice(0, 20).map(item => string(item, 200)).filter(Boolean) : [];
const contextTrace = trace => trace && {
  originalName: string(trace.originalName, 1000), normalizedName: string(trace.normalizedName, 1000), routeStudyId: reason(trace.routeStudyId),
  status: reason(trace.status), mainSource: reason(trace.mainSource), candidate: reason(trace.candidate), decisionReason: reason(trace.decisionReason),
  compositeMatch: bool(trace.compositeMatch), primaryContext: reason(trace.primaryContext), matchedAlias: string(trace.matchedAlias, 200), resolvedContexts: traceList(trace.resolvedContexts),
  genericExamLabel: bool(trace.genericExamLabel), candidateContexts: traceList(trace.candidateContexts),
  conflictingSources: traceList(trace.conflictingSources), matchedAliases: traceList(trace.matchedAliases), events: traceList(trace.events),
  candidateSources: (Array.isArray(trace.candidateSources) ? trace.candidateSources : []).slice(0, 8).map(item => ({
    source: reason(item?.source), candidates: traceList(item?.candidates),
  })),
  sources: (Array.isArray(trace.sources) ? trace.sources : []).slice(0, 7).map(item => ({
    source: reason(item?.source), value: string(item?.value, 1000), normalizedValue: string(item?.normalizedValue, 1000),
    candidate: reason(item?.candidate), candidates: traceList(item?.candidates), matchedAliases: traceList(item?.matchedAliases),
    matchedRule: reason(item?.matchedRule), priority: count(item?.priority), generic: bool(item?.generic),
  })),
  clinicalEvidence: trace.clinicalEvidence && { candidate: reason(trace.clinicalEvidence.candidate),
    candidates: traceList(trace.clinicalEvidence.candidates), signals: Object.fromEntries(['tireoide', 'escroto', 'axilas'].map(id =>
      [id, traceList(trace.clinicalEvidence.signals?.[id])])) },
};
const examSnapshot = snapshot => snapshot && {
  examName: string(snapshot.examName, 1000), patientName: string(snapshot.patientName, 500),
  capturedAt: string(snapshot.capturedAt, 40),
  source: reason(snapshot.source), captureReason: reason(snapshot.captureReason),
  enrichmentStatus: reason(snapshot.enrichmentStatus), enrichmentReason: reason(snapshot.enrichmentReason),
  enrichmentHttpStatus: count(snapshot.enrichmentHttpStatus),
  examContextId: reason(snapshot.examContextId),
  clinical: { procedureCode: string(snapshot.clinical?.procedureCode, 100), examCode: string(snapshot.clinical?.examCode, 100), studyDescription: string(snapshot.clinical?.studyDescription ?? snapshot.studyDescription, 1000) },
  identity: Object.fromEntries(identityFields
    .filter(key => typeof snapshot.identity?.[key] === 'string' && /^[\w.:-]{1,200}$/.test(snapshot.identity[key]))
    .map(key => [key, snapshot.identity[key]])),
  fields: Object.fromEntries(identityFields.filter(key => typeof snapshot.fields?.[key]?.present === 'boolean').map(key => {
    const field = snapshot.fields[key];
    return [key, { present: field.present, source: reason(field.source), strength: reason(field.strength), stable: bool(field.stable) }];
  })),
};
const identityResult = value => value && {
  status: ['MATCH', 'MISMATCH', 'UNAVAILABLE'].includes(value.status) ? value.status : undefined,
  reason: reason(value.reason), field: reason(value.field), contextCheck: reason(value.contextCheck),
  navigationReason: reason(value.navigationReason), attempts: number(value.attempts),
  validation: count(value.validation), confidence: reason(value.confidence),
  matchedBy: evidenceFields(value.matchedBy), mismatchedBy: evidenceFields(value.mismatchedBy), missingFields: evidenceFields(value.missingFields),
};
export function sanitizeMonitoring(input = {}) {
  const audio = input.audio || {}, diagnostics = audio.diagnostics, processing = input.processing || {};
  const track = diagnostics?.track || {};
  return {
    examSnapshot: examSnapshot(input.identityAtStart ?? input.examSnapshot),
    identityAtStop: examSnapshot(input.identityAtStop),
    examIdentityInvalidation: input.examIdentityInvalidation && {
      ...identityResult(input.examIdentityInvalidation), phase: reason(input.examIdentityInvalidation.phase),
      timestamp: string(input.examIdentityInvalidation.timestamp, 40), snapshot: examSnapshot(input.examIdentityInvalidation.snapshot),
    },
    recordingId: string(input.recordingId, 100),
    audio: { durationSeconds: number(audio.durationSeconds), durationMs: number(audio.durationSeconds * 1000), sizeBytes: number(audio.sizeBytes), mimeType: string(audio.mimeType, 100),
      ...(diagnostics ? { diagnostics: { status: ['ok', 'silent', 'too_short', 'empty_blob', 'track_muted', 'track_ended', 'decode_failed', 'unknown'].includes(diagnostics.status) ? diagnostics.status : 'unknown',
        valid: bool(diagnostics.valid), code: string(diagnostics.code, 100), validationReason: string(diagnostics.validationReason, 100), validationDecision: string(diagnostics.validationDecision, 100), version: number(diagnostics.version), decodedDurationMs: number(diagnostics.decodedDurationMs), signal: { rms: number(diagnostics.signal?.rms), peak: number(diagnostics.signal?.peak), hasUsefulSignal: bool(diagnostics.signal?.hasUsefulSignal) },
        track: { enabled: bool(track.enabled), muted: bool(track.muted), readyState: ['live', 'ended'].includes(track.readyState) ? track.readyState : undefined, sampleRate: number(track.sampleRate), channelCount: number(track.channelCount) } } } : {}) },
    processing: { finalExamSnapshot: examSnapshot(processing.finalExamSnapshot), status: ['pending', 'failed', 'success', 'uploading', 'processing', 'transcribed', 'inserting'].includes(processing.status) ? processing.status : undefined,
      identityCurrent: examSnapshot(processing.identityCurrent), identityBeforeInsert: examSnapshot(processing.identityBeforeInsert ?? input.identityBeforeInsert),
      identityResult: identityResult(processing.identityResult), contextTrace: contextTrace(processing.contextTrace),
      identityPhase: reason(processing.identityPhase), identityValidationCount: count(processing.identityValidationCount),
      identityCaptureCount: count(processing.identityCaptureCount),
      identityRevalidations: (Array.isArray(processing.identityRevalidations) ? processing.identityRevalidations : []).slice(-10)
        .filter(check => count(check?.validation) !== undefined)
        .map(check => ({ ...identityResult(check), snapshot: examSnapshot(check.snapshot) })),
      identityEvents: (Array.isArray(processing.identityEvents) ? processing.identityEvents : []).slice(-30)
        .filter(event => /^EXAM_IDENTITY_[A-Z_]{1,50}$/.test(event?.code || ''))
        .map(event => ({ code: event.code, timestamp: string(event.timestamp, 40), ...identityResult(event) })),
      attemptCount: number(processing.attemptCount), retryCount: number(processing.retryCount), retryDecision: string(processing.retryDecision, 50), attemptTrigger: ['user', 'automatic'].includes(processing.attemptTrigger) ? processing.attemptTrigger : undefined, suggestedAction: reason(processing.suggestedAction), retryReason: string(processing.retryReason, 100), lastAttemptAt: string(processing.lastAttemptAt, 40), autoRetryable: bool(processing.autoRetryable),
      checkpoints: (Array.isArray(processing.checkpoints) ? processing.checkpoints : []).slice(-100).filter(c => stages.has(c?.stage)).map(c => ({ stage: c.stage, status: ['success', 'failed', 'unknown', 'skipped'].includes(c.status) ? c.status : 'unknown', timestamp: string(c.timestamp, 40), attempt: number(c.attempt), code: /^[A-Z_0-9]{1,100}$/.test(c.code || '') ? c.code : undefined })) },
    insertion: { success: bool(input.insertion?.success), skipped: bool(input.insertion?.skipped), insertedAt: string(input.insertion?.insertedAt, 40) },
  };
}

// Clinical results are accepted only on the capability-authorized status callback.
// Pick known fields rather than persisting arbitrary client JSON.
export function sanitizePipeline(input) {
  if (!input || typeof input.finalText !== 'string') return null;
  const list = value => Array.isArray(value) ? value.slice(0, 1000) : [];
  const command = c => ({ id: string(c?.id), medicalCommandId: string(c?.medicalCommandId), doctorUserId: string(c?.doctorUserId), examContextId: reason(c?.examContextId), executed: bool(c?.executed), label: string(c?.label, 1000), alias: string(c?.alias, 1000), detectedText: string(c?.detectedText, 5000), replacement: string(c?.replacement, 30000), negated: bool(c?.negated), execute: bool(c?.execute) });
  const segment = s => ({ id: number(s?.id), text: string(s?.text, 10000), includeInReport: bool(s?.includeInReport), include: bool(s?.include), reason: reason(s?.reason), intent: reason(s?.intent), classifierReason: reason(s?.classifierReason), possibleMeasurementRepair: bool(s?.possibleMeasurementRepair), measurementReviewReason: reason(s?.measurementReviewReason) });
  return {
    originalText: string(input.originalText, 120000), filteredText: string(input.filteredText, 120000), finalText: string(input.finalText, 120000), durationMs: number(input.durationMs),
    clinicalFilter: input.clinicalFilter ? { mode: ['ai', 'deterministic_fallback'].includes(input.clinicalFilter.mode) ? input.clinicalFilter.mode : undefined, fallbackReason: reason(input.clinicalFilter.fallbackReason), segments: list(input.clinicalFilter.segments).map(segment) } : undefined,
    filterDetails: input.filterDetails ? { mode: string(input.filterDetails.mode, 100), failed: bool(input.filterDetails.failed), measurementError: reason(input.filterDetails.measurementError), includedSegments: number(input.filterDetails.includedSegments), ignoredSegments: number(input.filterDetails.ignoredSegments), measurementEvents: list(input.filterDetails.measurementEvents).map(e => ({ code: reason(e?.code), structure: string(e?.structure, 100), segmentIndex: number(e?.segmentIndex) })), segments: list(input.filterDetails.segments).map(segment), commandCandidates: list(input.filterDetails.commandCandidates).map(command) } : undefined,
    commands: list(input.commands).map(command),
    systemCommands: list(input.systemCommands).map(c => ({ id: string(c?.id), label: string(c?.label), detectedText: string(c?.detectedText), action: string(c?.action), executed: bool(c?.executed), consumed: bool(c?.consumed) })),
    measurements: list(input.measurements).map(m => ({ structure: string(m?.structure), type: string(m?.type, 100), values: list(m?.values).slice(0, 10).map(number), value: number(m?.value), unit: string(m?.unit, 20), volume: number(m?.volume), volumeUnit: string(m?.volumeUnit, 20),
      structureFamily: string(m?.structureFamily, 100), measurementAnatomy: string(m?.measurementAnatomy, 100), laterality: string(m?.laterality, 20),
      volumeSource: ['physician_dictated', 'calculated'].includes(m?.volumeSource) ? m.volumeSource : undefined,
      volumeApplicable: bool(m?.volumeApplicable),
      providedVolume: number(m?.providedVolume), providedVolumeUnit: string(m?.providedVolumeUnit, 20),
      calculatedReferenceVolume: number(m?.calculatedReferenceVolume), difference: Number.isFinite(m?.difference) ? m.difference : undefined, ambiguous: bool(m?.ambiguous), axes: m?.axes ? { longitudinal: number(m.axes.longitudinal), anteroposterior: number(m.axes.anteroposterior), transverse: number(m.axes.transverse) } : undefined })),
  };
}
