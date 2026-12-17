import { detectSystemCommands, consumeSystemCommands } from './systemCommandDetector.js';
import { segmentTranscription, buildFilteredText } from './clinicalSegmenter.js';
import { detectMeasurements } from './measurementDetector.js';
import { detectMedicalCommands } from './medicalCommandDetector.js';
import { filterClinicalDictation } from './clinicalDictationFilter.js';
import { renderMeasurements, detectBreastClockMeasurement, collectStructuredMeasurements } from './measurementParser.js';
import { calculateMeasurements } from './measurementCalculator.js';
import { NEXT_EXAM, normalizeClinical, PATIENT_MOVEMENT } from '../config/clinicalDictation.js';
import { resolveExamContext } from '../config/examCatalog.js';
export function prepareClinicalDictation(originalText, context = {}, logger = console, options = {}) {
  const resolvedExam = context.resolvedExam ?? (context.examName != null ? resolveExamContext(context.examName) : undefined);
  const examContext = resolvedExam ? resolvedExam.id : context.examContext ?? context.examContextId;
  if (resolvedExam) context = { ...context, resolvedExam };
  const originalSegments = segmentTranscription(originalText);
  const systemCommands = detectSystemCommands(originalText, originalSegments);
  const filterDetails = {};
  let filteredText = originalText, structuredMeasurements = [];
  const measurementEvents = [];
  try {
    logger.info('[Eden Voice] Filtrando fala clínica');
    const detection = detectMedicalCommands(originalText, { ...context, examContext });
    filterDetails.commandCandidates = detection.commands;
    if (options.classification) {
      // Validate before applying deterministic protection; ignore all model text by construction.
      buildFilteredText(originalSegments, options.classification);
      filterDetails.segments = originalSegments.map(segment => {
        const decision = options.classification.segments.find(s => s.id === segment.id);
        const commandCandidates = detection.commands.filter(c => c.start >= segment.start && c.end <= segment.end)
          .map(c => ({ ...c, execute: !c.negated }));
        const protectedCommands = commandCandidates.filter(c => !c.negated).map(c => c.id);
        const systemCommandCandidates = systemCommands.filter(c => c.start >= segment.start && c.end <= segment.end);
        const includeInReport = systemCommandCandidates.length > 0 || protectedCommands.length > 0 || decision.include;
        const reason = systemCommandCandidates.length ? 'system_command' : protectedCommands.length ? 'medical_command' : decision.reason;
        return { ...segment, role: 'unknown', intent: includeInReport ? 'report' : decision.reason,
          reason, includeInReport, systemCommandCandidates, commandCandidates, protectedCommands };
      });
    } else {
      const measurementHints = detectMeasurements(originalText, { ...context, examContext });
      filterDetails.measurementHints = measurementHints;
      ({ filteredText } = filterClinicalDictation(originalText, { ...context, examContext, systemCommands, protectedCommands: detection.commands, measurementHints }, filterDetails));
    }
    const segments = filterDetails.segments;
    for (const segment of segments) {
      const location = detectBreastClockMeasurement(segment.text, examContext);
      if (location) {
        segment.classifierReason = segment.reason || segment.intent;
        segment.reason = location.reason;
        segment.intent = location.reason === 'uncertain_clinical' ? location.reason : 'report';
        segment.includeInReport = true;
        if (location.possibleMeasurementRepair) {
          segment.possibleMeasurementRepair = true;
          segment.measurementReviewReason = 'DIMENSION_NOT_CONFIRMED';
          // Earlier extensions already stop before insertion on measurement errors.
          filterDetails.measurementError = 'MEASUREMENT_REVIEW_REQUIRED';
        }
      } else if (PATIENT_MOVEMENT.test(normalizeClinical(segment.text)) || NEXT_EXAM.test(normalizeClinical(segment.text))) {
        segment.intent = 'instruction';
        segment.reason = 'instruction';
        segment.includeInReport = false;
      }
    }
    structuredMeasurements = collectStructuredMeasurements(segments, { examContext }, measurementEvents);
    for (const entry of structuredMeasurements) {
      for (const index of entry.segmentIndexes) {
        const segment = segments[index];
        if (!segment.includeInReport) Object.assign(segment, { includeInReport: true, reason: 'clinical_measurement' });
      }
    }
    filteredText = segments.filter(segment => segment.includeInReport).map(segment => segment.text).join(' ');
    filterDetails.filteredText = filteredText;
    filterDetails.includedSegments = segments.filter(segment => segment.includeInReport).length;
    filterDetails.ignoredSegments = segments.length - filterDetails.includedSegments;
    logger.info(`[Eden Voice] Segmentos incluídos: ${filterDetails.includedSegments}`);
    logger.info(`[Eden Voice] Segmentos ignorados: ${filterDetails.ignoredSegments}`);
  } catch {
    // Preserve requested fallback for review, but never auto-insert an unfiltered transcript.
    filterDetails.failed = true;
    logger.warn('[Eden Voice] Falha no filtro; transcrição original preservada para revisão');
  }
  let text = filteredText, measurements = [];
  try {
    measurements = calculateMeasurements(structuredMeasurements, { events: measurementEvents });
    if (!filterDetails.failed) {
      const parts = filterDetails.segments.map(segment => segment.includeInReport ? consumeSystemCommands(segment.text) : '');
      text = renderMeasurements(parts, measurements);
    }
    let volumeExecuted = false;
    for (const command of systemCommands) {
      command.executed = !volumeExecuted && command.action === 'calculate_volume' && measurements.some(m => m.volumeSource === 'calculated');
      command.consumed = true;
      if (command.executed) {
        volumeExecuted = true;
        measurementEvents.push({ code: 'SYSTEM_COMMAND_EXECUTED' });
      }
      measurementEvents.push({ code: 'SYSTEM_COMMAND_CONSUMED' });
    }
    if (measurementEvents.length) filterDetails.measurementEvents = measurementEvents;
  } catch { filterDetails.measurementError = 'MEASUREMENT_PARSER_ERROR'; logger.warn('[Eden Voice] Falha nas medidas; texto clínico preservado'); }
  const mode = options.classification ? (options.mode || 'ai') : 'deterministic_fallback';
  const clinicalFilter = { mode, fallbackReason: options.classification ? null : 'AI_CLASSIFIER_NOT_CALLED', aiStatus: { state: options.classification ? 'completed' : 'not_called', called: false, code: options.classification ? null : 'AI_CLASSIFIER_NOT_CALLED', status: null, reason: options.classification ? null : 'local_deterministic_recovery' }, segments: (filterDetails.segments || []).map((s, id) => ({ id, include: s.includeInReport, reason: s.reason || s.intent,
    ...(s.possibleMeasurementRepair ? { possibleMeasurementRepair: true, measurementReviewReason: s.measurementReviewReason } : {}) })) };
  filterDetails.mode = mode;
  logger.info(`[Eden Voice] Clinical filter: ${mode === 'ai' ? 'AI' : mode}`);
  logger.info(`[Eden Voice] Segments: ${clinicalFilter.segments.length}`);
  logger.info(`[Eden Voice] Included: ${filterDetails.includedSegments || 0}`);
  logger.info(`[Eden Voice] Excluded: ${filterDetails.ignoredSegments || 0}`);
  logger.info(`[Eden Voice] Protected medical commands: ${(filterDetails.commandCandidates || []).filter(c => !c.negated).length}`);
  return { systemCommands, text, measurementText: text, filteredText, filterDetails, clinicalFilter, measurements, pipelineVersion: 5 };
}
