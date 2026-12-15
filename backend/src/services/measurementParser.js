import { detectMeasurementSegment } from './measurementDetector.js';
import { DICTATION_PATTERNS as P, getMeasurementRule, normalizeClinical, NEXT_EXAM, PATIENT_MOVEMENT } from '../config/clinicalDictation.js';
import { MEASUREMENT_STRUCTURES, MEASUREMENT_SIGNALS } from '../config/measurementDetection.js';
import { consumeSystemCommands, detectSystemCommands } from './systemCommandDetector.js';
import { splitDictation, stripTrailingFillers } from './clinicalText.js';
const words = { zero: 0, um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20 };
export function normalizeMeasurementNumbers(text) {
  return normalizeClinical(text).replace(new RegExp(`\\b(${Object.keys(words).join('|')})\\b`, 'g'), (w) => words[w])
    .replace(/(\d+)\s+(?:virgula|ponto)\s+(\d+)/g, '$1.$2').replace(/(\d),(\d)/g, '$1.$2');
}
const number = '\\d+(?:\\.\\d+)?';
const axis = '(longitudinal|antero[ -]?posterior|ap|transversal|transverso)';
const unit = '(mm|cm|milimetros?|centimetros?)';
const doppler = /\b(?:ir|ip|velocidade|indice de resistencia|cm\s*\/\s*s)\b/u;
const thyroidDoppler = /\b(?:ps|psv|ed|edv|ir|ri|r|ip|velocidade|fluxo|indice de resistencia|cm\s*\/\s*s)\b/u;
const pair = new RegExp(`\\b${number}\\s*(?:x|por|vezes|×)\\s*${number}$`, 'u');
const continuation = new RegExp(`^(?:por|x|vezes|×)\\s*${number}(?:\\s*${unit})?[.]?$`, 'u');
export function joinMeasurementContinuation(previous, next, context) {
  const start = normalizeMeasurementNumbers(previous || '').replace(/[.]$/u, '');
  const end = normalizeMeasurementNumbers(next || '');
  if (!continuation.test(end) || !pair.test(start) || doppler.test(start)
    || [...start.matchAll(new RegExp(number, 'gu'))].length !== 2) return null;
  const hint = detectMeasurementSegment(previous, context);
  if (!hint.strongEvidence || !hint.structure || hint.values.length !== 2) return null;
  const rule = getMeasurementRule(hint.structure, context.examContext);
  if (rule?.competingTarget?.test(start)) return null;
  return `${previous.replace(/[.]$/u, '')} ${next}`;
}
// A localização no relógio mamário não representa uma dimensão.
const breastClock = new RegExp(`^(${number}.*?)\\s*,?\\s+as?\\s+(\\d{1,2})\\s+horas?[,\\s]+(?:(?:da|na)\\s+)?mama\\s+(?:direita|esquerda)[.!]?$`, 'u');
const breastDimensions = new RegExp(`^${number}(?:\\s*(?:por|x|vezes|×)\\s*${number}){0,2}(?:\\s*${unit})?$`, 'u');
const uncertainDimensions = new RegExp(`^${number}[,\\s]+[a-z]{2,}(?:\\s+${number})?[,]?$`, 'u');
export function detectBreastClockMeasurement(text, examContext) {
  if (examContext !== 'mama' || text.includes('?')) return null;
  const value = normalizeMeasurementNumbers(text).trim();
  if (P.instruction.test(value) || P.question.test(value) || P.patient.test(value) || P.conversation.test(value)) return null;
  // Decimal dots are valid in the dimension prefix.
  const match = value.match(breastClock);
  if (!match || +match[2] < 1 || +match[2] > 12) return null;
  const prefix = match[1].replace(/,\s*$/u, '').trim();
  if (breastDimensions.test(prefix)) return { reason: 'clinical_location', dimensions: prefix };
  if (uncertainDimensions.test(prefix)) return { reason: 'uncertain_clinical', possibleMeasurementRepair: true };
  return null;
}
const axisName = (s) => /^(ap|antero)/.test(s) ? 'anteroposterior' : /^trans/.test(s) ? 'transverse' : 'longitudinal';
const dimensionToken = `(${number})(?:\\s*${unit}\\b)?`;
const dimensionList = new RegExp(`^${dimensionToken}(?:\\s*(?:(?:por|x|vezes|×)\\s*|,\\s+)${dimensionToken}){0,2}$`, 'u');
const providedVolumePattern = new RegExp(`(?:^|[,;\\s])volume(?:\\s+(?:de|medindo))?\\s*[:=]?\\s*(${number})(?:\\s*(cm³|cm3|centimetros? cubicos?|ml))?$`, 'u');
const dimensionValues = new RegExp(dimensionToken, 'gu');
const leadingConnector = /^(?:por|x|vezes|×)\s*/u;
const trailingConnector = /\s*(?:\b(?:por|x|vezes)\b|×)$/u;
const incompatible = /\b(?:horas?|idade|anos?|ti[ -]?rads|chammas|conclusao|total|nodulo|cisto|lesao|massa)\b/u;
const otherPelvicFinding = /\b(?:miometrio|diu|colo|cervix|canal cervical|fundo de saco|foliculos?|miomas?|adenomiose|hidrossalpinge|trompas?)\b/u;
const excludedIntents = new Set(['question', 'patient_answer', 'instruction', 'conversation']);
const thickness = new RegExp(`(?:^|\\b(?:espessura\\s*(?:de\\s+)?|medindo\\s+|mede\\s+))${dimensionToken}$`, 'u');
const normalizeUnit = unit => /^(?:mm|mili)/u.test(unit) ? 'mm' : 'cm';

export function collectStructuredMeasurements(segments, { examContext, calculateVolume = false }, events = []) {
  const transvaginal = examContext === 'transvaginal';
  const entries = [];
  let active;
  function close() {
    if (!active) return;
    const { values, providedVolume, units, awaitingDimension, dimensionSegmentIndexes, ...measurement } = active;
    const hasMeasurement = values.length > 1 || (values.length === 1 && (units.size || transvaginal)) || providedVolume !== undefined;
    if (hasMeasurement || !transvaginal) {
      events.push({ code: 'MEASUREMENT_STRUCTURE_COMPLETED', structure: active.structure, segmentIndex: active.lastSegmentIndex });
    }
    if (hasMeasurement) {
      const rule = getMeasurementRule(active.structure, examContext);
      entries.push({ ...measurement, values, providedVolume, sourceText: active.segmentIndexes.map(i => segments[i].text).join(' '), type: !values.length ? 'volume' : values.length === 1 ? 'linear' : `dimensions${values.length}d`,
        unit: units.size === 1 ? [...units][0] : !units.size && (transvaginal ? values.length > 1 : values.length && calculateVolume) ? rule?.defaultUnit ?? null : null,
        ambiguous: units.size > 1 || (values.length === 3 && Boolean(awaitingDimension)), ...(values.length === 1 ? { value: values[0] } : {}),
        ...(transvaginal ? { dimensionSegmentIndexes } : {}),
        suspiciousValue: !transvaginal && !units.size && values.some(value => value > MEASUREMENT_SIGNALS.unitlessThyroidReviewThreshold) });
    }
    active = undefined;
  }
  for (const [index, segment] of segments.entries()) {
    const hasCommand = detectSystemCommands(segment.text).length > 0;
    const text = hasCommand ? consumeSystemCommands(segment.text) : segment.text;
    let value = normalizeMeasurementNumbers(stripTrailingFillers(text)).replace(/[.!?;]+$/u, '').trim();
    const dopplerMatch = value.match(thyroidDoppler);
    if (dopplerMatch) {
      events.push({ code: 'MEASUREMENT_DOPPLER_EXCLUDED', segmentIndex: index });
      value = value.slice(0, dopplerMatch.index).replace(/(?:[,;]|\be)\s*$/u, '').trim();
    }
    const structures = MEASUREMENT_STRUCTURES[examContext].filter(({ pattern }) => pattern.test(value));
    const medicalCommand = segment.commandCandidates?.length || segment.protectedCommands?.length;
    if (medicalCommand || incompatible.test(value) || P.question.test(value) ||
      P.patient.test(value) || P.instruction.test(value) || PATIENT_MOVEMENT.test(value)) { close(); continue; }
    if (transvaginal && (excludedIntents.has(segment.intent) || NEXT_EXAM.test(value) || P.conversation.test(value)
      || dopplerMatch || /\b(?:doppler|dista|distancia)\b/u.test(value) || /\?\s*$/u.test(text))) { close(); continue; }
    if (transvaginal && active && active.lastSegmentIndex === index - 1 && !active.values.length &&
      structures.some(s => s.structure === active.structure) && structures.every(s => getMeasurementRule(s.structure, examContext)?.calculateVolume) &&
      !/\d/u.test(value) && !otherPelvicFinding.test(value) && !/\b(?:volume|medindo|mede|dimensoes?)\b/u.test(value)) {
      active.lastSegmentIndex = index;
      active.segmentIndexes.push(index);
      events.push({ code: 'MEASUREMENT_CONTINUATION', structure: active.structure, segmentIndex: index });
      continue;
    }
    if (structures.length > 1) { close(); continue; }
    if (structures.length || active?.lastSegmentIndex !== index - 1) close();
    const structure = structures[0];
    if (transvaginal && structure?.structure === 'endometrio') {
      const matchStructure = value.match(structure.pattern);
      const suffix = value.slice(matchStructure.index + matchStructure[0].length).replace(/^[\s,:]+/u, '');
      const match = !dopplerMatch && !otherPelvicFinding.test(value) && suffix.match(thickness);
      if (match?.[2] && Number(match[1]) > 0) {
        events.push({ code: 'MEASUREMENT_STRUCTURE_STARTED', structure: structure.structure, segmentIndex: index },
          { code: 'MEASUREMENT_STRUCTURE_COMPLETED', structure: structure.structure, segmentIndex: index });
        entries.push({ structure: structure.structure, type: 'linear', value: Number(match[1]), unit: normalizeUnit(match[2]),
          segmentIndexes: [index], sourceText: segment.text, examResolution: 'resolved' });
      }
      continue;
    }
    if (transvaginal && !structure && segment.includeInReport && (!active || otherPelvicFinding.test(value))
      && /[a-z]/u.test(value) && !/^(?:volume|x|por|vezes)\b/u.test(value)) {
      for (const entry of parseUnstructuredMeasurements([segment.text], { examContext, joinContinuations: false })) {
        entries.push({ ...entry, segmentIndexes: [index] });
      }
    }
    if (transvaginal && otherPelvicFinding.test(value)) { close(); continue; }
    const provided = value.match(providedVolumePattern);
    if (provided) value = value.slice(0, provided.index).trimEnd().replace(/(?:[,;]|\be)\s*$/u, '').trimEnd();
    let dimensions = value;
    if (structure) {
      const match = value.match(structure.pattern);
      const prefix = value.slice(0, match.index).trim();
      if (prefix && !/^(?:o|(?:medidas?|dimensao|dimensoes) d[eo])$/u.test(prefix)) continue;
      dimensions = value.slice(match.index + match[0].length)
        .replace(/^[\s,:]+/u, '').replace(/^(?:medindo|mede|com dimensoes de)\s+/u, '');
      if (transvaginal) dimensions = dimensions.replace(/^[^\d]*?\b(?:medindo|mede|com dimensoes de)\s+/u, '');
    }
    const connector = leadingConnector.test(dimensions);
    const trailing = transvaginal && trailingConnector.test(dimensions);
    const list = (trailing ? dimensions.replace(trailingConnector, '') : dimensions).replace(leadingConnector, '').trim();
    const tokens = dimensionList.test(list) ? [...list.matchAll(dimensionValues)] : [];
    const values = tokens.map(token => Number(token[1]));
    const units = new Set(tokens.filter(token => token[2]).map(token => normalizeUnit(token[2])));
    // Preserve legacy axis-labelled dictation with exactly the detected numeric values.
    if (structure && !provided && !dopplerMatch && !values.length && !/-\s*\d/u.test(list) && /\b(?:antero[ -]?posterior|transverso|transversal|longitudinal|ap)\b/u.test(list)) {
      const hint = detectMeasurementSegment(text, { examContext });
      if (hint.strongEvidence && hint.values.length === [...list.matchAll(new RegExp(number, 'gu'))].length) {
        values.push(...hint.values);
        for (const match of list.matchAll(new RegExp(`\\b${unit}\\b`, 'gu'))) units.add(/^(mm|mili)/u.test(match[1]) ? 'mm' : 'cm');
      }
    }
    const anatomyOnly = transvaginal ? /^(?:|normal|normais|sem alteracoes)$/u.test(dimensions)
      : !dimensions && !dopplerMatch && /^(?:lobo (?:direito|esquerdo)|istmo)$/u.test(value);
    if (structure && (values.length || (provided && !dimensions) || anatomyOnly)) {
      active = { structure: structure.structure, values: [], units: new Set(), segmentIndexes: [], dimensionSegmentIndexes: [], examResolution: 'resolved' };
      events.push({ code: 'MEASUREMENT_STRUCTURE_STARTED', structure: active.structure, segmentIndex: index });
    }
    const continues = active && !structure && !dopplerMatch && ((provided && !dimensions) || (values.length > 0 &&
      (connector || units.size > 0 || (transvaginal && (active.awaitingDimension || trailing || values.length > 1))) && active.values.length + values.length <= 3 &&
      new Set([...active.units, ...units]).size <= 1));
    if (!active || (!structure && !continues)) { close(); continue; }

    if (!structure) events.push({ code: 'MEASUREMENT_CONTINUATION', structure: active.structure, segmentIndex: index });
    active.values.push(...values);
    if (values.length) active.dimensionSegmentIndexes.push(index);
    for (const value of units) active.units.add(value);
    active.awaitingDimension = trailing;
    active.lastSegmentIndex = index;
    active.segmentIndexes.push(index);
    active.preserveWording ||= !!dopplerMatch || (!tokens.length && values.length > 0) ||
      (!!structure && /^istmo\s+medindo\b/u.test(value)) ||
      (!!structure && !/^(?:lobo (?:direito|esquerdo)|istmo)\b/u.test(value));
    if (provided) {
      active.providedVolume = Number(provided[1]);
      active.providedVolumeUnit = provided[2] === 'ml' ? 'mL' : 'cm³';
      events.push({ code: 'VOLUME_PROVIDED', structure: active.structure, segmentIndex: index });
    }
    if (provided || dopplerMatch || hasCommand) close();
  }
  close();
  return entries;
}
export function parseMeasurements(text, context = {}, details = {}) {
  const sentences = splitDictation(text);
  const examContext = context.examContext ?? context.examContextId;
  if (['tireoide', 'transvaginal'].includes(examContext)) {
    const segments = sentences.map(text => ({ text, includeInReport: true }));
    const measurements = collectStructuredMeasurements(segments, { ...context, examContext }, details.events);
    details.measurements = measurements;
    return measurements;
  }
  const measurements = parseUnstructuredMeasurements(sentences, { ...context, examContext });
  details.measurements = measurements;
  return measurements;
}

function parseUnstructuredMeasurements(sentences, context) {
  const measurements = [];
  if (context.joinContinuations !== false) {
    for (let index = 1; index < sentences.length; index++) {
      const joined = joinMeasurementContinuation(sentences[index - 1], sentences[index], context);
      if (joined) sentences.splice(index - 1, 2, joined);
    }
  }
  for (const [index, sentence] of sentences.entries()) {
    const breastLocation = detectBreastClockMeasurement(sentence, context.examContext);
    if (breastLocation?.possibleMeasurementRepair) continue;
    let s = breastLocation?.dimensions ?? normalizeMeasurementNumbers(sentence);
    if (doppler.test(s)) continue;
    if (!/\b(rim|coledoco)\b/.test(s) && /^\d/.test(s)) {
      const previous = normalizeClinical(sentences[index - 1] || '');
      if (/^(rim(?: direito| esquerdo)?|coledoco)[.:]?$/u.test(previous)) s += ` ${previous}`;
    }
    const organs = [...s.matchAll(/\b(rim(?: direito| esquerdo)?|coledoco)\b/g)].map((m) => m[0].replace(' ', '_'));
    const unique = [...new Set(organs)];
    const hint = detectMeasurementSegment(sentence, context);
    const structure = unique.length === 1 ? unique[0] : hint.structure;
    const rule = getMeasurementRule(structure, context.examContext);
    const units = [...s.matchAll(new RegExp(`\\b${unit}\\b`, 'g'))].map((m) => /^(mm|mili)/.test(m[1]) ? 'mm' : 'cm');
    const resolvedUnit = new Set(units).size === 1 ? units[0] : !units.length && (!rule?.requiresCommand || context.calculateVolume) && rule?.exams.includes(context.examContext) ? rule.defaultUnit : null;
    const axesMatches = [...s.matchAll(new RegExp(`(${number})\\s*(?:${unit}\\s*)?${axis}\\b`, 'g'))];
    const triple = s.match(new RegExp(`(${number})\\s*(?:x|por|vezes|×)\\s*(${number})(?:\\s*(?:x|por|vezes|×)\\s*(${number}))?\\b`));
    let values, axes;
    if (axesMatches.length) {
      axes = Object.fromEntries(axesMatches.map((m) => [axisName(m[3]), Number(m[1])]));
      values = axesMatches.map((m) => Number(m[1]));
    } else if (triple) values = triple.slice(1).filter(Boolean).map(Number);
    if (hint.structure?.endsWith('_tireoide') && hint.containsMeasurement && hint.values.length >= 2) {
      values = hint.values; axes = undefined;
    }
    if (values) {
      const numericCount = [...s.matchAll(/\d+(?:\.\d+)?/g)].length;
      measurements.push({ structure, type: values.length === 3 ? 'dimensions3d' : 'dimensions2d', values, ...(axes ? { axes } : {}), unit: resolvedUnit, examResolution: hint.examResolution,
        ...(hint.suspiciousValue ? { suspiciousValue: true } : {}),
        ambiguous: /-\s*\d/.test(s) || !!rule?.competingTarget?.test(s) || unique.length > 1 || numericCount !== values.length || (axes && Object.keys(axes).length !== values.length) || new Set(units).size > 1, sourceText: sentence });
    } else {
      for (const m of s.matchAll(new RegExp(`(${number})\\s*${unit}\\b`, 'g'))) measurements.push({ structure, type: 'linear', value: Number(m[1]), unit: /^(mm|mili)/.test(m[2]) ? 'mm' : 'cm', sourceText: sentence });
    }
  }
  return measurements;
}
export const formatMeasurementNumber = (n) => n.toLocaleString('pt-BR', { useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 3 });
export function renderMeasurements(text, measurements) {
  let output = text;
  for (const m of measurements) {
    if (m.ambiguous || m.volumeSource === 'physician_dictated') continue;
    const rawNumber = `(?:\\d+(?:[.,]\\d+)?|zero|um|uma|dois|duas|três|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)`;
    const spoken = `${rawNumber}(?:\\s+v[íi]rgula\\s+${rawNumber})?`;
    let normalized = m.sourceText.replace(new RegExp(`\\b${spoken}\\s+(?:por|vezes|x|×)\\s+${spoken}(?:\\s+(?:por|vezes|x|×)\\s+${spoken})?`, 'gi'), (match) => normalizeMeasurementNumbers(match).replace(/\s+(por|vezes|x|×)\s+/g, ' x ').replace(/(\d)\.(\d)/g, '$1,$2'));
    normalized = normalized.replace(/(\d)\.(\d)/g, '$1,$2');
    if (m.volume === undefined) { output = output.replace(m.sourceText, normalized); continue; }
    if (m.structure?.startsWith('lobo_') && /^lobo (?:direito|esquerdo)[\s,:]*[\d\s.,x]+(?:cm|mm)?[.!]?$/i.test(normalized.trim())) {
      const label = m.structure.includes('direito') ? 'Lobo direito' : 'Lobo esquerdo';
      output = output.replace(m.sourceText, `${label} ${m.values.map(formatMeasurementNumber).join(' x ')} ${m.unit}. Volume: ${formatMeasurementNumber(m.volume)} cm³.`);
      continue;
    }
    // Preserve all clinical qualifiers; append deterministic dimensions and volume to their source segment.
    const label = m.structure.replaceAll('_', ' ');
    output = output.replace(m.sourceText, `${normalized} ${label}: ${m.values.map(formatMeasurementNumber).join(' x ')} ${m.unit}. Volume aproximado: ${formatMeasurementNumber(m.volume)} cm³.`);
  }
  return output;
}
