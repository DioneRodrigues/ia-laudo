import { getMeasurementStructure } from '../config/measurementDetection.js';

export const VOLUME_FORMULA = { formula: 'ellipsoid', factor: 0.523 };

function calculateMissingVolume(values, unit, decimals) {
  const volume = values.reduce((product, value) => product * (unit === 'mm' ? value / 10 : value), VOLUME_FORMULA.factor);
  return Number.isFinite(volume) ? Number(volume.toFixed(decimals)) : undefined;
}

export function calculateMeasurements(measurements, { events = [] } = {}) {
  const groups = new Map();
  for (const measurement of measurements) {
    const key = measurement.singleton ? measurement.structure : measurement;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(measurement);
  }
  return [...groups.values()].map(group => {
    const complete = group.filter(item => item.values?.length === 3);
    const provided = group.find(item => Number.isFinite(item.providedVolume));
    const measurement = provided?.values?.length === 3 ? provided : complete[0] || provided || group[0];
    const { values = [], structure, unit } = measurement;
    const anatomy = getMeasurementStructure(structure);
    const event = code => events.push({ code, structure });
    const conflicting = complete.some(item => item.unit !== unit || item.values.some((value, index) => value !== values[index]));
    const valid = anatomy && !anatomy.linear && measurement.volumeApplicable !== false && !conflicting && !measurement.ambiguous && !measurement.suspiciousValue
      && measurement.type === 'dimensions3d' && values.length === 3
      && values.every(value => Number.isFinite(value) && value > 0) && ['cm', 'mm'].includes(unit);
    const reference = valid ? calculateMissingVolume(values, unit, anatomy.family === 'rim' ? 1 : 2) : undefined;

    if (provided) {
      event('VOLUME_CALCULATION_SKIPPED_ALREADY_PROVIDED');
      const { providedVolume, providedVolumeUnit } = provided;
      return { ...measurement, providedVolume, providedVolumeUnit, volume: providedVolume, volumeUnit: providedVolumeUnit,
        volumeSource: 'physician_dictated', volumeDetails: { value: providedVolume, unit: providedVolumeUnit, source: 'physician_dictated' },
        ...(reference !== undefined ? { calculatedReferenceVolume: reference, difference: Number((providedVolume - reference).toFixed(6)) } : {}) };
    }
    if (reference === undefined) {
      if (measurement.volumeApplicable === false) event('VOLUME_NOT_APPLICABLE');
      else if (structure && values.length < 3) event('VOLUME_SKIPPED_INSUFFICIENT_DIMENSIONS');
      else event('VOLUME_SKIPPED_NON_DIMENSIONAL_VALUES');
      return conflicting ? { ...measurement, ambiguous: true } : measurement;
    }
    event('VOLUME_CALCULATED');
    return { ...measurement, volume: reference, volumeUnit: 'cm³', volumeSource: 'calculated',
      volumeDetails: { value: reference, unit: 'cm³', source: 'calculated' } };
  });
}
