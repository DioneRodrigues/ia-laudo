import { DICTATION_PATTERNS as P, normalizeClinical, NEXT_EXAM, PATIENT_MOVEMENT } from '../config/clinicalDictation.js';
import { findMeasurementStructures, MEASUREMENT_STRUCTURES, MEASUREMENT_SIGNALS } from '../config/measurementDetection.js';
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
const dimensionToken = `(${number})(?:\\s*${unit}\\b)?`;
const connector = '(?:por|x|vezes|×)';
const dimensionList = new RegExp(`^${dimensionToken}(?:\\s*(?:${connector}\\s*|,\\s+)${dimensionToken}){0,2}$`, 'u');
const dimensionValues = new RegExp(dimensionToken, 'gu');
const leadingConnector = /^(?:\b(?:por|x|vezes)\b|×)\s*/u;
const trailingConnector = /\s*(?:\b(?:por|x|vezes)\b|×)$/u;
const volume = new RegExp(`(?:^|[,\\s])volume(?:\\s+(?:aproximado|estimado))?(?:\\s+(?:de|medindo|igual a))?\\s*[:=]?\\s*(?:(?:cerca de|aproximadamente)\\s+)?(${number})(?:\\s*(cm³|cm3|centimetros? cubicos?|ml))?(?:[,\\s]+(?:aproximadamente|estimado))?$`, 'u');
const dimensionsCue = /\b(?:medindo|mede|dimens(?:ao|oes)(?: de)?|espessura(?: de)?)\s+/u;
const limit = /\b(?:conclusao|idade|anos?|data|numero (?:do|de) exame|quantidade|laboratoriais?|glicemia|hemoglobina|creatinina|tsh|t4|hba1c|leucocitos|mg\s*\/\s*dl|mmol\s*\/\s*l)\b/u;
const doppler = /^(?:fluxo|doppler)\b|\b(?:ps|psv|ed|edv|ir|ri|ip|velocidade|indice de resistencia|cm\s*\/\s*s)\b/u;
const classification = /\b(?:ti[ -]?rads|bi[ -]?rads|chammas)\b/u;
const location = /\b(?:horas?|mamilo|dista|distancia)\b/u;
const locationSuffix = new RegExp(`(?:,\\s*|\\s+)(?=as?\\s+${number}\\s+horas?\\b|dista(?:ndo)?\\b|distancia\\b|(?:a\\s+)?${number}\\s*${unit}\\s+(?:do|ao)\\s+mamilo\\b)`, 'u');
const competing = /\b(?:miometrio|diu|colo|cervix|fundo de saco|trompas?)\b/u;
const excludedIntents = new Set(['question', 'patient_answer', 'instruction', 'conversation']);
const anatomyLead = /^(?:|[oa]|(?:medidas?|dimensao|dimensoes) d[oa]|observa-se|presenca de)$/u;
const normalOnly = /^(?:|normal|normais|sem alteracoes)$/u;
const lateral = /^(?:e\s+)(?:[oa]\s+)?(direit[oa]|esquerd[oa])\b/u;
const normalizeUnit = value => /^(?:mm|mili)/u.test(value) ? 'mm' : 'cm';
const axisName = value => /^(?:ap|antero)/u.test(value) ? 'anteroposterior' : /^trans/u.test(value) ? 'transverse' : 'longitudinal';
const axisToken = new RegExp(`^(?:${axis}\\s+)?${dimensionToken}(?:\\s*${axis})?$`, 'u');

function resolveMeasurementStructure(value, previous, matches) {
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    // A finding nested in an organ needs its own measurement cue.
    const finding = matches.at(-1);
    if (matches.length === 2 && finding.finding && !matches[0].finding && dimensionsCue.test(value.slice(finding.end))) {
      const anatomy = matches[0].anatomy;
      if (anatomy === 'axilas' && finding.structure === 'linfonodo') {
        const axillaryNode = MEASUREMENT_STRUCTURES.find(item => item.structure === 'linfonodo_axilar');
        return { ...axillaryNode, start: 0, end: finding.end };
      }
      return { ...finding, anatomy, start: 0 };
    }
    return null;
  }
  const side = value.match(lateral);
  if (!previous?.laterality || !side) return null;
  const laterality = side[1].startsWith('direit') ? 'direito' : 'esquerdo';
  const item = MEASUREMENT_STRUCTURES.find(item => item.family === previous.family && item.laterality === laterality);
  return item && { ...item, start: 0, end: side[0].length };
}

function parseDimensions(raw) {
  const trailing = trailingConnector.test(raw);
  const leading = leadingConnector.test(raw);
  const text = raw.replace(trailingConnector, '').replace(leadingConnector, '').trim();
  let tokens, axes;
  if (dimensionList.test(text)) {
    tokens = [...text.matchAll(dimensionValues)].map(([, value, unit]) => ({ value: Number(value), unit }));
  } else if (P.axes.test(text)) {
    const parts = text.split(/,\s+|\s+e\s+/u);
    if (parts.length < 2 || parts.length > 3) return null;
    tokens = parts.map(part => part.match(axisToken));
    if (tokens.some(token => !token || (token[1] && token[4]))) return null;
    tokens = tokens.map(([, prefix, value, unit, suffix]) => ({ value: Number(value), unit, axis: (prefix || suffix) && axisName(prefix || suffix) }));
    const named = tokens.filter(token => token.axis);
    axes = Object.fromEntries(named.map(token => [token.axis, token.value]));
    if (Object.keys(axes).length !== named.length || named.length < 2) return null;
    if (tokens.length === 3 && named.length === 2) {
      const missing = ['longitudinal', 'anteroposterior', 'transverse'].find(key => !(key in axes));
      axes[missing] = tokens.find(token => !token.axis).value;
    }
  }
  if (!tokens) return null;
  return { values: tokens.map(token => token.value), units: new Set(tokens.filter(token => token.unit).map(token => normalizeUnit(token.unit))),
    leading, trailing, axes };
}

const emit = (events, code, structure, segmentIndex) => events.push({ code, structure, segmentIndex });
const trimSeparator = text => text.replace(/^[\s,:]+|(?:[,;]|\be)\s*$/gu, '').trim();
const reviewUnitless = (values, units, anatomy) => anatomy === 'tireoide' && !units.size
  && values.some(value => value > MEASUREMENT_SIGNALS.unitlessThyroidReviewThreshold);

export function collectStructuredMeasurements(segments, { examContext } = {}, events = []) {
  const entries = [];
  let active;
  const close = () => {
    if (!active) return;
    const { item, values, units, trailing, providedVolume, providedVolumeUnit, segmentIndexes, dimensionSegmentIndexes, axes } = active;
    if (values.length > 1 || (values.length === 1 && (units.size || active.anchoredValue)) || providedVolume !== undefined) {
      const structure = item?.structure;
      const linear = item?.linear || values.length === 1;
      const unit = units.size === 1 ? [...units][0] : !units.size && item && values.length > 1 && !item.linear ? 'cm' : null;
      entries.push({ structure, structureFamily: item?.family, laterality: item?.laterality, measurementAnatomy: item?.anatomy,
        singleton: Boolean(item && !item.finding && item.structure !== 'rim'), volumeApplicable: item?.linear || item?.nonVolumetric ? false : undefined,
        type: !values.length ? 'volume' : linear ? 'linear' : `dimensions${values.length}d`,
        values, ...(linear && values.length ? { value: values[0] } : {}), unit, axes, providedVolume, providedVolumeUnit,
        ambiguous: units.size > 1 || (values.length === 3 && trailing), suspiciousValue: reviewUnitless(values, units, item?.anatomy),
        segmentIndexes, dimensionSegmentIndexes, sourceText: segmentIndexes.map(index => segments[index].text).join(' ') });
      emit(events, 'MEASUREMENT_COMPLETED', structure, segmentIndexes.at(-1));
      emit(events, 'MEASUREMENT_STRUCTURE_COMPLETED', structure, segmentIndexes.at(-1));
    }
    active = undefined;
  };

  for (const [index, segment] of segments.entries()) {
    const hasCommand = detectSystemCommands(segment.text).length > 0;
    const original = hasCommand ? consumeSystemCommands(segment.text) : segment.text;
    const clean = stripTrailingFillers(original);
    let text = normalizeMeasurementNumbers(clean).replace(/[.!?;]+$/u, '').trim();
    const clock = detectBreastClockMeasurement(segment.text, examContext);
    const moving = P.question.test(text) || P.patient.test(text) || P.instruction.test(text) || PATIENT_MOVEMENT.test(text);
    const excluded = excludedIntents.has(segment.intent) && !clock;
    if (moving || excluded || NEXT_EXAM.test(text) || limit.test(text) || clock?.possibleMeasurementRepair || !text) {
      if (/\d/u.test(text)) emit(events, 'VOLUME_SKIPPED_NON_DIMENSIONAL_VALUES', active?.item?.structure, index);
      close();
      continue;
    }

    const acoustic = text.match(doppler);
    const classificationMatch = text.match(classification);
    if (acoustic || classificationMatch) {
      const first = Math.min(acoustic?.index ?? Infinity, classificationMatch?.index ?? Infinity);
      if (acoustic) emit(events, 'MEASUREMENT_DOPPLER_EXCLUDED', active?.item?.structure, index);
      emit(events, 'VOLUME_SKIPPED_NON_DIMENSIONAL_VALUES', active?.item?.structure, index);
      text = trimSeparator(text.slice(0, first));
      close();
    }

    const matches = findMeasurementStructures(text);
    if (active && !active.values.length && matches.length > 1 && !/\d/u.test(text) && !competing.test(text)
      && matches.some(item => item.structure === active.item?.structure)) {
      active.segmentIndexes.push(index);
      emit(events, 'MEASUREMENT_CONTINUATION', active.item.structure, index);
      continue;
    }
    const item = resolveMeasurementStructure(text, active?.item, matches);
    if (item || matches.length) close();
    if ((!item && matches.length) || competing.test(text)) {
      if (/\d/u.test(text)) emit(events, 'VOLUME_SKIPPED_NON_DIMENSIONAL_VALUES', item?.structure, index);
      close();
      continue;
    }
    if (P.conversation.test(text) && !/\bonde eu estou de\s+\d/u.test(text)) { close(); continue; }
    if (item && !item.anatomy && /\b(?:mama|mamari[oa]|mamilo|retroareolar)\b/u.test(text)) item.anatomy = 'mama';

    const dictated = text.match(volume);
    if (dictated) text = trimSeparator(text.slice(0, dictated.index));
    let input = text;
    if (item) {
      const prefix = trimSeparator(text.slice(0, item.start).replace(/\s*,?\s+normal o volume do\s*$/u, ''));
      const suffix = trimSeparator(text.slice(item.end));
      if (!anatomyLead.test(prefix) && !suffix && parseDimensions(prefix)) input = prefix;
      else if (!anatomyLead.test(prefix)) continue;
      else input = suffix;
    }

    const cue = input.match(dimensionsCue);
    const hasLocation = location.test(input);
    if (hasLocation) {
      emit(events, 'VOLUME_SKIPPED_NON_DIMENSIONAL_VALUES', item?.structure, index);
      if (!cue && !clock && !dictated) { close(); continue; }
    }
    if (cue && (!/\d/u.test(input.slice(0, cue.index)) || hasLocation)) input = input.slice(cue.index + cue[0].length);
    input = trimSeparator(input.replace(/^onde eu estou de\s+/u, '')
      .replace(/(?:[,\s]+(?:normal o volume do|com fluxo normal|sem alteracoes))$/u, ''));
    if (item) input = input.replace(/^(?:de|cerca de|aproximadamente)\s+/u, '');
    if (item?.finding) input = input.replace(/^(?:(?:simples|complex[oa]|solid[oa]|cistic[oa]|hipoecoic[oa]|hiperecoic[oa])\s+)+/u, '');
    // Known location clauses may follow an explicitly introduced dimensional expression.
    if (hasLocation && cue) input = trimSeparator(input.split(locationSuffix)[0]);
    if (clock) input = clock.dimensions;
    let parsed = hasLocation && !cue && !clock ? null : parseDimensions(input);
    if (hasLocation && parsed?.trailing) parsed = null;
    if (item?.linear && parsed?.values.length !== 1) parsed = null;
    if (!parsed && /\d/u.test(input)) emit(events, 'VOLUME_SKIPPED_NON_DIMENSIONAL_VALUES', item?.structure, index);

    if (item && (parsed || dictated || (normalOnly.test(input) && !item.linear && !acoustic && !classificationMatch && !hasCommand))) {
      active = { item, values: [], units: new Set(), segmentIndexes: [], dimensionSegmentIndexes: [] };
      emit(events, 'MEASUREMENT_STRUCTURE_RESOLVED', item.structure, index);
      emit(events, 'MEASUREMENT_STRUCTURE_STARTED', item.structure, index);
    }
    if (!item && active) {
      const canContinue = !active.item?.linear && active.providedVolume === undefined && (!input && dictated || parsed &&
        active.values.length + parsed.values.length <= 3 &&
        (parsed.leading || parsed.units.size > 0 || active.trailing || parsed.trailing || !active.values.length || active.bareSequence) &&
        new Set([...active.units, ...parsed.units]).size <= 1);
      if (!canContinue) {
        if (active.trailing && active.values.length === 3) parsed = null;
        close();
      }
    }
    if (!active && !item && (dictated && !input || parsed && !parsed.leading && !parsed.trailing
      && (parsed.values.length > 1 || cue && parsed.units.size) && segment.includeInReport !== false)) {
      active = { values: [], units: new Set(), segmentIndexes: [], dimensionSegmentIndexes: [] };
    }
    if (!active || (!item && !parsed && !dictated)) { close(); continue; }

    if (!item && active.segmentIndexes.length) emit(events, 'MEASUREMENT_CONTINUATION', active.item?.structure, index);
    active.segmentIndexes.push(index);
    if (parsed) {
      active.anchoredValue ||= Boolean(item);
      if (active.item && !active.values.length && parsed.values.length === 1 && !parsed.axes) active.bareSequence = true;
      active.values.push(...parsed.values);
      active.dimensionSegmentIndexes.push(index);
      for (const unit of parsed.units) active.units.add(unit);
      active.trailing = parsed.trailing;
      active.axes = parsed.axes ?? active.axes;
    }
    if (dictated && (item || !input || parsed) && active.providedVolume === undefined) {
      active.providedVolume = Number(dictated[1]);
      active.providedVolumeUnit = dictated[2] === 'ml' ? 'mL' : 'cm³';
      emit(events, 'VOLUME_PROVIDED', active.item?.structure, index);
    }
    if (!active.item || active.item.linear || acoustic || classificationMatch || hasCommand) close();
  }
  close();
  return entries;
}

export function parseMeasurements(text, context = {}, details = {}) {
  const segments = splitDictation(text).map(text => ({ text, includeInReport: true }));
  details.measurements = collectStructuredMeasurements(segments, { examContext: context.examContext ?? context.examContextId }, details.events);
  return details.measurements;
}

export const formatMeasurementNumber = n => n.toLocaleString('pt-BR', { useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 3 });
const rawNumber = `(?:\\d+(?:[.,]\\d+)?|${Object.keys(words).join('|').replace('tres', 'tr[eê]s')})`;
const spoken = `${rawNumber}(?:\\s+(?:v[íi]rgula|ponto)\\s+${rawNumber})?`;
const rawToken = `${spoken}(?:\\s*(?:mm|cm|mil[íi]metros?|cent[íi]metros?))?`;
const trailingDimensions = new RegExp(`(?<![\\p{L}\\d.,-])${rawToken}(?:\\s*(?:${connector}\\s*|,\\s+)${rawToken}){0,2}(?:\\s*${connector})?[.!]?$`, 'iu');
const chain = new RegExp(`(?<![\\p{L}\\d.,-])${spoken}(?:\\s*${connector}\\s*${spoken}){1,2}`, 'giu');

export function renderMeasurements(parts, measurements) {
  for (const item of measurements) {
    if (item.ambiguous || item.volumeSource === 'physician_dictated') continue;
    const indexes = item.dimensionSegmentIndexes;
    const first = indexes[0];
    if (first === undefined) continue;
    const last = indexes.at(-1);
    const calculated = item.volumeSource === 'calculated';
    const firstPart = parts[first];
    const suffix = firstPart.match(trailingDimensions);
    const firstDimensions = suffix && parseDimensions(normalizeMeasurementNumbers(suffix[0]).replace(/[.!]+$/u, ''));
    const replaceable = calculated && !item.axes && firstDimensions
      && firstDimensions.values.every((value, index) => value === item.values[index])
      && (indexes.length > 1 || firstDimensions.values.length === 3)
      && indexes.slice(1).every(i => parseDimensions(normalizeMeasurementNumbers(parts[i]).replace(/[.!]+$/u, '')));
    if (replaceable) {
      parts[first] = firstPart.replace(trailingDimensions, `${item.values.map(formatMeasurementNumber).join(' x ')} ${item.unit}.`);
      for (const index of indexes.slice(1)) parts[index] = '';
    } else {
      for (const index of indexes) {
        parts[index] = parts[index].replace(chain, match => normalizeMeasurementNumbers(match)
          .replace(/\s*(?:por|vezes|x|×)\s*/gu, ' x ').replace(/(\d)\.(\d)/g, '$1,$2'));
      }
    }
    if (calculated) {
      const destination = replaceable ? first : last;
      parts[destination] = `${parts[destination].replace(/[.!?,;]+$/u, '')}. Volume: ${formatMeasurementNumber(item.volume)} cm³.`;
    }
  }
  return parts.filter(Boolean).join(' ');
}
