import test from 'node:test';
import assert from 'node:assert/strict';
import { SYSTEM_COMMANDS } from '../src/config/systemCommands.js';
import { detectSystemCommands } from '../src/services/systemCommandDetector.js';
import { prepareClinicalDictation } from '../src/services/clinicalPipeline.js';
import { prepareClinicalDictationWithAI } from '../src/services/aiClinicalPipeline.js';
import { createTranscriptionLogStore } from '../src/services/transcriptionLogStore.js';
const logger = { info() {}, warn() {} };
const context = { examName: 'Tireoide' };
for (const alias of SYSTEM_COMMANDS[0].aliases) {
  test(`comando protegido e consumido: ${alias}`, () => {
    const result = prepareClinicalDictation(`${alias}.`, context, logger);
    assert.equal(result.systemCommands[0].action, 'calculate_volume');
    assert.equal(result.clinicalFilter.segments[0].reason, 'system_command');
    assert.equal(result.clinicalFilter.segments[0].include, true);
    assert.equal(result.text, '');
    assert.equal(result.systemCommands[0].executed, false);
  });
}
for (const reason of ['instruction', 'conversation', 'unknown']) {
  test(`proteção sobrescreve exclusão por ${reason}`, async () => {
    const result = await prepareClinicalDictationWithAI('Lobo direito 4,0 por 0,9 por 1,0. Calcular o volume.', context, logger, {
      config: { ENABLE_AI_FILTER: true, TIMEOUT_MS: 1000, USE_DETERMINISTIC_FALLBACK: true },
      classifier: async ({ segments }) => {
        assert.equal(segments[1].systemCommands[0].action, 'calculate_volume');
        return { segments: segments.map(s => ({ id: s.id, include: s.id === 0, reason: s.id === 0 ? 'report' : reason })) };
      },
    });
    assert.equal(result.clinicalFilter.mode, 'ai');
    assert.deepEqual(result.clinicalFilter.segments[1], { id: 1, include: true, reason: 'system_command' });
    assert.equal(result.measurements[0].volume, 1.88);
    assert.equal(result.systemCommands[0].executed, true);
    assert.match(result.text, /4,0 x 0,9 x 1,0 cm/);
    assert.doesNotMatch(result.text, /calcular o volume/i);
    const store = createTranscriptionLogStore();
    const { id, token } = store.begin({});
    store.addTranscript(id, { ...result, finalText: result.text });
    assert.equal(store.list()[0].systemCommands[0].executed, true);
    store.finish(id, token, { status: 'success', pipeline: { ...result, finalText: result.text } });
    assert.equal(store.list()[0].systemCommands[0].executed, true);
  });
}
test('caso real e comando na mesma frase de medidas', () => {
  for (const separator of ['. ', ', ']) {
    const result = prepareClinicalDictation(`Lobo direito 4,0, 0,9, 1,0${separator}Calcular o volume.`, context, logger);
    assert.equal(result.measurements[0].volume, 1.88);
    assert.equal(result.systemCommands[0].executed, true);
    assert.doesNotMatch(result.text, /calcular o volume/i);
  }
});
test('não calcula dimensões insuficientes ou comando negado', () => {
  assert.equal(detectSystemCommands('Não calcular o volume.').length, 0);
  const result = prepareClinicalDictation('Lobo direito 4,0 por 0,9. Calcular o volume.', context, logger);
  assert.equal(result.systemCommands[0].executed, false);
  assert.equal(result.measurements[0].volume, undefined);
});
test('transcrição real preserva istmo e calcula os dois lobos', () => {
  const result = prepareClinicalDictation('Chega mais pra cá um pouquinho. Vou olhar pro alto. Lobo direito, 4,0, 0,9, 1,0. Lobo esquerdo, 4,0, 1,0, 1,1. Istmo, 1,0. Calcular o volume.', context, logger);
  assert.deepEqual(result.measurements.map(m => m.volume), [1.88, 2.3, undefined]);
  assert.equal(result.systemCommands[0].executed, true);
  assert.match(result.text, /Istmo, 1,0/);
  assert.doesNotMatch(result.text, /Calcular|Chega mais|olhar pro alto/);
});

test('volume total não aciona cálculo individual sem regra explícita', () => {
  assert.deepEqual(detectSystemCommands('Calcular o volume total da tireoide.'), []);
});

test('repetição do comando consome as duas expressões e executa um cálculo', () => {
  const result = prepareClinicalDictation('Istmo 2,3 por 1,6 por 0,2. Calcula volume. Calcular o volume da tireoide.', context, logger);
  assert.equal(result.measurements[0].volume, 0.38);
  assert.deepEqual(result.systemCommands.map(command => [command.executed, command.consumed]), [[true, true], [false, true]]);
  assert.equal([...result.text.matchAll(/Volume:/g)].length, 1);
});
