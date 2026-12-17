const structure = (id, pattern, family, anatomy, options = {}) => ({ structure: id, pattern, family, anatomy, ...options });
const paired = (family, anatomy, right, left, rightPattern, leftPattern) => [
  structure(right, rightPattern, family, anatomy, { laterality: 'direito' }),
  structure(left, leftPattern, family, anatomy, { laterality: 'esquerdo' }),
];

const thyroid = paired('lobo_tireoide', 'tireoide', 'lobo_direito_tireoide', 'lobo_esquerdo_tireoide',
  /\blobo direito(?: da tireoide)?\b/u, /\blobo esquerdo(?: da tireoide)?\b/u);
const kidney = paired('rim', 'abdome', 'rim_direito', 'rim_esquerdo', /\brim direito\b/u, /\brim esquerdo\b/u);
const ovary = paired('ovario', 'transvaginal', 'ovario_direito', 'ovario_esquerdo',
  /\bovar(?:io)? direito\b/u, /\bovar(?:io)? esquerdo\b/u);
const liverLobes = paired('lobo_figado', 'abdome', 'lobo_direito_figado', 'lobo_esquerdo_figado',
  /\blobo direito (?:hepatico|do figado)\b/u, /\blobo esquerdo (?:hepatico|do figado)\b/u);

export const MEASUREMENT_STRUCTURES = [
  ...thyroid, ...kidney, ...ovary, ...liverLobes,
  structure('axila_direita', /\baxila direita\b/u, 'axila', 'axilas', { laterality: 'direito', nonVolumetric: true }),
  structure('axila_esquerda', /\baxila esquerda\b/u, 'axila', 'axilas', { laterality: 'esquerdo', nonVolumetric: true }),
  structure('tecido_mamario_ectopico_axilar',
    /\btecido mamario ectopico (?:em|na) (?:regiao axilar|axila)(?: direita| esquerda)?\b/u,
    'tecido_mamario_ectopico', 'axilas', { finding: true, nonVolumetric: true }),
  structure('linfonodo_axilar', /\blinfonodos? (?:axilar(?:es)?|da axila(?: direita| esquerda)?)\b/u,
    'linfonodo', 'axilas', { finding: true, nonVolumetric: true }),
  structure('rim', /\brim\b/u, 'rim', 'abdome'),
  structure('istmo_tireoide', /\bistmo(?: da tireoide)?\b/u, 'istmo', 'tireoide'),
  structure('istmo_uterino', /\bistmo (?:uterino|do utero)\b/u, 'istmo_uterino', 'transvaginal'),
  structure('utero', /\butero\b/u, 'utero', 'transvaginal'),
  structure('endometrio', /\bendometrio\b/u, 'endometrio', 'transvaginal', { linear: true }),
  structure('coledoco', /\bcoledoco\b/u, 'coledoco', 'abdome', { linear: true }),
  ...['figado', 'vesicula(?: biliar)?', 'pancreas', 'baco', 'bexiga', 'prostata', 'aorta'].map(name => {
    const id = name.split('(')[0];
    return structure(id, new RegExp(`\\b${name}\\b`, 'u'), id, 'abdome');
  }),
  ...Object.entries({ lesao: 'lesao(?: nodular)?', nodulo: 'nodulo', cisto: 'cisto', colecao: 'colecao',
    massa: 'massa', mioma: 'mioma', foliculo: 'foliculo', linfonodo: 'linfonodo', hematoma: 'hematoma',
    hemangioma: 'hemangioma', calculo: 'calculo' }).map(([id, alias]) =>
    structure(id, new RegExp(`\\b${alias}\\b`, 'u'), id, undefined, { finding: true })),
];
export const getMeasurementStructure = id => MEASUREMENT_STRUCTURES.find(item => item.structure === id);

export function findMeasurementStructures(text) {
  const matches = MEASUREMENT_STRUCTURES.flatMap(item => [...text.matchAll(new RegExp(item.pattern, 'gu'))]
    .map(match => ({ ...item, start: match.index, end: match.index + match[0].length })))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  return matches.filter((match, index) => !index || match.start >= matches[index - 1].end);
}

export const MEASUREMENT_SIGNALS = {
  clinical: /\b(dimensao|dimensoes|longitudinal|antero[ -]?posterior|transversal|transverso|mede|medindo)\b/u,
  axes: /\b(longitudinal|antero[ -]?posterior|ap|transversal|transverso)\b/gu,
  weights: { anatomy: 3, clinical: 2, numericPattern: 3 },
  reportThreshold: 5,
  unitlessThyroidReviewThreshold: 50,
};
