import test from 'node:test';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/services/passwordService.js';
import { createMedicalCommandService } from '../src/services/medicalCommandService.js';
import { createMedicalCommandProcessor } from '../src/services/commandProcessor.js';
import { detectMedicalCommands } from '../src/services/medicalCommandDetector.js';
import { prepareClinicalDictation } from '../src/services/clinicalPipeline.js';
import { createTranscriptionLogStore } from '../src/services/transcriptionLogStore.js';

if (!process.env.TEST_DATABASE_URL) throw new Error('Configure TEST_DATABASE_URL com PostgreSQL exclusivo de teste.');
const url = new URL(process.env.TEST_DATABASE_URL), schema = `phase4_${randomUUID().replaceAll('-', '')}`;
url.searchParams.set('schema', schema);
const database = new PrismaClient({ datasourceUrl: url.href });
const quiet = { info() {}, warn() {} };
const body = replacement => ({ label: 'Cisto simples', examContextId: 'mama', aliases: ['cisto simples'], replacement });
const audio = () => Buffer.from('--test\r\nContent-Disposition: form-data; name="audio"; filename="audio.webm"\r\nContent-Type: audio/webm\r\n\r\naudio\r\n--test\r\nContent-Disposition: form-data; name="patientContext"\r\n\r\n{"examName":"mama"}\r\n--test--\r\n');

test('Fase 4: PostgreSQL, ownership, transações e ditado A/B', async t => {
  let app;
  t.after(async () => { await database.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await app?.close(); await database.$disconnect(); });
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url.href }, stdio: 'pipe' });
  const password = 'phase4-test-password';
  const passwordHash = await hashPassword(password);
  const [a, b, admin, inactive] = await Promise.all(['a', 'b', 'admin', 'inactive'].map(login => database.user.create({ data: { login, name: login, passwordHash, role: login === 'admin' ? 'ADMIN' : 'DOCTOR', active: login !== 'inactive' } })));
  const logs = createTranscriptionLogStore();
  app = await buildApp({ logger: false, database, authRequired: true, medicalCommandSource: 'database', transcriptionLogStore: logs,
    transcribeAudio: async () => 'cisto simples', clinicalFilterConfig: { ENABLE_AI_FILTER: false } });
  const request = (method, path, token, payload) => app.inject({ method, url: path, ...(payload ? { payload } : {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
  async function login(name) { const r = await request('POST', '/auth/login', null, { login: name, password }); assert.equal(r.statusCode, 200, r.body); return r.json().data.token; }
  let ta = await login('a'), tb = await login('b'), tm = await login('admin'), ca, cb;
  async function save(path, token, payload, method = 'POST', status = 201) { const r = await request(method, path, token, payload); assert.equal(r.statusCode, status, r.body); return r.json().data?.command; }
  await t.test('1–4 médico cria/lista/edita/inativa próprio comando e preserva replacement', async () => {
    ca = await save('/me/medical-commands', ta, body('FRASE A'));
    assert.equal(ca.doctorUserId, a.id);
    assert.equal((await request('GET', '/me/medical-commands', ta)).json().data.commands[0].id, ca.id);
    const exact = '  Tecido: áé\n@\n@@@.  ';
    assert.equal((await save(`/me/medical-commands/${ca.id}`, ta, { replacement: exact }, 'PATCH', 200)).replacement, exact);
    await save(`/me/medical-commands/${ca.id}`, ta, { active: false }, 'PATCH', 200);
    assert.equal((await request('GET', '/medical-commands', ta)).json().commands.length, 0);
    assert.equal((await request('GET', '/me/medical-commands?includeInactive=true', ta)).json().data.commands.length, 1);
    await save(`/me/medical-commands/${ca.id}`, ta, { active: true, replacement: 'FRASE A' }, 'PATCH', 200);
  });
  await t.test('5–6 ownership impede buscar, editar, inativar e listar médico B', async () => {
    cb = await save('/me/medical-commands', tb, body('FRASE B'));
    for (const [method, payload] of [['GET', null], ['PATCH', { replacement: 'ataque' }], ['PATCH', { active: false }]]) assert.equal((await request(method, `/me/medical-commands/${cb.id}`, ta, payload)).statusCode, 404);
    assert.equal((await request('GET', `/admin/users/${b.id}/medical-commands`, ta)).statusCode, 403);
    assert.equal((await request('GET', '/me/medical-commands', ta)).json().data.commands.some(c => c.id === cb.id), false);
  });
  await t.test('7–9 ADMIN lista/cria/edita; destino deve ser DOCTOR ativo', async () => {
    assert.equal((await request('GET', `/admin/users/${a.id}/medical-commands`, tm)).json().data.commands[0].id, ca.id);
    const c = await save(`/admin/users/${b.id}/medical-commands`, tm, { ...body('Admin'), aliases: ['nódulo de teste'] });
    await save(`/admin/medical-commands/${c.id}`, tm, { active: false }, 'PATCH', 200);
    assert.equal((await request('GET', `/admin/medical-commands/${c.id}`, tm)).json().data.command.active, false);
    for (const id of [admin.id, inactive.id, randomUUID()]) assert.equal((await request('POST', `/admin/users/${id}/medical-commands`, tm, body('X'))).statusCode, 404);
  });
  await t.test('10–14 aliases entre médicos coexistem; duplicidade normalizada/contexto e body ownership', async () => {
    assert.notEqual(ca.id, cb.id);
    assert.equal((await request('POST', '/me/medical-commands', ta, { ...body('X'), aliases: ['Císto Simples'] })).statusCode, 409);
    assert.equal((await request('POST', '/me/medical-commands', ta, { ...body('X'), doctorUserId: b.id })).statusCode, 400);
    assert.equal((await request('PATCH', `/me/medical-commands/${ca.id}`, ta, { doctorUserId: b.id })).statusCode, 400);
    for (const context of ['arbitrário', null]) assert.equal((await request('POST', '/me/medical-commands', ta, { ...body('X'), examContextId: context })).statusCode, 400);
    assert.equal((await request('GET', '/medical-commands')).statusCode, 401);
    const cmds = (await request('GET', '/medical-commands', tb)).json().commands;
    assert.ok(cmds.every(c => c.active && c.doctorUserId === b.id));
    const otherExam = await save('/me/medical-commands', ta, { ...body('Tireoide'), examContextId: 'tireoide' });
    assert.equal((await request('PATCH', `/me/medical-commands/${otherExam.id}`, ta, { examContextId: 'mama' })).statusCode, 409);
    assert.equal((await request('POST', '/me/medical-commands', ta, { ...body('Global'), examContextId: 'global' })).statusCode, 409);
  });
  await t.test('15–16,19–21 catálogo dinâmico, detector, inativos e system volume', async () => {
    const commands = (await request('GET', '/medical-commands', ta)).json().commands;
    assert.equal(createMedicalCommandProcessor(commands)('cisto simples', {}, quiet, { examName: 'mama' }), 'FRASE A');
    assert.equal(detectMedicalCommands('cisto simples', { examName: 'mama', medicalCommands: commands }).count, 1);
    assert.equal(detectMedicalCommands('cisto simples', { examName: 'mama', medicalCommands: [] }).count, 0);
    assert.equal(createMedicalCommandProcessor(commands.map(c => ({ ...c, active: false })))('cisto simples', {}, quiet, { examName: 'mama' }), 'cisto simples');
    assert.equal(detectMedicalCommands('cisto simples', { examName: 'mama', medicalCommands: commands.map(c => ({ ...c, active: false })) }).count, 0);
    const clinical = prepareClinicalDictation('calcular o volume', { examName: 'mama', medicalCommands: [] }, quiet);
    assert.equal(clinical.systemCommands[0].action, 'calculate_volume');
    assert.equal((await request('POST', '/me/medical-commands', ta, { ...body('bad'), aliases: ['calcular o volume'] })).statusCode, 400);
    const classification = await request('POST', '/classify-clinical-segments', ta, { examContext: { name: 'mama' }, segments: [{ id: 0, text: 'cisto simples' }] });
    assert.equal(classification.statusCode, 200, classification.body);
    assert.equal(classification.json().filterDetails.commandCandidates[0].medicalCommandId, ca.id);
  });
  await t.test('22,24–25 transcrição A, logout A, login B → FRASE B e monitoramento', async () => {
    async function transcribe(token) { const r = await app.inject({ method: 'POST', url: '/transcribe', headers: { authorization: `Bearer ${token}`, 'content-type': 'multipart/form-data; boundary=test' }, payload: audio() }); assert.equal(r.statusCode, 200, r.body); return r.json(); }
    const ra = await transcribe(ta); assert.equal(ra.text, 'FRASE A'); assert.equal(ra.medicalCommands[0].medicalCommandId, ca.id); assert.equal(ra.medicalCommands[0].doctorUserId, a.id);
    await request('POST', '/auth/logout', ta); assert.equal((await request('GET', '/medical-commands', ta)).statusCode, 401);
    await request('POST', '/auth/logout', tb); tb = await login('b');
    const rb = await transcribe(tb); assert.equal(rb.text, 'FRASE B'); assert.ok(!JSON.stringify(rb.medicalCommands).includes('FRASE A'));
    const forged = await request('POST', `/transcribe/${rb.logId}/status`, tb, { status: 'success', completionToken: rb.completionToken,
      pipeline: { finalText: 'ataque', commands: [{ id: ca.id, medicalCommandId: ca.id, doctorUserId: a.id }] } });
    assert.equal(forged.statusCode, 404);
    const stored = logs.list().find(l => l.id === rb.logId); assert.equal(stored.commands[0].medicalCommandId, cb.id); assert.equal(stored.commands[0].doctorUserId, b.id);
    assert.equal((await request('GET', `/admin/medical-commands/${cb.id}/audit`, tb)).statusCode, 403);
    assert.equal((await request('GET', '/me/medical-commands', tm)).statusCode, 403);
  });
  await t.test('auditoria sem texto clínico e rollback completo quando auditoria falha', async () => {
    const events = (await request('GET', `/admin/medical-commands/${ca.id}/audit`, tm)).json().data.events;
    for (const action of ['CREATED', 'UPDATED', 'ACTIVATED', 'DISABLED']) assert.ok(events.some(e => e.action === `MEDICAL_COMMAND_${action}`));
    assert.ok(!JSON.stringify(events).includes('FRASE A'));
    const broken = { $transaction: (fn, opts) => database.$transaction(tx => fn(new Proxy(tx, { get(target, key) { return key === 'auditEvent' ? { create: async () => { throw new Error('audit unavailable'); } } : target[key]; } })), opts) };
    const before = await database.medicalCommand.count();
    await assert.rejects(createMedicalCommandService(broken).save({ doctorUserId: a.id, actorUserId: a.id, body: { ...body('rollback'), aliases: ['rollback alias'] } }), /audit unavailable/);
    assert.equal(await database.medicalCommand.count(), before);
    assert.equal(await database.medicalCommandAlias.count({ where: { alias: 'rollback alias' } }), 0);
  });
  await t.test('concorrência: somente uma criação de alias ganha', async () => {
    const service = createMedicalCommandService(database);
    const attempts = await Promise.allSettled([1, 2].map(n => service.save({ doctorUserId: a.id, actorUserId: a.id, body: { ...body(`concurrent ${n}`), aliases: ['concorrência'] } })));
    assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(attempts.find(r => r.status === 'rejected').reason.code, 'ALIAS_CONFLICT');
  });
  await t.test('reativação conflitante é recusada; aliases podem ser removidos/adicionados', async () => {
    const service = createMedicalCommandService(database);
    const inactive = await service.save({ doctorUserId: a.id, actorUserId: a.id, body: { ...body('inactive'), active: false } });
    await assert.rejects(service.save({ id: inactive.id, doctorUserId: a.id, actorUserId: a.id, body: { active: true } }), { code: 'ALIAS_CONFLICT' });
    await service.save({ id: ca.id, doctorUserId: a.id, actorUserId: a.id, body: { aliases: ['novo alias', 'outro alias'] } });
    assert.deepEqual((await service.get(ca.id, a.id)).aliases.sort(), ['novo alias', 'outro alias']);
  });
  await t.test('Chrome: ADMIN usa login existente, seleciona médico, cria/edita/inativa e consulta auditoria', async () => {
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(6000);
      await page.goto(`${origin}/admin`);
      await page.locator('#command-management > summary').click();
      await page.locator('#command-login input[name=login]').fill('admin');
      await page.locator('#command-login input[name=password]').fill(password);
      await page.locator('#command-login button').click();
      await page.locator('#command-workspace').waitFor({ state: 'visible' });
      await page.locator('#command-doctor').selectOption(a.id);
      const catalog = page.locator('#command-catalog');
      await catalog.getByRole('button', { name: 'Novo comando', exact: true }).click();
      await catalog.getByLabel('Nome', { exact: true }).fill('Teste do editor');
      await catalog.getByLabel('Expressão reconhecida', { exact: true }).fill('editor navegador');
      await catalog.getByLabel('Texto inserido', { exact: true }).fill('Árvore @\n@@@.');
      await catalog.getByRole('button', { name: 'Adicionar expressão', exact: true }).click();
      await catalog.getByLabel('Expressão reconhecida', { exact: true }).nth(1).fill('segunda expressão');
      await catalog.getByRole('button', { name: 'Salvar', exact: true }).click();
      const card = catalog.locator('details').filter({ hasText: 'Teste do editor' });
      await card.locator('summary').click();
      assert.equal(await card.locator('pre').innerText(), 'Árvore @\n@@@.');
      await card.getByRole('button', { name: 'Editar', exact: true }).click();
      await catalog.getByLabel('Texto inserido', { exact: true }).fill('Atualizado @\n@@@');
      await catalog.getByRole('button', { name: 'Remover expressão', exact: true }).nth(1).click();
      await catalog.getByRole('button', { name: 'Salvar', exact: true }).click();
      await card.locator('summary').click();
      assert.equal(await card.locator('pre').innerText(), 'Atualizado @\n@@@');
      await card.getByRole('button', { name: 'Inativar', exact: true }).click();
      await card.locator('summary').filter({ hasText: 'Inativo' }).waitFor();
      await card.locator('summary').click();
      await card.getByRole('button', { name: 'Ver auditoria', exact: true }).click();
      await card.getByText(/MEDICAL_COMMAND_DISABLED/).waitFor();
      const record = await database.medicalCommand.findFirst({ where: { doctorUserId: a.id, label: 'Teste do editor' }, include: { aliases: true } });
      assert.equal(record.active, false); assert.equal(record.aliases.length, 1);
      await page.locator('#command-logout').click();
      await page.locator('#command-login').waitFor({ state: 'visible' });
      assert.equal(await catalog.innerText(), '');
    } finally { await browser.close(); }
  });

});
