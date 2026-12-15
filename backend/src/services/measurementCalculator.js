import { MEASUREMENT_RULES } from '../config/clinicalDictation.js';

export function calculateMeasurements(measurements, examContext, { calculateVolume = false, events = [] } = {}) {
  const groups = new Map();
  for (const measurement of measurements) {
    // Disjoint dictation for renal and other findings retains its existing per-measurement behavior.
    const key = examContext === 'tireoide' && measurement.structure?.endsWith('_tireoide')
      ? measurement.structure : measurement;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(measurement);
  }
  return [...groups.values()].map(group => {
    const complete = group.filter(item => item.values?.length === 3);
    const provided = group.find(item => item.providedVolume !== undefined);
    const measurement = provided?.values?.length === 3 ? provided : complete[0] || provided || group[0];
    const { values, structure, unit } = measurement;
    const rule = MEASUREMENT_RULES[structure?.replace(/_(direito|esquerdo)$/, '')];
    const event = code => events.push({ code, structure });
    const conflicting = complete.some(item => item.unit !== unit || item.values.some((value, index) => value !== values[index]));
    const eligible = rule?.calculateVolume && rule.exams.includes(examContext) && rule.formula === 'ellipsoid'
      && !conflicting && !measurement.suspiciousValue && !measurement.ambiguous
      && measurement.type === 'dimensions3d' && values?.length === 3
      && values.every(n => Number.isFinite(n) && n > 0) && ['cm', 'mm'].includes(unit);
    const reference = eligible && (provided || calculateVolume || !rule.requiresCommand) ? Number(values.reduce((volume, value) => volume * (unit === 'mm' ? value / 10 : value), rule.factor)
      .toFixed(rule.outputDecimals)) : undefined;

    if (provided) {
      if (calculateVolume) event('VOLUME_CALCULATION_SKIPPED_ALREADY_PROVIDED');
      const { providedVolume, providedVolumeUnit } = provided;
      return { ...measurement, providedVolume, providedVolumeUnit, volume: providedVolume, volumeUnit: providedVolumeUnit,
        volumeSource: 'physician_dictated', volumeDetails: { value: providedVolume, unit: providedVolumeUnit, source: 'physician_dictated' },
        ...(reference !== undefined ? { calculatedReferenceVolume: reference, difference: Number((providedVolume - reference).toFixed(6)) } : {}) };
    }
    if (!eligible || (rule.requiresCommand && !calculateVolume)) {
      if (calculateVolume && structure?.endsWith('_tireoide') && values?.length < 3) event('VOLUME_CALCULATION_SKIPPED_INSUFFICIENT_DIMENSIONS');
      return conflicting ? { ...measurement, ambiguous: true } : measurement;
    }
    event('VOLUME_CALCULATED');
    return { ...measurement, volume: reference, volumeUnit: 'cm³', volumeSource: 'calculated',
      volumeDetails: { value: reference, unit: 'cm³', source: 'calculated' } };
  });
}
