import test from 'node:test';
import assert from 'node:assert/strict';
import { EXAM_CATALOG, resolveExamContext, resolveExamMetadata } from '../src/config/examCatalog.js';
import { prepareClinicalDictation } from '../src/services/clinicalPipeline.js';
import { detectMeasurements } from '../src/services/measurementDetector.js';
import { MEDICAL_COMMANDS, processMedicalCommands, createMedicalCommandProcessor } from '../src/services/commandProcessor.js';
const silent = { info() {}, warn() {} };
for (const [examName, text, expected] of [
  ['Ultrassonografia das Mamas', 'Cisto simples', ['mama-cisto-simples']],
  ['Mamaria', 'Cisto simples', ['mama-cisto-simples']],
  ['  MAMÁRIA  ', 'Cisto simples', ['mama-cisto-simples']],
  ['Mamaria', 'Hemangioma. Chammas 3.', []],
  ['Ultrassonografia Transvaginal', 'Cisto simples', []],
  ['Abdome Total', 'Hemangioma', ['abdome-hemangioma']],
  ['Ultrassonografia das Mamas', 'Hemangioma', []],
  ['Ultrassonografia da Tireoide com Doppler', 'Chammas 3', ['chammas-3']],
  ['US XYZ 123', 'Cisto simples', []],
  [undefined, 'Cisto simples', []],
  ['Mama e Tireoide', 'Cisto simples', []],
  ['Mama', 'Nódulo irregular. Siliconoma.', ['mama-nodulo-irregular', 'mama-siliconoma']],
  // Frase retirada do catálogo de Mama: falada sozinha, não expande mais.
  ['Mama', 'Nódulo sólido. Siliconoma.', ['mama-siliconoma']],
]) test(`isolamento: ${examName} / ${text}`, () => {
  const details = {};
  const result = processMedicalCommands(text, details, silent, { examName });
  assert.deepEqual(details.commands.map(({ id }) => id), expected);
  assert.equal(details.count, expected.length);
  assert.equal(details.examResolution.source, 'automatic');
  if (!expected.length) assert.equal(result, text);
  else for (const id of expected) assert.ok(result.includes(MEDICAL_COMMANDS.find((c) => c.id === id).replacement));
});

test('resolução normaliza acentos, caixa e espaços, mas exige limites de palavras', () => {
  for (const exam of EXAM_CATALOG) for (const alias of exam.aliases) assert.equal(resolveExamContext(alias).id, exam.id);
  assert.equal(resolveExamContext('Mamaria').id, 'mama');
  assert.equal(resolveExamContext('Mamária').id, 'mama');
  assert.equal(resolveExamContext('  ULTRASSONOGRAFIA  da\nTireóide ').id, 'tireoide');
  for (const name of ['paratireoide', 'mamadeira', 'US ABD SUP X', '', null, {}, 123]) assert.equal(resolveExamContext(name).id, null);
  assert.deepEqual(resolveExamContext('Ultrassonografia de Abdome Total'), {
    id: 'abdome', label: 'Abdome', matchedAlias: 'ultrassonografia de abdome total', originalName: 'Ultrassonografia de Abdome Total',
  });
});

test('catálogo inteiro tem exams explícitos válidos', () => {
  const ids = new Set(EXAM_CATALOG.map(({ id }) => id).concat('global'));
  assert.equal(new Set(MEDICAL_COMMANDS.map(({ id }) => id)).size, MEDICAL_COMMANDS.length);
  for (const command of MEDICAL_COMMANDS) assert.ok(command.exams.length && command.exams.every((id) => ids.has(id)));
});

test('Second Look é mamário pelo catálogo, independentemente do ditado', () => {
  for (const name of ['Second Look', 'second look', ' SECOND LOOK ', ' SECOND   LOOK ', 'Second-Look',
    'Second Look Mamario', 'Second Look Mamário', 'Mamaria', 'Mamária', 'Mamas', 'Ultrassonografia Mamária']) {
    assert.equal(resolveExamContext(name, {}, 'Istmo. Chammas 2. TI-RADS 3.').id, 'mama', name);
  }
  assert.equal(resolveExamContext('Second Looking').id, null);
  assert.equal(resolveExamContext('Second Look ou Tireoide').id, null);
  assert.deepEqual(resolveExamMetadata(' SECOND  LOOK '), {
    name: ' SECOND  LOOK ', normalizedName: 'second look', contextId: 'mama', contextLabel: 'Mama',
    matchedAlias: 'second look', source: 'exam_alias', resolution: 'automatic',
  });
  assert.equal(resolveExamContext('US XYZ', { studyDescription: 'Second Look' }).id, 'mama');
  assert.equal(resolveExamContext('Second Look', { bodyPart: 'THYROID' }).source, 'structured');
  assert.equal(resolveExamContext('Second Look', { bodyPart: 'THYROID' }).id, 'tireoide');
  assert.equal(resolveExamContext('Second Look', { examCode: '999999' }).id, 'mama');
});

test('Second Look mantém horário e distância e reconhece três dimensões sem calcular volume', () => {
  const context = { examName: 'Second Look' };
  const dimensions = [2.3, 0.6, 2];
  const fragments = 'Lesão nodular, junção dos quadrantes laterais, 9 horas. Um centímetro do mamilo. 2,3 por 0,6 por 2,0.';
  assert.deepEqual(detectMeasurements(fragments, context).map(hint => hint.values), [dimensions]);
  const text = 'Lesão nodular na junção dos quadrantes laterais, às 9 horas, a 1 centímetro do mamilo, medindo 2,3 por 0,6 por 2,0.';
  const result = prepareClinicalDictation(text, context, silent);
  assert.match(result.text, /9 horas, a 1 centímetro do mamilo/);
  assert.deepEqual(result.measurements.map(m => m.values), [dimensions]);
  assert.equal(result.measurements[0].volume, undefined);
  assert.deepEqual(result.systemCommands, []);
});

const rule = (id, exams, aliases = ['cisto simples']) => ({ id, label: id, exams, aliases, replacement: `${id}.` });
for (const [exams, conflict] of [[['transvaginal'], false], [['mama'], true], [['global'], true], [['tireoide', 'mama'], true]]) {
  test(`colisão contextual: mama / ${exams}`, () => {
    const warnings = [];
    const process = createMedicalCommandProcessor([rule('primeiro', ['mama']), rule('segundo', exams)]);
    const details = {};
    assert.equal(process('Cisto simples', details, { info() {}, warn: (m) => warnings.push(m) }, { examName: 'Mama' }), 'primeiro.');
    assert.equal(warnings.some((m) => m.includes('Alias duplicado')), conflict);
  });
}

test('exame desconhecido libera apenas global, sem escopo implícito para regras antigas', () => {
  const process = createMedicalCommandProcessor([rule('local', ['mama']), rule('global', ['global'], ['comando geral']), rule('sem-escopo', undefined, ['legado'])]);
  const warnings = [];
  assert.equal(process('Cisto simples. Comando geral. Legado.', {}, { info() {}, warn: (m) => warnings.push(m) }), 'Cisto simples. global. Legado.');
  assert.ok(warnings.some((m) => m.includes('Exame não reconhecido')));
  assert.ok(warnings.some((m) => m.includes('desabilitados por segurança')));
});

test('comando com vários exams só participa dos contextos declarados', () => {
  const process = createMedicalCommandProcessor([rule('compartilhado', ['mama', 'tireoide'])]);
  for (const examName of ['Mama', 'Tireoide']) assert.equal(process('Cisto simples', {}, silent, { examName }), 'compartilhado.');
  assert.equal(process('Cisto simples', {}, silent, { examName: 'Abdome' }), 'Cisto simples');
});

test('múltiplos comandos incluindo BI-RADS em catálogo de teste, sem cascata', () => {
  // Fixture do motor: texto BI-RADS de produção aguarda material original.
  const process = createMedicalCommandProcessor([rule('nodulo', ['mama'], ['nódulo sólido']), rule('birads', ['mama'], ['BI-RADS 2'])]);
  const details = {};
  assert.equal(process('Nódulo sólido. BI-RADS 2.', details, silent, { examName: 'Mama' }), 'nodulo. birads.');
  assert.equal(details.count, 2);
});

test('procedimento tireoide ou escroto permanece ambíguo sem evidência específica', () => {
  const name = 'Tireoide ou escroto com Doppler';
  assert.ok(resolveExamContext(name).ambiguous);
  assert.equal(resolveExamContext(name, {}, 'Lobo direito.').id, null);
  assert.equal(resolveExamContext(name, {}, 'Lobo direito. Istmo. Chammas 2. TI-RADS 3.').id, 'tireoide');
  assert.equal(resolveExamContext(name, { bodyPart: 'BREAST' }, 'Istmo. Chammas 2.').id, 'mama');
  assert.equal(resolveExamContext(name, { bodyPart: 'SCROTUM' }, 'Istmo. Chammas 2.').id, 'escroto');
});

test('um novo alias de catálogo é resolvido pelo fluxo normal', (t) => {
  const { aliases } = EXAM_CATALOG.find(exam => exam.id === 'mama');
  const alias = 'revisão focal eva';
  const examName = '  REVISÃO-FOCAL   EVA  ';
  assert.equal(resolveExamContext(examName).id, null);

  aliases.push(alias);
  t.after(() => aliases.pop());

  const result = resolveExamContext(examName);
  assert.equal(result.id, 'mama');
  assert.equal(result.matchedAlias, alias);
});
