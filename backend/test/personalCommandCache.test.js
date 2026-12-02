import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { sanitizePipeline } from '../src/services/monitoringMetadata.js';
import { createCommandRuntime } from '../src/services/medicalCommandService.js';
import { createMedicalCommandProcessor } from '../src/services/commandProcessor.js';
const code = await readFile(new URL('../../extension/content/personalCommands.js', import.meta.url), 'utf8');
const quiet = { info() {}, warn() {} };
function fixture() {
  let user = { id: 'A' }, response, calls = 0;
  const window = new EventTarget();
  const command = id => ({ id: `command-${id}`, doctorUserId: id, aliases: ['cisto simples'], exams: ['mama'], replacement: `FRASE ${id}`, active: true });
  const auth = { getCurrentUser: () => user, canAccess: () => !!user, getState: () => ({ state: user ? 'authenticated' : 'unauthenticated' }) };
  const EV = { Auth: auth, ApiClient: { request: async () => { calls++; return response ? response() : { ok: true, data: { data: { commands: [command(user.id)], doctorUserId: user.id, source: 'database' } } }; } } };
  vm.runInNewContext(code, { globalThis: { EdenVoice: EV }, window });
  return { cache: EV.PersonalCommands, calls: () => calls, response: fn => { response = fn; }, command,
    switch(id) { user = id ? { id } : null; window.dispatchEvent(new Event('eden-auth-changed')); } };
}
test('17–18 login A → FRASE A; logout limpa cache; login B → FRASE B', async () => {
  const f = fixture(), context = { examName: 'mama' };
  assert.equal(createMedicalCommandProcessor(await f.cache.load())('cisto simples', {}, quiet, context), 'FRASE A');
  f.switch(null); assert.equal(f.cache.snapshot(), null);
  await assert.rejects(f.cache.load());
  f.switch('B');
  assert.equal(createMedicalCommandProcessor(await f.cache.load())('cisto simples', {}, quiet, context), 'FRASE B');
  assert.ok(!JSON.stringify(f.cache.snapshot()).includes('FRASE A'));
});
test('resposta atrasada de A não repovoa cache após logout/login B', async () => {
  const f = fixture(); let finish;
  f.response(() => new Promise(resolve => { finish = resolve; }));
  const loading = f.cache.load(); f.switch(null); f.response(null); f.switch('B'); await f.cache.load();
  finish({ ok: true, data: { data: { commands: [f.command('A')], doctorUserId: 'A', source: 'database' } } });
  await assert.rejects(loading, /sessão mudou/);
  assert.equal(f.cache.snapshot().doctorUserId, 'B');
});
test('rejeita catálogo de outro médico e não usa fallback legado em erro', async () => {
  const f = fixture();
  f.response(() => ({ ok: true, data: { data: { commands: [f.command('B')], doctorUserId: 'A', source: 'database' } } }));
  await assert.rejects(f.cache.load(), /incompatível/); assert.equal(f.cache.snapshot(), null);
});
test('23 registros legacy preservam id/texto mesmo sem medicalCommandId', () => {
  const legacy = sanitizePipeline({ finalText: 'texto', commands: [{ id: 'legacy-cyst', label: 'Cisto', replacement: '@\n@@@' }] });
  assert.equal(legacy.commands[0].id, 'legacy-cyst'); assert.equal(legacy.commands[0].replacement, '@\n@@@');
});
test('rollback legacy independe de banco; database exige sessão mesmo sem AUTH_REQUIRED', async () => {
  assert.ok((await createCommandRuntime(null, 'legacy').load({})).length > 0);
  await assert.rejects(createCommandRuntime(null, 'database').load({}), { code: 'AUTH_REQUIRED' });
  assert.throws(() => createCommandRuntime(null, 'hybrid'), /INVALID/);
});
