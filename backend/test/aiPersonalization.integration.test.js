import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { chromium } from 'playwright';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/services/passwordService.js';
import { createPromptTemplateService } from '../src/services/promptTemplateService.js';
import { createDoctorAiProfileService } from '../src/services/doctorAiProfileService.js';
import { createMedicalCommandService } from '../src/services/medicalCommandService.js';
import { createTranscriptionService } from '../src/services/transcriptionService.js';
import { createClinicalSegmentClassifier } from '../src/services/clinicalSegmentClassifier.js';
import { createTranscriptionLogStore } from '../src/services/transcriptionLogStore.js';
import { LEGACY_PROMPTS, promptHash, CORE_SAFETY_RULES } from '../src/services/promptService.js';
if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL deve apontar para PostgreSQL exclusivo de testes.');
const schema = `phase5_${randomUUID().replaceAll('-', '')}`, url = new URL(process.env.TEST_DATABASE_URL); url.searchParams.set('schema', schema);
const db = new PrismaClient({ datasourceUrl: url.href });
const audio = () => Buffer.from('--test\r\nContent-Disposition: form-data; name="audio"; filename="audio.webm"\r\nContent-Type: audio/webm\r\n\r\naudio\r\n--test\r\nContent-Disposition: form-data; name="patientContext"\r\n\r\n{"examName":"tireoide"}\r\n--test--\r\n');
test('Fase 5: PostgreSQL, providers simulados, snapshots e admin Chrome', async t => {
  let app;
  t.after(async () => { await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await app?.close(); await db.$disconnect(); });
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url.href }, stdio: 'pipe' });
  const password = 'phase5-only-test-password', passwordHash = await hashPassword(password);
  const [admin, a, b] = await Promise.all(['admin', 'a', 'b'].map(login => db.user.create({ data: { login, name: login, passwordHash, role: login === 'admin' ? 'ADMIN' : 'DOCTOR' } })));
  const prompts = createPromptTemplateService(db), profiles = createDoctorAiProfileService(db), commands = createMedicalCommandService(db), logs = createTranscriptionLogStore();
  const sentAudio = [], sentFilter = []; let duringTranscription;
  const transcribeAudio = createTranscriptionService({ env: { OPENAI_API_KEY: 'fake', OPENAI_TRANSCRIPTION_MODEL: 'gpt-transcribe' }, logger: { info() {}, warn() {} },
    createClient: () => ({ audio: { transcriptions: { create: async (request, options) => { sentAudio.push({ prompt: request.prompt, keywords: options.body.keywords }); if (duringTranscription) { const fn = duringTranscription; duringTranscription = null; await fn(); } return { text: 'cisto especial' }; } } } }) });
  const classify = createClinicalSegmentClassifier({ env: { OPENAI_API_KEY: 'fake' }, createClient: () => ({ responses: { create: async request => {
    sentFilter.push(request); return { status: 'completed', output_text: JSON.stringify({ segments: JSON.parse(request.input).segments.map(s => ({ id: s.id, include: true, reason: 'report' })) }) };
  } } }) });
  app = await buildApp({ logger: false, database: db, authRequired: true, medicalCommandSource: 'database', promptSource: 'database', doctorAiProfileEnabled: true,
    transcribeAudio, classifyClinicalSegments: classify, transcriptionLogStore: logs, clinicalFilterConfig: { ENABLE_AI_FILTER: true, TIMEOUT_MS: 1000 } });
  const request = (method, path, token, payload) => app.inject({ method, url: path, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload ? { payload } : {}) });
  async function login(name) { const r = await request('POST', '/auth/login', null, { login: name, password }); assert.equal(r.statusCode, 200, r.body); return r.json().data.token; }
  const ta = await login('a'), tb = await login('b'), tm = await login('admin');
  async function ok(method, path, payload, status = 200) { const r = await request(method, path, tm, payload); assert.equal(r.statusCode, status, r.body); return r.json().data; }
  await t.test('1–3 ADMIN lê/atualiza perfil; DOCTOR proibido; limites e campos desconhecidos', async () => {
    assert.equal((await ok('GET', `/admin/users/${a.id}/ai-profile`)).profile.userId, a.id);
    await ok('PATCH', `/admin/users/${a.id}/ai-profile`, { speechNotes: 'Em tireoide utiliza LD para lobo direito.', transcriptionContext: 'Contexto exclusivo A.' });
    assert.equal((await request('PATCH', `/admin/users/${a.id}/ai-profile`, ta, { speechNotes: 'attack' })).statusCode, 403);
    assert.equal((await request('GET', '/admin/prompts', ta)).statusCode, 403);
    assert.equal((await request('PATCH', `/admin/users/${a.id}/ai-profile`, tm, { speechNotes: 'x'.repeat(5001) })).statusCode, 400);
    assert.equal((await request('PATCH', `/admin/users/${a.id}/ai-profile`, tm, { userId: b.id })).statusCode, 400);
  });
  let term;
  await t.test('4–8 vocabulário CRUD, isolamento, duplicidade normalizada inclusive inativo', async () => {
    term = (await ok('POST', `/admin/users/${a.id}/vocabulary`, { term: 'Siliconoma' }, 201)).term;
    await ok('PATCH', `/admin/vocabulary/${term.id}`, { term: 'Siliconoma personalizado' });
    await ok('PATCH', `/admin/vocabulary/${term.id}`, { active: false });
    assert.equal((await request('POST', `/admin/users/${a.id}/vocabulary`, tm, { term: 'silicónoma personalizado' })).statusCode, 409);
    await ok('PATCH', `/admin/vocabulary/${term.id}`, { active: true });
    assert.equal((await ok('GET', `/admin/users/${b.id}/vocabulary`)).terms.length, 0);
    await ok('POST', `/admin/users/${b.id}/vocabulary`, { term: 'termo exclusivo B' }, 201);
    const shared = (await ok('POST', `/admin/users/${b.id}/vocabulary`, { term: 'Siliconoma personalizado' }, 201)).term; // allowed across doctors
    await ok('PATCH', `/admin/vocabulary/${shared.id}`, { active: false });
    const limited = createDoctorAiProfileService(db, { maxTerms: 1 });
    await assert.rejects(limited.saveVocabulary({ doctorUserId: a.id, body: { term: 'excede limite' }, actor: admin.id }), { code: 'VOCABULARY_LIMIT' });
    assert.equal((await request('POST', `/admin/users/${a.id}/vocabulary`, ta, { term: 'attack' })).statusCode, 403);
  });
  await t.test('24 fallback sem templates continua transcrição e registra degradação', async () => {
    const r = await app.inject({ method: 'POST', url: '/transcribe', headers: { authorization: `Bearer ${ta}`, 'content-type': 'multipart/form-data; boundary=test' }, payload: audio() });
    assert.equal(r.statusCode, 200, r.body);
    const log = logs.list().find(l => l.id === r.json().logId);
    assert.equal(log.aiConfiguration.transcription.promptSource, 'legacy_fallback');
    assert.equal(log.aiConfiguration.clinicalFilter.promptSource, 'legacy_fallback');
    assert.ok(log.aiConfiguration.degradation.includes('PROMPT_NOT_FOUND'));
  });
  let v2;
  await t.test('9–12 bootstrap exato/idempotente, versão v2 inativa e histórico imutável', async () => {
    assert.equal((await prompts.bootstrap()).length, 2); assert.deepEqual(await prompts.bootstrap(), []);
    for (const key of Object.keys(LEGACY_PROMPTS)) assert.equal((await prompts.get(key)).content, LEGACY_PROMPTS[key]);
    v2 = (await ok('POST', '/admin/prompts/transcription.base/versions', { name: 'Transcrição v2', content: LEGACY_PROMPTS['transcription.base'] + '\nPreferência administrativa v2.' }, 201)).prompt;
    assert.equal(v2.version, 2); assert.equal(v2.active, false);
    assert.equal((await prompts.get('transcription.base')).version, 1);
    await assert.rejects(db.promptTemplate.update({ where: { id: v2.id }, data: { content: 'mutação proibida' } }));
    await assert.rejects(db.promptTemplate.delete({ where: { id: v2.id } }));
    await assert.rejects(db.promptTemplate.update({ where: { id: v2.id }, data: { active: true } }), { code: 'P2002' });
    assert.equal((await request('PATCH', `/admin/prompts/transcription.base/versions/1`, tm, { content: 'alterado' })).statusCode, 404);
  });
  let firstLog;
  await t.test('17–27 runtime A/B isolado, hashes efetivos, snapshot estável durante alteração', async () => {
    sentAudio.length = 0; sentFilter.length = 0;
    for (const user of [a, b]) await commands.save({ doctorUserId: user.id, actorUserId: admin.id, body: { label: 'Comando', examContextId: 'tireoide', aliases: ['cisto especial', `alias exclusivo ${user.login}`], replacement: `REPLACEMENT SECRETO ${user.login}` } });
    async function transcribe(token) { const r = await app.inject({ method: 'POST', url: '/transcribe', headers: { authorization: `Bearer ${token}`, 'content-type': 'multipart/form-data; boundary=test' }, payload: audio() }); assert.equal(r.statusCode, 200, r.body); return r.json(); }
    duringTranscription = async () => {
      await prompts.activate('transcription.base', 2, admin.id);
      await profiles.update(a.id, { speechNotes: 'Perfil alterado no meio da gravação.' }, admin.id);
      const v = await prompts.create('clinical_filter.base', { name: 'Filtro v2', content: LEGACY_PROMPTS['clinical_filter.base'] + '\nFiltro v2.' }, admin.id); await prompts.activate('clinical_filter.base', v.version, admin.id);
    };
    const first = await transcribe(ta); firstLog = logs.list().find(l => l.id === first.logId);
    assert.equal(first.text, 'REPLACEMENT SECRETO a');
    assert.equal(firstLog.aiConfiguration.transcription.promptVersion, 1); assert.equal(firstLog.aiConfiguration.clinicalFilter.promptVersion, 1);
    assert.ok(sentAudio[0].prompt.includes('Em tireoide utiliza LD'));
    assert.ok(sentFilter[0].input.includes('Em tireoide utiliza LD'));
    assert.ok(!sentFilter[0].input.includes('Perfil alterado no meio'));
    assert.ok(!sentAudio[0].prompt.includes('REPLACEMENT SECRETO')); assert.ok(!sentFilter[0].instructions.includes('REPLACEMENT SECRETO'));
    assert.ok(sentAudio[0].prompt.includes('alias exclusivo a')); assert.ok(!sentAudio[0].prompt.includes('alias exclusivo b')); assert.ok(!sentAudio[0].prompt.includes('termo exclusivo B'));
    assert.equal(firstLog.aiConfiguration.transcription.finalPromptHash, promptHash(sentAudio[0].prompt));
    assert.equal(firstLog.aiConfiguration.clinicalFilter.finalPromptHash, promptHash(JSON.stringify({ instructions: sentFilter[0].instructions, input: sentFilter[0].input })));
    const second = await transcribe(tb); const secondLog = logs.list().find(l => l.id === second.logId);
    assert.equal(secondLog.aiConfiguration.transcription.promptVersion, 2); assert.equal(secondLog.aiConfiguration.clinicalFilter.promptVersion, 2);
    assert.ok(!sentAudio[1].prompt.includes('Siliconoma personalizado'));
    assert.equal(firstLog.aiConfiguration.doctorProfileApplied, true);
    assert.ok(!sentAudio[1].prompt.includes('Contexto exclusivo A')); assert.ok(!sentAudio[1].prompt.includes('alias exclusivo a'));
    assert.equal(logs.list().find(l => l.id === first.logId).aiConfiguration.transcription.promptVersion, 1);
    assert.ok(sentAudio[0].prompt.startsWith(CORE_SAFETY_RULES));
    assert.ok(!JSON.stringify(first).includes('Contexto exclusivo A'), 'doctor response never includes prompt/profile');
  });
  await t.test('13–16 ativação/auditoria transacional, rollback de versão e metadata segura', async () => {
    const broken = { $transaction: (fn, options) => db.$transaction(tx => fn(new Proxy(tx, { get(target, prop) { return prop === 'auditEvent' ? { create: async () => { throw new Error('audit failed'); } } : target[prop]; } })), options) };
    await assert.rejects(createPromptTemplateService(broken).activate('transcription.base', 1, admin.id), /audit failed/);
    assert.equal((await prompts.get('transcription.base')).version, 2);
    await ok('POST', '/admin/prompts/transcription.base/versions/1/activate');
    assert.equal((await prompts.get('transcription.base')).version, 1);
    assert.equal(await db.promptTemplate.count({ where: { key: 'transcription.base', active: true } }), 1);
    const events = await db.auditEvent.findMany();
    for (const action of ['DOCTOR_PROFILE_UPDATED','DOCTOR_VOCABULARY_CREATED','DOCTOR_VOCABULARY_UPDATED','DOCTOR_VOCABULARY_DISABLED','PROMPT_VERSION_CREATED','PROMPT_VERSION_ACTIVATED']) assert.ok(events.some(e => e.action === action), action);
    assert.ok(!JSON.stringify(events).includes('Contexto exclusivo A')); assert.ok(!JSON.stringify(events).includes('Siliconoma personalizado'));
    await assert.rejects(createDoctorAiProfileService(broken).update(a.id, { speechNotes: 'rollback' }, admin.id), /audit failed/);
    assert.notEqual((await profiles.get(a.id)).speechNotes, 'rollback');
  });
  await t.test('28 monitoramento antigo não exige configuração e callback não sobrescreve provenance', async () => {
    const { id, token } = logs.begin({}); logs.addTranscript(id, { originalText: 'antigo', finalText: 'antigo' });
    assert.equal(logs.list().find(l => l.id === id).aiConfiguration, undefined);
    assert.equal(logs.finish(id, token, { status: 'success', pipeline: { finalText: 'antigo', aiConfiguration: { injected: true } } }), true);
    assert.equal(logs.list().find(l => l.id === id).aiConfiguration, undefined);
    assert.equal(firstLog.aiConfiguration.transcription.promptVersion, 1);
  });
  await t.test('Chrome admin: perfil, vocabulário, nova versão, confirmação e histórico', async () => {
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(7000); await page.goto(`${origin}/admin`);
      await page.locator('#command-management > summary').click();
      await page.locator('#command-login input[name=login]').fill('admin'); await page.locator('#command-login input[name=password]').fill(password); await page.locator('#command-login button').click();
      await page.locator('#command-workspace').waitFor({ state: 'visible' }); await page.locator('#command-doctor').selectOption(a.id);
      const ai = page.locator('#ai-settings'); await ai.getByText('Perfil de IA', { exact: true }).click();
      await ai.getByLabel('Padrões de fala / observações').fill('Perfil via navegador.'); await ai.getByRole('button', { name: 'Salvar perfil de IA', exact: true }).click(); await ai.getByText('Perfil salvo.', { exact: true }).waitFor();
      await ai.getByText('Vocabulário personalizado', { exact: true }).click(); await ai.getByLabel('Termo', { exact: true }).fill('termo navegador'); await ai.getByRole('button', { name: 'Adicionar termo', exact: true }).click(); await ai.getByText('termo navegador · Ativo', { exact: true }).waitFor();
      await ai.getByText('Configurações · Prompts de IA', { exact: true }).click(); await ai.getByRole('button', { name: 'Nova versão', exact: true }).click();
      await ai.getByLabel('Nome da nova versão').fill('Template navegador'); await ai.getByLabel('Conteúdo da nova versão').fill('Template de teste <script>não executar</script>');
      await ai.getByRole('button', { name: 'Salvar nova versão (inativa)', exact: true }).click();
      const version = ai.locator('details').filter({ has: page.locator('summary', { hasText: /^v3 · Inativa$/ }) }).last(); await version.locator(':scope > summary').click();
      await version.getByRole('button', { name: 'Ativar versão', exact: true }).click(); await version.getByText('Esta alteração afetará as novas transcrições.', { exact: true }).waitFor();
      await version.getByRole('button', { name: 'Cancelar', exact: true }).click(); assert.equal((await prompts.get('transcription.base')).version, 1);
      await version.getByRole('button', { name: 'Ativar versão', exact: true }).click(); await version.getByRole('button', { name: 'Ativar', exact: true }).click();
      await ai.getByText(/Versão ativa: v3/).waitFor(); assert.equal((await profiles.get(a.id)).speechNotes, 'Perfil via navegador.');
      assert.equal(await ai.locator('script').count(), 0);
    } finally { await browser.close(); }
  });
});
