import { classifierPromptRequest } from './promptService.js';
import { classifierError } from './clinicalClassifierDiagnostics.js';
import OpenAI from 'openai';
import { CLASSIFICATION_REASONS, validateClassification } from './clinicalSegmenter.js';
import { CLINICAL_FILTER_CONFIG } from '../config/clinicalFilter.js';
import { CLASSIFIER_PROMPT } from '../config/clinicalFilterPrompt.js';
export { CLASSIFIER_PROMPT } from '../config/clinicalFilterPrompt.js';
const schema = {
  type: 'object', additionalProperties: false, required: ['segments'], properties: {
    segments: { type: 'array', items: { type: 'object', additionalProperties: false,
      required: ['id', 'include', 'reason'], properties: {
        id: { type: 'integer' }, include: { type: 'boolean' }, reason: { type: 'string', enum: CLASSIFICATION_REASONS },
      } } },
  },
};
export function createClinicalSegmentClassifier({ env = process.env, createClient = (options) => new OpenAI(options) } = {}) {
  return async function classifyClinicalSegments({ segments, examContext, signal, prompt, onPromptUsed, timeoutMs = CLINICAL_FILTER_CONFIG.TIMEOUT_MS }) {
    if (!env.OPENAI_API_KEY?.trim()) throw classifierError('AI_CLASSIFIER_NOT_CALLED', 'missing_api_key');
    if (segments.length > 500 || segments.reduce((n, s) => n + s.text.length, 0) > 60000) throw classifierError('AI_CLASSIFIER_NOT_CALLED', 'input_limit');
    const client = createClient({ apiKey: env.OPENAI_API_KEY, timeout: timeoutMs, maxRetries: 0 });
    const built = classifierPromptRequest(prompt, examContext, segments);
    onPromptUsed?.(built.metadata);
    const response = await client.responses.create({
      model: env.CLINICAL_FILTER_MODEL || 'gpt-4o-mini', store: false,
      instructions: built.instructions,
      input: built.input,
      text: { format: { type: 'json_schema', name: 'clinical_segments', strict: true, schema: {
        ...schema, properties: { segments: { type: 'array', minItems: segments.length, maxItems: segments.length,
          items: { anyOf: [true, false].map(include => ({ type: 'object', additionalProperties: false,
            required: ['id', 'include', 'reason'], properties: {
              id: { type: 'integer', enum: segments.map(s => s.id) },
              include: { type: 'boolean', enum: [include] },
              reason: { type: 'string', enum: include ? ['report', 'system_command'] : CLASSIFICATION_REASONS.filter(reason => !['report', 'system_command'].includes(reason)) },
            },
          })) },
        } },
      } } },
      max_output_tokens: 16000,
    }, { signal });
    if (typeof response.output_text !== 'string' || !response.output_text.trim()) throw classifierError('AI_CLASSIFIER_EMPTY_RESPONSE', 'empty_or_refused_response', 200);
    if (response.status !== 'completed') throw classifierError('AI_CLASSIFIER_SCHEMA_ERROR', 'incomplete_response', 200);
    let parsed;
    try { parsed = JSON.parse(response.output_text); }
    catch { throw classifierError('AI_CLASSIFIER_INVALID_JSON', 'invalid_json', 200); }
    try { return validateClassification(segments, parsed); }
    catch { throw classifierError('AI_CLASSIFIER_SCHEMA_ERROR', 'invalid_segment_decisions', 200); }
  };
}
export const classifyClinicalSegments = createClinicalSegmentClassifier();
