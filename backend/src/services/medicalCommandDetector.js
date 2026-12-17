import { MEDICAL_COMMANDS, findMedicalCommandCandidates } from './commandProcessor.js';
import { applicableMedicalCommands, resolveExamContext } from '../config/examCatalog.js';
import { isMedicalCommandNegated } from './medicalCommandNegation.js';
export function detectMedicalCommands(text, context = {}) {
  // An actual exam name is authoritative, including when unresolved.
  const exam = context.resolvedExam ?? resolveExamContext(context.examName ??
    (typeof context.examContext === 'string' ? context.examContext : context.examContext?.id));
  const allowed = applicableMedicalCommands(context.medicalCommands ?? MEDICAL_COMMANDS, exam);
  const commands = findMedicalCommandCandidates(text, allowed, { info() {}, warn() {} }).map(({ start, end, command, alias }) => ({
    id: command.id, ...(command.doctorUserId ? { medicalCommandId: command.id, doctorUserId: command.doctorUserId, examContextId: command.examContextId || command.exams?.[0], replacement: command.replacement, executed: false } : {}), label: command.label || command.id, alias, detectedText: text.slice(start, end), start, end,
    negated: isMedicalCommandNegated(text, start),
  }));
  return { count: commands.length, commands };
}
