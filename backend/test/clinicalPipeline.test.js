import test from 'node:test';
import assert from 'node:assert/strict';
import { filterClinicalDictation } from '../src/services/clinicalDictationFilter.js';
import { parseMeasurements } from '../src/services/measurementParser.js';
import { calculateMeasurements } from '../src/services/measurementCalculator.js';
import { prepareClinicalDictation } from '../src/services/clinicalPipeline.js';
import { createTranscriptionLogStore } from '../src/services/transcriptionLogStore.js';
import { segmentTranscription } from '../src/services/clinicalSegmenter.js';
const context = { examContext: 'abdome' };
const silent = { info() {}, warn() {} };
for (const [text, expected] of [
  ['Você já fez cirurgia?', false], ['Sim, fiz cirurgia ano passado.', false],
  ['Encha bem o peito de ar e prenda a respiração.', false], ['Ausência da vesícula.', true],
  ['Paciente refere colecistectomia prévia.', true], ['Colédoco medindo 3,3 milímetros.', true],
  ['Pode ir ao banheiro e depois voltar.', false], ['Eu tenho um nódulo.', false],
  ['Você tem nódulo', false], ['Tive, mas a biópsia não deu nada.', false],
  ['Rim direito da senhora também tá legal.', false], ['Pode se vestir.', false],
  ['Bom dia.', false], ['BI-RADS 2.', true], ['Sem vascularização ao Doppler.', true],
]) test(`filtro: ${text}`, () => assert.equal(filterClinicalDictation(text, context).segments[0].includeInReport, expected));
test('mistura preserva original e exclui conversas', () => {
  const original = 'Você já fez cirurgia? Sim, fiz ano passado. Ausência da vesícula. Colédoco medindo 3,3 milímetros.';
  const result = prepareClinicalDictation(original, context, silent);
  assert.equal(result.filteredText, 'Ausência da vesícula. Colédoco medindo 3,3 milímetros.');
  assert.equal(result.filterDetails.segments.map(s => s.text).join(' '), original);
  assert.equal(result.filterDetails.ignoredSegments, 2);
});
const measure = (text, examContext = 'abdome') => calculateMeasurements(parseMeasurements(text, { examContext }), examContext);
test('colédoco linear sem volume', () => {
  const [m] = measure('Colédoco mede 3,3 milímetros');
  assert.equal(m.value, 3.3); assert.equal(m.unit, 'mm'); assert.equal(m.volume, undefined);
});
test('rim direito com eixos e unidade padrão explícita', () => {
  const [m] = measure('Rim direito 11 longitudinal, 4,3 AP, 4,8 transversal');
  assert.deepEqual(m.values, [11, 4.3, 4.8]); assert.equal(m.volume, 118.7);
  assert.deepEqual(m.axes, { longitudinal: 11, anteroposterior: 4.3, transverse: 4.8 });
});
test('rim esquerdo depois das medidas', () => {
  const [m] = measure('11,4 longitudinal, 4,7 anteroposterior, 4,9 transversal, rim esquerdo');
  assert.equal(m.structure, 'rim_esquerdo'); assert.equal(m.volume, 137.3);
});
test('números por extenso', () => {
  const [m] = measure('medindo dois vírgula três por um vírgula sete por zero vírgula oito centímetros');
  assert.deepEqual(m.values, [2.3, 1.7, 0.8]); assert.equal(m.volume, undefined);
});
for (const text of ['Rim direito 2 x 3 cm', '2 x 3 x 4 cm', 'distando 3 cm do mamilo', 'Rim direito 2 longitudinal, 3 AP, 4 AP', 'Rim direito 2 x 3 x 4 x 5 cm', 'Rim direito 0 x 3 x 4 cm', 'Rim direito 2 cm longitudinal, 3 mm AP, 4 cm transversal', 'Rim direito e rim esquerdo 2 x 3 x 4 cm']) {
  test(`sem volume inseguro: ${text}`, () => assert.ok(measure(text).every(m => m.volume === undefined)));
}
test('exame incorreto e desconhecido não autorizam volume', () => {
  for (const exam of ['mama', null]) assert.equal(measure('Rim direito 2 x 3 x 4 cm', exam)[0].volume, undefined);
});
test('mm convertido para cm³', () => assert.equal(measure('Rim direito 110 x 43 x 48 mm')[0].volume, 118.7));
test('exemplo real misto: ambos os rins', () => {
  const r = prepareClinicalDictation('Rim direito da senhora também tá legal. 11,0 longitudinal, 4,3 ântero-posterior, 4,8 transversal, normal o volume do rim direito. 11,4 longitudinal, 4,7 anteroposterior, 4,9 transversal, rim esquerdo.', context, silent);
  assert.equal(r.measurements.length, 2); assert.deepEqual(r.measurements.map(m => m.volume), [118.7, 137.3]);
  assert.ok(r.text.includes('118,7 cm³')); assert.ok(!r.text.includes('senhora'));
});
test('normaliza separadores e números por extenso na saída', () => {
  const result = prepareClinicalDictation('Medindo dois vírgula três por um vírgula sete por zero vírgula oito centímetros.', context, silent);
  assert.ok(result.text.includes('2,3 x 1,7 x 0,8'));
});
test('janela anterior de estrutura sem transferir contexto entre órgãos', () => {
  assert.equal(measure('Rim direito. 11 longitudinal, 4,3 AP, 4,8 transversal.')[0].volume, 118.7);
  assert.equal(measure('Rim direito. Cisto. 2 x 3 x 4 cm.')[0].volume, undefined);
});

test('lesão renal e dimensão negativa não geram volume do rim', () => {
  for (const text of ['Rim direito com cisto 2 x 3 x 4 cm', 'Rim direito -2 x 3 x 4 cm']) assert.equal(measure(text)[0].volume, undefined);
});

test('trecho mamário incerto sobrevive à classificação como instruction sem recuperar número ausente', () => {
  const original = 'Quatro, poldões, as duas horas da mama direita.';
  const classification = { segments: [{ id: 0, include: false, reason: 'instruction' }] };
  for (const options of [{}, { classification }]) {
    const result = prepareClinicalDictation(original, { examContext: 'mama' }, silent, options);
    assert.equal(result.filteredText, original);
    assert.equal(result.text, original);
    assert.equal(result.filterDetails.measurementError, 'MEASUREMENT_REVIEW_REQUIRED');
    assert.equal(result.filterDetails.segments[0].possibleMeasurementRepair, true);
    assert.equal(result.filterDetails.segments[0].reason, 'uncertain_clinical');
    assert.deepEqual(result.measurements, []);
    if (options.classification) assert.equal(result.filterDetails.segments[0].classifierReason, 'instruction');
  }
});

test('ditado mamário conserva dimensões, relógio e conclusão e exclui instrução ao paciente', () => {
  const original = [
    'Cistos e imagens anecóicas maiores.',
    'Quatro por dois às duas horas da mama direita.',
    'Abaixa esse braço, levanta a mão.',
    'Cistos, imagens anecóicas maiores.',
    '4,2 às duas horas, mama esquerda.',
    'Conclusão: pequenas imagens císticas nas mamas, bilaterais.',
  ];
  const classification = { segments: original.map((_, id) => ({ id, include: ![1, 4].includes(id), reason: [1, 4].includes(id) ? 'instruction' : 'report' })) };
  for (const options of [{}, { classification }]) {
    const result = prepareClinicalDictation(original.join('\n'), { examContext: 'mama' }, silent, options);
    assert.equal(result.filteredText, original.filter((_, id) => id !== 2).join(' '));
    assert.match(result.text, /4 x 2 às duas horas da mama direita/);
    assert.deepEqual(result.measurements.map(m => m.values), [[4, 2]]);
    assert.equal(result.filterDetails.measurementError, undefined);
  }
});

test('frases de espera e movimento não geram medida clínica', () => {
  const result = prepareClinicalDictation('Quatro pessoas estão esperando. Abaixa esse braço. Dobra o joelho.', { examContext: 'mama' }, silent);
  assert.deepEqual(result.filterDetails.segments.map(s => s.intent), ['unknown', 'instruction', 'instruction']);
  assert.deepEqual(result.measurements, []);
  assert.equal(result.filteredText, '');
});

test('a hora da localização nunca vira a dimensão que falta', () => {
  const result = prepareClinicalDictation('4 por às três horas da mama direita.', { examContext: 'mama' }, silent);
  assert.equal(result.text, '4 por às três horas da mama direita.');
  assert.equal(result.filterDetails.measurementError, 'MEASUREMENT_REVIEW_REQUIRED');
  assert.deepEqual(result.measurements, []);
});

const thyroid = { examContext: 'tireoide' };
const right = 'Lobo direito 4,4 por 1,1 por 1,7';
const left = 'Lobo esquerdo 4,2 por 1,0 por 1,7';
const isthmus = 'Istmo medindo 2,3 cm, 1,6 cm, 0,2 cm';
const command = 'Calcula o volume da tireoide.';
const prepareThyroid = (text, options) => prepareClinicalDictation(text, thyroid, silent, options);
const thyroidVolumes = result => result.measurements.map(m => [m.structure, m.volume, m.volumeSource]);

test('tireoide calcula os três volumes ausentes, inclusive o istmo', () => {
  const result = prepareThyroid(`${right}. ${left}. ${isthmus}. ${command}`);
  assert.deepEqual(thyroidVolumes(result), [
    ['lobo_direito_tireoide', 4.3, 'calculated'],
    ['lobo_esquerdo_tireoide', 3.73, 'calculated'],
    ['istmo_tireoide', 0.38, 'calculated'],
  ]);
  assert.deepEqual(result.measurements[2].values, [2.3, 1.6, 0.2]);
  assert.equal(result.systemCommands[0].executed, true);
  assert.equal(result.systemCommands[0].consumed, true);
  assert.doesNotMatch(result.text, /calcula|da tireoide|volume total/i);
});

test('reproduz a gravação segmentada com comando no fim da frase do istmo', () => {
  const input = ['Lobo direito, medindo 4,4 centímetros.', 'Um ponto um, 1,7 centímetro.',
    'Lobo esquerdo, 4,2 centímetros.', '1,0, 1,7 centímetro.',
    'Istmo medindo 2,3 cm, 1,6 cm, 0,2 cm e calcula o volume do tireoide.'];
  const classification = { segments: input.map((_, id) => ({ id, include: false, reason: 'unknown' })) };
  for (const options of [{}, { classification }]) {
    const result = prepareThyroid(input.join('\n'), options);
    assert.deepEqual(result.measurements.map(m => m.values), [[4.4, 1.1, 1.7], [4.2, 1, 1.7], [2.3, 1.6, 0.2]]);
    assert.deepEqual(result.measurements.map(m => m.volume), [4.3, 3.73, 0.38]);
    assert.match(result.text, /Istmo medindo 2,3 cm, 1,6 cm, 0,2 cm\./);
    assert.doesNotMatch(result.text, / e (?:do|calcula)|do tireoide/i);
    assert.equal(result.filterDetails.measurementEvents.filter(e => e.code === 'MEASUREMENT_CONTINUATION').length, 2);
  }
});

test('última dimensão pode começar com por em segmento adjacente', () => {
  const result = prepareThyroid(`Lobo direito 4,1 por 1,7. Por 1,6. ${command}`);
  assert.deepEqual(result.measurements[0].values, [4.1, 1.7, 1.6]);
  assert.equal(result.measurements[0].volume, 5.83);
});

test('volume ditado tem prioridade com discrepância e os demais são calculados', () => {
  const result = prepareThyroid(`${right}, volume 3,8 centímetros cúbicos. ${left}. ${isthmus}. ${command}`);
  const [provided, ...computed] = result.measurements;
  assert.deepEqual(provided.volumeDetails, { value: 3.8, unit: 'cm³', source: 'physician_dictated' });
  assert.equal(provided.providedVolume, 3.8);
  assert.equal(provided.calculatedReferenceVolume, 4.3);
  assert.equal(provided.difference, -0.5);
  assert.deepEqual(provided.values, [4.4, 1.1, 1.7]);
  assert.deepEqual(computed.map(m => m.volumeSource), ['calculated', 'calculated']);
  assert.match(result.text, /volume 3,8 centímetros cúbicos/);
  assert.equal([...result.text.matchAll(/\bvolume\b/gi)].length, 3);
});

test('volume no segmento seguinte e unidades cúbicas ficam vinculados ao lobo ativo', () => {
  for (const unit of ['cm³', 'cm3', 'centímetros cúbicos', 'ml', 'mL', '']) {
    const result = prepareThyroid(`${right}. Volume 4,3${unit ? ` ${unit}` : ''}. ${command}`);
    assert.deepEqual(result.measurements[0].values, [4.4, 1.1, 1.7]);
    assert.equal(result.measurements[0].volume, 4.3);
    assert.equal(result.measurements[0].volumeUnit, /ml/i.test(unit) ? 'mL' : 'cm³');
    assert.equal(result.measurements[0].volumeSource, 'physician_dictated');
    assert.equal(result.systemCommands[0].executed, false);
  }
});

test('todos os volumes já ditados são preservados e o comando é apenas consumido', () => {
  const report = 'Lobo direito volume 4,3. Lobo esquerdo volume 3,7. Istmo volume 0,4.';
  const result = prepareThyroid(`${report} ${command}`);
  assert.equal(result.text, report);
  assert.deepEqual(result.measurements.map(m => m.volume), [4.3, 3.7, 0.4]);
  assert.ok(result.measurements.every(m => m.volumeSource === 'physician_dictated' && m.values.length === 0));
  assert.equal(result.systemCommands[0].executed, false);
  assert.equal(result.filterDetails.measurementEvents.filter(e => e.code === 'VOLUME_CALCULATION_SKIPPED_ALREADY_PROVIDED').length, 3);
});

test('nova estrutura, Doppler, conclusão e comandos encerram continuidade', () => {
  for (const interruption of ['Lobo esquerdo.', 'Lobo direito PS 10,2 e R 0,67.', 'PSV 10,2 e EDV 0,67.',
    'ED 5,1. RI 0,67.', 'Fluxo 4,1 por 1,7.', 'Conclusão normal.', 'Calcula o volume.']) {
    const result = prepareThyroid(`Lobo direito 4,4 por 1,1. ${interruption} Por 1,7. ${command}`);
    assert.deepEqual(result.measurements.map(m => m.values), [[4.4, 1.1]]);
    assert.equal(result.measurements[0].volume, undefined);
    assert.ok(result.filterDetails.measurementEvents.some(e => e.code === 'VOLUME_CALCULATION_SKIPPED_INSUFFICIENT_DIMENSIONS'));
    if (/PS|ED|Fluxo/.test(interruption)) assert.ok(result.filterDetails.measurementEvents.some(e => e.code === 'MEASUREMENT_DOPPLER_EXCLUDED'));
  }
});

test('sem comando, dimensões permanecem disponíveis e só o volume médico é reconhecido', () => {
  const result = prepareThyroid(`${right}. ${left}, volume 3,7. ${isthmus}.`);
  assert.deepEqual(result.measurements.map(m => m.volume), [undefined, 3.7, undefined]);
});

test('repetição da estrutura calcula uma vez e dimensões conflitantes não são combinadas', () => {
  const repeated = prepareThyroid(`${right}. ${right}. ${command}`);
  assert.equal([...repeated.text.matchAll(/Volume:/g)].length, 1);
  const conflicting = prepareThyroid(`${right}. Lobo direito 4,2 por 1,0 por 1,7. ${command}`);
  assert.ok(conflicting.measurements.every(m => m.volume === undefined));
  const laterVolume = prepareThyroid(`${right}. Lobo direito volume 3,5. ${command}`);
  assert.equal(laterVolume.measurements[0].volume, 3.5);
  assert.equal(laterVolume.measurements[0].volumeSource, 'physician_dictated');
  assert.equal([...laterVolume.text.matchAll(/\bvolume\b/gi)].length, 1);
});

test('a continuação não mistura unidades e horários ou classificações não completam eixos', () => {
  for (const suffix of ['Por 1,7 mm.', 'Às 2 horas da mama direita.', 'TI-RADS 3.', 'Chammas 2.', 'Idade 50 anos.']) {
    const result = prepareThyroid(`Lobo direito 4,4 por 1,1 cm. ${suffix} ${command}`);
    assert.deepEqual(result.measurements[0].values, [4.4, 1.1]);
    assert.equal(result.measurements[0].volume, undefined);
  }
  assert.equal(prepareThyroid(`Lobo direito 44 mm por 11 mm por 17 mm. ${command}`).measurements[0].volume, 4.3);
});

test('volume precedido por conjunção não entra nas dimensões', () => {
  const result = prepareThyroid(`${right} e volume 4,3 mL. ${command}`);
  assert.deepEqual(result.measurements[0].values, [4.4, 1.1, 1.7]);
  assert.equal(result.measurements[0].volumeSource, 'physician_dictated');
  assert.equal(result.measurements[0].volumeUnit, 'mL');
});

test('o estado de tireoide não converte uma ordem ao paciente em estrutura mensurável', () => {
  const result = prepareThyroid(`Abaixa esse braço, lobo direito 4,4 por 1,1 por 1,7. ${command}`);
  assert.equal(result.text, '');
  assert.deepEqual(result.measurements, []);
});

test('auditoria preserva origem, volume de referência e discrepância após callback', async () => {
  const { sanitizePipeline } = await import('../src/services/monitoringMetadata.js');
  const result = prepareThyroid(`${right}, volume 4,1. ${command}`);
  const saved = sanitizePipeline({ ...result, finalText: result.text });
  assert.equal(saved.measurements[0].volumeSource, 'physician_dictated');
  assert.equal(saved.measurements[0].providedVolume, 4.1);
  assert.equal(saved.measurements[0].calculatedReferenceVolume, 4.3);
  assert.equal(saved.measurements[0].difference, -0.2);
  assert.ok(saved.filterDetails.measurementEvents.some(e => e.code === 'VOLUME_PROVIDED'));
  assert.equal(saved.systemCommands[0].consumed, true);
});

test('descrição de fluxo sem parâmetros mantém a medida renal já suportada', () => {
  const result = prepareClinicalDictation('Rim direito 11 por 4,3 por 4,8 cm com fluxo normal.', context, silent);
  assert.deepEqual(result.measurements[0].values, [11, 4.3, 4.8]);
  assert.equal(result.measurements[0].volume, 118.7);
});

const transvaginal = { examContextId: 'transvaginal' };
const prepareTransvaginal = (text, options) => prepareClinicalDictation(text, transvaginal, silent, options);

for (const [input, structure, values, volume] of [
  ['Útero medindo 8,1 por 4,6 por 6,0.', 'utero', [8.1, 4.6, 6], 116.92],
  ['Ovário direito 2,9 por 2,0 por 2,4.', 'ovario_direito', [2.9, 2, 2.4], 7.28],
  ['Ovário direito.\n2,9 vezes.\n2,0 vezes.\n2,4.', 'ovario_direito', [2.9, 2, 2.4], 7.28],
  ['Ovar esquerdo.\n3,0 vezes.\n1,7 vezes.\n2,5.', 'ovario_esquerdo', [3, 1.7, 2.5], 6.67],
  ['Ovar direito. 2,9 por. 2,0 x. 2,4.', 'ovario_direito', [2.9, 2, 2.4], 7.28],
  ['Ovario esquerdo 30 x 17 x 25 mm.', 'ovario_esquerdo', [30, 17, 25], 6.67],
]) test(`transvaginal calcula sem comando: ${input}`, () => {
  const result = prepareTransvaginal(input);
  const unit = input.endsWith(' mm.') ? 'mm' : 'cm';
  assert.equal(result.systemCommands.length, 0);
  for (const measurements of [
    result.measurements,
    calculateMeasurements(parseMeasurements(input, transvaginal), 'transvaginal'),
  ]) {
    assert.deepEqual(measurements.map(m => [m.structure, m.values, m.unit, m.volume, m.volumeSource]),
      [[structure, values, unit, volume, 'calculated']]);
  }
});

test('transvaginal encerra a espessura de endométrio no segmento de origem', () => {
  const result = prepareTransvaginal('Endométrio com espessura de 8 milímetros. 2,0 vezes. 2,4.');
  assert.deepEqual(result.measurements.map(m => [m.structure, m.type, m.value, m.unit, m.volumeApplicable]),
    [['endometrio', 'linear', 8, 'mm', false]]);
  assert.ok(result.filterDetails.measurementEvents.some(e => e.code === 'VOLUME_NOT_APPLICABLE' && e.structure === 'endometrio'));
});

test('transvaginal mantém o volume ditado e calcula os ausentes por estrutura', () => {
  for (const volume of ['117 cm³', '117']) {
    const input = `Útero 8,1 por 4,6 por 6,0, volume ${volume}. Ovário direito 2,9 por 2,0 por 2,4. Ovário esquerdo 3,0 por 1,7 por 2,5.`;
    const result = prepareTransvaginal(input);
    assert.deepEqual(result.measurements.map(m => [m.volume, m.volumeSource]),
      [[117, 'physician_dictated'], [7.28, 'calculated'], [6.67, 'calculated']]);
    assert.equal(result.measurements[0].providedVolume, 117);
    assert.ok(result.text.includes(`volume ${volume}.`));
    for (const code of ['VOLUME_PROVIDED', 'VOLUME_CALCULATION_SKIPPED_ALREADY_PROVIDED']) {
      assert.ok(result.filterDetails.measurementEvents.some(e => e.code === code && e.structure === 'utero'));
    }
  }
  const [ovary] = prepareTransvaginal('Ovário direito 2,9 por 2,0 por 2,4. Volume 7,3 cm³.').measurements;
  assert.equal(ovary.volume, 7.3);
  assert.equal(ovary.volumeSource, 'physician_dictated');
});

test('transvaginal exige três dimensões válidas com unidades compatíveis', () => {
  const [uterus] = prepareTransvaginal('Útero 8,1 por 4,6.').measurements;
  assert.deepEqual(uterus.values, [8.1, 4.6]);
  assert.equal(uterus.volume, undefined);
  for (const input of ['Útero 8,1 por 4,6 por 0.', 'Útero 8,1 cm por 4,6 mm por 6,0.',
    'Útero 8,1 por 4,6 por 6,0 por. 5,0.', 'Mioma 2 por 3 por 4 cm.', 'Útero com mioma medindo 2 por 3 por 4 cm.']) {
    assert.ok(prepareTransvaginal(input).measurements.every(m => m.volume === undefined), input);
  }
  assert.ok(measure('Útero 8,1 por 4,6 por 6,0.', 'abdome').every(m => m.volume === undefined));
});

test('transvaginal não atravessa conclusão, próximo exame ou achado concorrente', () => {
  for (const boundary of ['Conclusão: útero e ovários normais.', 'Aí na conclusão, útero e ovários normais.',
    'Próximo exame, mama.', 'Doppler normal.', 'Miométrio homogêneo.', 'Ovário esquerdo com cisto.',
    'Útero e ovário direito medindo 5 por 4.']) {
    const input = `Ovário direito 2,9 vezes. ${boundary} 2,0 vezes. 2,4.`;
    const result = prepareTransvaginal(input);
    assert.deepEqual(result.measurements.filter(m => m.structure === 'ovario_direito').map(m => m.values), [[2.9]], boundary);
    assert.ok(result.measurements.every(m => m.volume === undefined), boundary);
    assert.doesNotMatch(result.text, /Próximo exame/);
  }
  const result = prepareTransvaginal('Ovário direito 2,9. Conclusão: útero e ovários normais. 2,0 vezes. 2,4.');
  assert.deepEqual(result.measurements.map(m => m.values), [[2.9]]);
});

test('transvaginal reproduz os trechos fornecidos da gravação 5f40e85e-30df-49f7-b1e4-24578e4099ef', () => {
  const input = [
    'Útero em anteversoflexão, medindo 8,1 vezes 4,6 vezes 6,0.',
    'Endométrio homogêneo com espessura de 8 milímetros.',
    'Ovário direito normal.',
    'Nenhuma alteração nem no útero, nem no ovário direito, normais.',
    '2,9 vezes.', '2,0 vezes.', '2,4.',
    'Ovar esquerdo.', '3,0 vezes.', '1,7 vezes.', '2,5.',
    'Aí na conclusão, útero e ovários normais.',
    'Próximo exame, mama.',
  ].join('\n');
  const classification = { segments: segmentTranscription(input).map(({ id }) =>
    ({ id, include: id === 12, reason: id === 12 ? 'report' : 'unknown' })) };
  for (const options of [{}, { classification }]) {
    const result = prepareTransvaginal(input, options);
    assert.deepEqual(result.measurements.map(m => [m.structure, m.values ?? [m.value], m.unit, m.volume]), [
      ['utero', [8.1, 4.6, 6], 'cm', 116.92],
      ['endometrio', [8], 'mm', undefined],
      ['ovario_direito', [2.9, 2, 2.4], 'cm', 7.28],
      ['ovario_esquerdo', [3, 1.7, 2.5], 'cm', 6.67],
    ]);
    assert.match(result.text, /2,9 x 2,0 x 2,4 cm/);
    assert.match(result.text, /3,0 x 1,7 x 2,5 cm/);
    assert.equal(result.filterDetails.segments.at(-1).intent, 'instruction');
    const store = createTranscriptionLogStore();
    const { id } = store.begin({ exam: { contextId: 'transvaginal' } });
    store.addTranscript(id, { ...result, originalText: input, finalText: result.text });
    const log = store.list()[0];
    assert.equal(log.transcription.originalText, input);
    assert.equal(log.exam.contextId, 'transvaginal');
    assert.equal(log.measurements[0].calculation.factor, 0.523);
    assert.equal(log.measurements[1].calculation.reason, 'não aplicável');
    const events = log.filterDetails.measurementEvents.map(e => e.code);
    for (const code of ['MEASUREMENT_STRUCTURE_STARTED', 'MEASUREMENT_CONTINUATION', 'MEASUREMENT_STRUCTURE_COMPLETED',
      'VOLUME_CALCULATED', 'VOLUME_NOT_APPLICABLE']) assert.ok(events.includes(code), code);
  }
});
