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
  const { trace, ambiguous, structuredConflict, source, ...context } = resolveExamContext('Ultrassonografia de Abdome Total');
  assert.equal(trace.status, 'RESOLVED');
  assert.deepEqual(context, {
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
  const { contextTrace, ...metadata } = resolveExamMetadata(' SECOND  LOOK ');
  assert.equal(contextTrace.mainSource, 'examName');
  assert.deepEqual(metadata, {
    name: ' SECOND  LOOK ', normalizedName: 'second look', contextId: 'mama', contextLabel: 'Mama',
    matchedAlias: 'second look', source: 'exam_alias', resolution: 'automatic',
  });
  assert.equal(resolveExamContext('US XYZ', { studyDescription: 'Second Look' }).id, 'mama');
  assert.equal(resolveExamContext('Second Look', { bodyPart: 'THYROID' }).source, 'structured');
  assert.equal(resolveExamContext('Second Look', { bodyPart: 'THYROID' }).id, 'tireoide');
  assert.equal(resolveExamContext('Second Look', { examCode: '999999' }).id, 'mama');
});

test('Second Look mantém horário e distância e calcula volume das três dimensões da lesão', () => {
  const context = { examName: 'Second Look' };
  const dimensions = [2.3, 0.6, 2];
  const fragments = 'Lesão nodular, junção dos quadrantes laterais, 9 horas. Um centímetro do mamilo. 2,3 por 0,6 por 2,0.';
  assert.deepEqual(detectMeasurements(fragments, context).map(hint => hint.values), [dimensions]);
  const text = 'Lesão nodular na junção dos quadrantes laterais, às 9 horas, a 1 centímetro do mamilo, medindo 2,3 por 0,6 por 2,0.';
  const result = prepareClinicalDictation(text, context, silent);
  assert.match(result.text, /9 horas, a 1 centímetro do mamilo/);
  assert.deepEqual(result.measurements.map(m => m.values), [dimensions]);
  assert.equal(result.measurements[0].volume, 1.44);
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

test('procedimento tireoide ou escroto fica indisponível sem evidência específica', () => {
  const name = 'Tireoide ou escroto com Doppler';
  assert.equal(resolveExamContext(name).trace.status, 'UNAVAILABLE');
  assert.equal(resolveExamContext(name, {}, 'Lobo direito.').id, null);
  assert.equal(resolveExamContext(name, {}, 'Lobo direito. Istmo. Chammas 2. TI-RADS 3.').id, 'tireoide');
  assert.equal(resolveExamContext(name, { bodyPart: 'BREAST' }, 'Istmo. Chammas 2.').id, 'mama');
  assert.equal(resolveExamContext(name, { bodyPart: 'SCROTUM' }, 'Istmo. Chammas 2.').trace.status, 'UNSUPPORTED');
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

test('trace diferencia rótulo genérico, evidência específica e fontes conflitantes', () => {
  const name = 'Tireoide ou escroto com Doppler';
  const clinical = 'Lobo direito. Lobo esquerdo. Istmo. Ecotextura do tireoide. Tireoide volume normal. Tireoidite crônica. Doppler.';
  const fallback = resolveExamContext(name, {}, clinical);
  assert.equal(fallback.id, 'tireoide');
  assert.equal(fallback.trace.mainSource, 'clinicalEvidence');
  assert.deepEqual(fallback.trace.sources.at(-1).candidates, ['tireoide', 'escroto']);
  assert.deepEqual(fallback.trace.sources.at(-1).matchedAliases, ['tireoide', 'escroto']);
  assert.equal(resolveExamContext(name, { studyDescription: 'Tireoide com Doppler' }).trace.mainSource, 'studyDescription');
  assert.equal(resolveExamContext(name, { studyDescription: 'Ultrassonografia escrotal com Doppler' }, clinical).trace.status, 'UNSUPPORTED');
  assert.equal(resolveExamContext(name, {}, 'Testículo direito. Testículo esquerdo. Epidídimo. Hidrocele.').trace.status, 'UNSUPPORTED');
  assert.equal(resolveExamContext(name, { examCode: 'Tireoide', studyDescription: name }).id, 'tireoide');
  const conflict = resolveExamContext(name, { examCode: 'Tireoide', studyDescription: 'Escrotal' }, clinical);
  assert.equal(conflict.trace.status, 'AMBIGUOUS');
  assert.deepEqual(conflict.trace.conflictingSources, ['examCode', 'studyDescription']);
});

const superficial = 'Estruturas superficiais (axilas musculo ou tendao)';
const axillaryDictation = 'Axila direita, medindo 1,7 por 0,7. Todos os linfonodos da direita estão com aspecto normal. A axila esquerda, 1,7 por 0,7. Exame da axila normal.';

test('PACS genérico exige evidência axilar e respeita fontes específicas', () => {
  const exam = resolveExamContext(superficial, {}, axillaryDictation);
  assert.equal(exam.id, 'axilas');
  assert.equal(exam.source, 'dictation');
  assert.equal(exam.trace.genericExamLabel, true);
  assert.equal(exam.trace.normalizedName, 'estruturas superficiais axilas musculo ou tendao');
  assert.deepEqual(exam.trace.candidateContexts, ['axilas']);
  assert.ok(exam.trace.clinicalEvidence.signals.axilas.includes('axila direita'));
  assert.ok(exam.trace.clinicalEvidence.signals.axilas.includes('axila esquerda'));
  assert.equal(resolveExamContext(superficial).id, null);
  assert.equal(resolveExamContext(superficial, {}, 'Tendão supraespinal com espessura aumentada.').id, null);
  assert.equal(resolveExamContext('Mamaria', {}, 'Mamas normais, axilas sem linfonodomegalias.').id, 'mama');
  assert.equal(resolveExamContext(superficial, { studyDescription: 'Ultrassonografia de axilas' }).trace.mainSource, 'studyDescription');
  assert.equal(resolveExamContext(superficial, { studyDescription: 'Ultrassonografia de tendão' }, 'Axila direita.').trace.status, 'UNSUPPORTED');
});

test('medidas de axila e linfonodo axilar preservam dimensões sem volume', () => {
  const resolvedExam = resolveExamContext(superficial, {}, axillaryDictation);
  const result = prepareClinicalDictation(axillaryDictation, { resolvedExam }, silent);
  assert.deepEqual(result.measurements.map(m => [m.structure, m.values, m.volumeApplicable, m.volume]), [
    ['axila_direita', [1.7, 0.7], false, undefined], ['axila_esquerda', [1.7, 0.7], false, undefined],
  ]);
  const node = prepareClinicalDictation('Linfonodo axilar medindo 1,7 por 0,7 por 0,5.', { resolvedExam }, silent).measurements[0];
  assert.equal(node.structure, 'linfonodo_axilar');
  assert.equal(node.volume, undefined);
  assert.equal(node.volumeApplicable, false);
});

test('catálogo axilar usa somente comandos ativos do proprietário e do contexto', async () => {
  const { createMedicalCommandService } = await import('../src/services/medicalCommandService.js');
  const mauro = 'c26b6144-3289-40af-b112-7f54ab48e4ab', outro = 'c26b6144-3289-40af-b112-7f54ab48e4ac';
  const make = (id, doctorUserId, examContextId, active = true) => ({
    id, doctorUserId, examContextId, active, aliases: [{ alias: 'linfonodos normais' }], replacement: id,
  });
  const rows = [make('Frase de axilas', mauro, 'axilas'), make('Frase de mama', mauro, 'mama'),
    make('Frase inativa', mauro, 'axilas', false)];
  const service = createMedicalCommandService({
    user: { findUnique: async () => ({ role: 'DOCTOR', active: true }) },
    medicalCommand: { findMany: async ({ where }) => rows.filter(row => row.doctorUserId === where.doctorUserId && row.active === where.active) },
  });
  const resolvedExam = resolveExamContext(superficial, {}, axillaryDictation);
  const run = async id => {
    const commands = await service.list(id);
    return createMedicalCommandProcessor(commands)('Linfonodos normais', {}, silent, { resolvedExam });
  };
  assert.equal(await run(mauro), 'Frase de axilas');
  assert.equal(await run(outro), 'Linfonodos normais');
});

test('exame combinado mantém mama como primário e resolve os dois catálogos sem depender do ditado', () => {
  for (const title of ['Mamaria com axilas', 'Mamária com axilas', 'Mamas com axilas', 'Ultrassonografia mamária com axilas']) {
    const exam = resolveExamContext(title, { bodyPart: 'BREAST' }, 'A axila esquerda está normal.');
    assert.equal(exam.id, 'mama');
    assert.deepEqual(exam.contexts, ['mama', 'axilas']);
    assert.equal(exam.trace.decisionReason, 'COMPOSITE_EXAM_CONTEXT');
    assert.equal(resolveExamMetadata(title, exam).contextLabel, 'Mama + Axilas');
  }
  for (const [label, expected] of [['Mamaria', 'mama'], ['Second Look', 'mama'], ['Axilas', 'axilas'],
    ['Tireoide', 'tireoide'], ['Transvaginal', 'transvaginal'], ['Abdome', 'abdome']]) {
    const exam = resolveExamContext(label);
    assert.deepEqual(exam.contexts ?? [exam.id], [expected]);
  }
  assert.equal(resolveExamContext(superficial, {}, axillaryDictation).id, 'axilas');
  const prepared = prepareClinicalDictation('Axila direita normal. Axila esquerda, 1,7 por 0,7.', { examName: 'Mamaria com axilas' }, silent);
  assert.match(prepared.filteredText, /Axila direita normal/);
  assert.equal(prepared.measurements[0].structure, 'axila_esquerda');
  assert.equal(prepared.measurements[0].volumeApplicable, false);
});

test('os dois catálogos ativos são combinados por médico e conflitos preferem o primário', async () => {
  const { createCommandRuntime } = await import('../src/services/medicalCommandService.js');
  const { createProcessingContextService } = await import('../src/services/processingContext.js');
  const fernanda = 'c26b6144-3289-40af-b112-7f54ab48e4ab', sung = 'c26b6144-3289-40af-b112-7f54ab48e4ac';
  const third = 'c26b6144-3289-40af-b112-7f54ab48e4ad';
  const rows = [];
  const add = (doctorUserId, examContextId, count) => {
    for (let i = 0; i < count; i++) rows.push({ doctorUserId, examContextId, active: true,
      id: `${doctorUserId}-${examContextId}-${i}`, aliases: [{ alias: i === 0 ? 'achado teste' : `frase ${examContextId} ${i}` }],
      replacement: examContextId === 'mama' ? 'Origem mamária' : 'Origem axilar' });
  };
  for (const [doctor, mama, axila] of [[fernanda, 10, 4], [sung, 9, 2], [third, 3, 2]]) { add(doctor, 'axilas', axila); add(doctor, 'mama', mama); }
  const database = { user: { findUnique: async () => ({ role: 'DOCTOR', active: true }) },
    medicalCommand: { findMany: async ({ where }) => rows.filter(row => row.doctorUserId === where.doctorUserId && row.active === where.active) } };
  const service = createProcessingContextService(database, createCommandRuntime(database, 'database'));
  const name = 'Mamaria com axilas';
  const resolvedExam = resolveExamContext(name);
  for (const [id, count] of [[fernanda, 14], [sung, 11], [third, 5]]) {
    const result = await service.load({ user: { id, role: 'DOCTOR' } }, name);
    assert.equal(result.metadata.medicalCommandsAvailable, count);
    assert.ok(result.medicalCommands.every(command => command.doctorUserId === id));
    assert.match(result.transcriptionPrompt.content, /"contexts":\["mama","axilas"\]/);
    const warnings = [], details = {};
    const text = createMedicalCommandProcessor(result.medicalCommands)('Achado teste.', details, { info() {}, warn: message => warnings.push(message) }, { resolvedExam });
    assert.equal(text, 'Origem mamária.');
    assert.equal(details.commands.length, 1);
    assert.equal(details.commands[0].examContextId, 'mama');
    assert.match(warnings.join(' '), /Alias duplicado/);
  }
});

test('timeout real do classificador preserva achados mamários e axilares do caso informado', async () => {
  const { prepareClinicalDictationWithAI } = await import('../src/services/aiClinicalPipeline.js');
  const examName = 'Mamaria com axilas';
  const resolvedExam = resolveExamContext(examName);
  assert.equal(resolvedExam.trace.compositeMatch, true);
  assert.equal(resolvedExam.trace.status, 'RESOLVED');
  assert.deepEqual(resolvedExam.trace.resolvedContexts, ['mama', 'axilas']);
  const clinical = [
    'Tecido mamário ectópico em região axilar de 4,55 por 2,35.',
    'Um pouquinho de tecido mamário ectópico.',
    'Tecido mamário ectópico em região axilar esquerda, medindo 5,71 por 2,5.',
    'Pequeno cisto no QSE da mama esquerda.',
  ];
  const speech = ['Você acha que é maior da direita ou da esquerda?', 'Você sente?', 'Pode subir?', 'Eu acho.', 'Esteticamente.', 'Não faz.'];
  const result = await prepareClinicalDictationWithAI([...clinical, ...speech].join(' '), { examName, resolvedExam, medicalCommands: [] }, silent, {
    classifier: () => new Promise(() => {}),
    config: { ENABLE_AI_FILTER: true, TIMEOUT_MS: 10, USE_DETERMINISTIC_FALLBACK: true },
  });
  assert.equal(result.clinicalFilter.fallbackReason, 'AI_CLASSIFIER_TIMEOUT');
  assert.equal(result.clinicalFilter.mode, 'deterministic_fallback');
  assert.deepEqual(result.filterDetails.segments.filter(s => s.includeInReport).map(s => s.text), clinical);
  assert.ok(result.filterDetails.segments.filter(s => s.includeInReport).every(s => s.intent === 'report'));
  assert.deepEqual(result.measurements.map(m => [m.structure, m.values, m.volumeApplicable, m.volume]), [
    ['tecido_mamario_ectopico_axilar', [4.55, 2.35], false, undefined],
    ['tecido_mamario_ectopico_axilar', [5.71, 2.5], false, undefined],
  ]);
  const conflict = resolveExamContext('', { examCode: 'Tireoide', studyDescription: 'Abdome total' });
  assert.equal(conflict.trace.status, 'AMBIGUOUS');
  assert.deepEqual(conflict.trace.conflictingSources, ['examCode', 'studyDescription']);
});
