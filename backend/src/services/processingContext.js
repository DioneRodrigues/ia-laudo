import { createPromptService } from './promptService.js';
import { createDoctorAiProfileService } from './doctorAiProfileService.js';
import { resolveExamContext } from '../config/examCatalog.js';
export function createProcessingContextService(database, commandRuntime, options = {}) {
  const prompts = createPromptService(database, options), profiles = createDoctorAiProfileService(database);
  return { async load(request, examName, structured) {
    const exam = resolveExamContext(examName, structured);
    // Commands remain fail-closed as in Phase 4; do not switch to shared legacy on database failure.
    const medicalCommands = await commandRuntime.load(request);
    const applicable = medicalCommands.filter(c => c.exams?.includes('global') || c.exams?.includes(exam.id));
    const [doctor, transcriptionTemplate, filterTemplate] = await Promise.all([
      profiles.loadContext(request.user, applicable, prompts.profileEnabled),
      prompts.getActivePrompt('transcription.base'), prompts.getActivePrompt('clinical_filter.base'),
    ]);
    const context = { doctor, examContext: exam };
    const transcriptionPrompt = prompts.buildTranscriptionPrompt(transcriptionTemplate, context);
    const clinicalFilterPrompt = prompts.buildClinicalFilterPrompt(filterTemplate, context);
    const degradation = [...doctor.degradation, ...[transcriptionTemplate, filterTemplate].map(t => t.metadata.fallbackReason).filter(r => r && r !== 'LEGACY_CONFIGURED')];
    return { medicalCommands: exam.ambiguous ? medicalCommands : applicable, examName, transcriptionPrompt, clinicalFilterPrompt,
      metadata: { doctorProfileLoaded: doctor.applied, doctorProfileApplied: false, doctorProfileUpdatedAt: doctor.profileUpdatedAt,
        vocabularyCount: transcriptionPrompt.metadata.vocabularyCount, medicalCommandsAvailable: applicable.length,
        degradation, transcription: null, clinicalFilter: null } };
  } };
}
