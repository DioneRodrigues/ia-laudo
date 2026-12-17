import { detectSystemCommands } from './systemCommandDetector.js';
import { detectMedicalCommands } from './medicalCommandDetector.js';
import { DICTATION_PATTERNS as P, EXAM_REPORT_TERMS, ECTOPIC_BREAST_REPORT, NEXT_EXAM, normalizeClinical, PATIENT_MOVEMENT } from '../config/clinicalDictation.js';
import { examContextIds, resolveExamContext } from '../config/examCatalog.js';

import { splitDictation, stripTrailingFillers } from './clinicalText.js';
import { detectMeasurements } from './measurementDetector.js';
export { splitDictation, stripTrailingFillers } from './clinicalText.js';
export function filterClinicalDictation(text, context = {}, details = {}) {
  const exam = context.resolvedExam ?? { ...resolveExamContext(context.examName),
    ...(context.examContext ?? context.examContextId ? { id: context.examContext ?? context.examContextId } : {}) };
  const contexts = examContextIds(exam);
  const protectedCommands = context.protectedCommands ?? detectMedicalCommands(text, context).commands;
  const measurementHints = context.measurementHints ?? detectMeasurements(text, context);
  const systemCommands = context.systemCommands ?? detectSystemCommands(text);
  let cursor = 0;
  const original = text;
  const segments = splitDictation(text).map((text) => {
    const start = original.indexOf(text, cursor);
    const end = start + text.length; cursor = end;
    const commandCandidates = protectedCommands.filter((c) => c.start >= start && c.end <= end);
    const confirmed = commandCandidates.filter((c) => !c.negated);
    const measurementHint = measurementHints.find((h) => h.start === start && h.end === end);
    const value = normalizeClinical(stripTrailingFillers(text));
    let intent = 'unknown';
    if (P.question.test(value)) intent = 'question';
    else if (NEXT_EXAM.test(value) || PATIENT_MOVEMENT.test(value) || P.instruction.test(value)) intent = 'instruction';
    else if (P.patient.test(value)) intent = 'patient_answer';
    else if (P.conversation.test(value)) intent = 'conversation';
    else if (P.report.test(value) || contexts.some(id => EXAM_REPORT_TERMS[id]?.test(value) ||
      (['mama', 'axilas'].includes(id) && ECTOPIC_BREAST_REPORT.test(value)))
      || (/^\d/.test(value) && P.axes.test(value))) intent = 'report';
    let reason = intent;
    if (measurementHint?.strongEvidence) { intent = 'report'; reason = measurementHint.examResolution === 'unresolved' ? 'strong_clinical_measurement' : 'clinical_measurement'; }
    if (confirmed.length) { intent = 'report'; reason = 'medical_command'; }
    else if (commandCandidates.length) { intent = 'unknown'; reason = 'negated_medical_command'; }
    const systemCommandCandidates = systemCommands.filter(c => c.start >= start && c.end <= end);
    if (systemCommandCandidates.length) { intent = 'report'; reason = 'system_command'; }
    return { text, ...(systemCommandCandidates.length ? { reason, systemCommandCandidates } : {}), ...(measurementHint ? { measurementHint, clinicalScore: measurementHint.clinicalScore, reason } : {}), ...(commandCandidates.length ? { reason, commandCandidates, protectedCommands: confirmed.map((c) => c.id), negated: !confirmed.length } : {}), role: 'unknown', intent, includeInReport: intent === 'report', confidence: intent === 'unknown' ? 0 : 0.95 };
  });
  // Roles describe no biometric identity; future diarization can enrich them.
  const result = { filteredText: segments.filter((s) => s.includeInReport).map((s) => s.text).join(' '), segments };
  Object.assign(details, result, { includedSegments: segments.filter((s) => s.includeInReport).length, ignoredSegments: segments.filter((s) => !s.includeInReport).length });
  return result;
}
