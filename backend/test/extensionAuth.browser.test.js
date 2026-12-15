import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('FASE 3: extensão instalada, login, UI e áudio após expiração/reload/offline', { timeout: 120000 }, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'eden-auth-ui-'));
  const extension = fileURLToPath(new URL('../../extension', import.meta.url));
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  t.after(async () => { await context.close(); await rm(profile, { recursive: true, force: true }); });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionOrigin = worker.url().split('/').slice(0, 3).join('/');
  const user = { id: 'test-doctor', login: 'maria', name: 'Dra. Maria Silva', role: 'DOCTOR' };
  const token = 'q'.repeat(43);
  let backendUser = user;
  let revoked = false, offline = false, expireUpload = false, meCalls = 0, uploads = 0, holdMe;
  const logs = [];
  context.on('console', msg => logs.push(msg.text()));
  await context.route('https://pacs.evacenter.com/**', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><body><div class="tiptap ProseMirror" contenteditable="true" style="width:650px;min-height:500px"></div></body>' }));
  await context.route('http://10.33.0.7/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (offline) return route.abort();
    if (path === '/auth/login') {
      if (req.postDataJSON().password !== 'correct-password') return route.fulfill({ status: 401, json: { error: { code: 'AUTH_INVALID_CREDENTIALS' } } });
      revoked = false;
      return route.fulfill({ json: { success: true, data: { token, user: backendUser, session: { expiresAt: '2030-01-01' } } } });
    }
    if (path === '/auth/me') { meCalls++; if (holdMe) await holdMe; }
    if (path === '/auth/logout') { revoked = true; return route.fulfill({ json: { success: true } }); }
    assert.equal(req.headers().authorization, `Bearer ${token}`);
    if (revoked || path === '/transcribe' && expireUpload) return route.fulfill({ status: 401, json: { error: { code: 'AUTH_SESSION_EXPIRED' } } });
    if (path === '/medical-commands') return route.fulfill({ json: { success: true, data: { source: 'database', doctorUserId: backendUser.id, commands: [{ id: `command-${backendUser.id}`, doctorUserId: backendUser.id, label: 'Cisto simples', exams: ['mama'], aliases: ['cisto simples'], replacement: backendUser.id === user.id ? 'FRASE A' : 'FRASE B', active: true }] } } });
    if (path === '/auth/me') return route.fulfill({ json: { success: true, data: { user: backendUser } } });
    if (path === '/transcribe') {
      uploads++;
      assert.ok(req.postDataBuffer().includes(Buffer.from('saved-audio')));
      return route.fulfill({ json: { success: true, originalText: 'Texto', text: 'Texto', pipelineVersion: 5, medicalCommands: [] } });
    }
    return route.fulfill({ json: { success: true } });
  });
  const page = await context.newPage(); page.setDefaultTimeout(8000);
  let session, world;
  async function connectWorld() {
    session = await context.newCDPSession(page);
    const worlds = []; session.on('Runtime.executionContextCreated', ({ context }) => worlds.push(context));
    await session.send('Runtime.enable');
    world = worlds.find(ctx => ctx.origin === extensionOrigin && ctx.auxData?.type === 'isolated');
    assert.ok(world);
  }
  async function execute(expression) {
    const result = await session.send('Runtime.evaluate', { expression, contextId: world.id, awaitPromise: true, returnByValue: true });
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async function login(password = 'correct-password') {
    await page.locator('.ev-login').fill('maria');
    await page.locator('.ev-password').fill(password);
    await page.locator('.ev-password').press('Enter');
  }
  await page.goto('https://pacs.evacenter.com/test');
  await page.locator('.ev-login-form').waitFor({ state: 'visible' });
  await connectWorld();
  await t.test('não autenticado mostra login; erro amigável e senha apagada', async () => {
    assert.equal(await page.locator('.ev-tabs').isVisible(), false);
    await login('wrong');
    await page.getByText('Login ou senha inválidos.', { exact: true }).waitFor();
    assert.equal(await page.locator('.ev-password').inputValue(), '');
    assert.equal(await execute('EdenVoice.PersonalCommands.snapshot()'), null);
    assert.equal(await worker.evaluate(async () => !!(await chrome.storage.local.get('edenVoiceSession')).edenVoiceSession), false);
  });
  await t.test('login DOCTOR mostra ditado e nome; segredo restrito ao worker', async () => {
    await login();
    await page.getByText(user.name, { exact: true }).waitFor();
    assert.equal(await page.locator('.ev-tabs').isVisible(), true);
    assert.equal(await page.locator('.ev-password').inputValue(), '');
    assert.ok(!(await page.content()).includes(token));
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.equal(await execute(`(async () => { try { const data = await chrome.storage.local.get('edenVoiceSession'); return !!data.edenVoiceSession; } catch { return false; } })()`), false);
  });
  await t.test('reload mostra loading antes de validar e restaura sessão uma vez', async () => {
    let release; holdMe = new Promise(resolve => { release = resolve; });
    const before = meCalls;
    await page.reload();
    await page.getByText('Carregando Eden Voice...', { exact: true }).waitFor();
    assert.equal(await page.locator('.ev-tabs').isVisible(), false);
    release(); holdMe = null;
    await page.getByText(user.name, { exact: true }).waitFor();
    await connectWorld();
    assert.equal(meCalls - before, 1);
    assert.equal(await page.locator('.ev-password').inputValue(), '');
  });
  let id;
  async function setupPipeline() {
    await execute(`(() => {
      EdenVoice.CONFIG = { ...EdenVoice.CONFIG, AUTO_SUBMIT: false };
      EdenVoice.captureContext = () => ({}); EdenVoice.contextIsCurrent = () => true;
      EdenVoice.getExamSnapshot = () => ({ identity: { patientId: 'patient-auth', studyId: 'study-auth' }, examName: 'Abdome' });
      EdenVoice.captureExamSnapshot = async () => EdenVoice.getExamSnapshot();
      EdenVoice.insertTextIntoEden = async () => {};
    })()`);
  }
  await setupPipeline();
  await t.test('401 depois da captura preserva Blob, metadata e recordingId', async () => {
    id = await execute(`(async () => {
      const id = crypto.randomUUID(), now = new Date().toISOString();
      await EdenVoice.AudioStore.saveRecording({ id, ownerUserId: 'test-doctor', createdAt: now, updatedAt: now, status: 'pending',
        patient: { name: 'Paciente' }, exam: { name: 'Abdome' }, examSnapshot: EdenVoice.getExamSnapshot(), recording: { startedAt: now, finishedAt: now },
        audio: { blob: new Blob(['saved-audio'], { type: 'audio/webm' }), diagnostics: { valid: true }, durationSeconds: 120 },
        processing: {}, transcription: {}, insertion: {} }); return id;
    })()`);
    expireUpload = true;
    const row = await execute(`EdenVoice.RecordingProcessor.processRecording(${JSON.stringify(id)})`);
    assert.equal(row.status, 'auth_required');
    assert.equal(row.processing.lastError.stage, 'authentication');
    await page.locator('.ev-login-form').waitFor({ state: 'visible' });
    await page.getByText('Seu áudio foi preservado. Entre novamente para continuar o processamento.', { exact: true }).waitFor();
    const saved = await worker.evaluate(async id => { const row = await EdenVoice.AudioStore.getRecording(id); return { id: row.id, audio: await row.audio.blob.text(), patient: row.patient.name }; }, id);
    assert.deepEqual(saved, { id, audio: 'saved-audio', patient: 'Paciente' });
  });
  await t.test('reload + novo login: ação explícita usa o mesmo ID e não duplica', async () => {
    expireUpload = false;
    await page.reload();
    await page.locator('.ev-login-form').waitFor({ state: 'visible' });
    await login();
    await page.getByText(user.name, { exact: true }).waitFor();
    await connectWorld(); await setupPipeline();
    assert.equal(uploads, 0, 'auth_required não é reprocessado automaticamente');
    await page.getByRole('tab', { name: 'Histórico', exact: true }).click();
    await page.getByRole('button', { name: 'Processar gravação pendente', exact: true }).click();
    await page.getByText('Processado', { exact: true }).waitFor();
    const result = await worker.evaluate(async id => { const rows = await EdenVoice.AudioStore.getRecentRecordings(); return { count: rows.length, id: rows[0].id, status: rows[0].status }; }, id);
    assert.deepEqual(result, { count: 1, id, status: 'success' });
    assert.equal(uploads, 1);
  });
  await t.test('offline mantém sessão; áudio pending; online valida antes de processar', async () => {
    offline = true;
    assert.equal((await execute('EdenVoice.Auth.validateSession()')).state, 'offline');
    const pending = await execute(`(async () => {
      const id = crypto.randomUUID(), now = new Date().toISOString();
      await EdenVoice.AudioStore.saveRecording({ id, ownerUserId: 'test-doctor', createdAt: now, updatedAt: now, status: 'pending', patient: { name: 'Paciente' }, exam: { name: 'Abdome' }, examSnapshot: EdenVoice.getExamSnapshot(), recording: { startedAt: now, finishedAt: now },
        audio: { blob: new Blob(['saved-audio'], { type: 'audio/webm' }), diagnostics: { valid: true } }, processing: {}, transcription: {}, insertion: {} });
      return EdenVoice.RecordingProcessor.processRecording(id);
    })()`);
    assert.equal(pending.status, 'pending');
    assert.ok(await worker.evaluate(async () => !!(await chrome.storage.local.get('edenVoiceSession')).edenVoiceSession));
    offline = false;
    assert.equal((await execute('EdenVoice.Auth.validateSession()')).state, 'authenticated');
    const result = await execute(`EdenVoice.RecordingProcessor.processRecording(${JSON.stringify(pending.id)})`);
    assert.equal(result.status, 'success', JSON.stringify(result.processing));
  });
  await t.test('online + sessão revogada solicita login; logout limpa sessão', async () => {
    revoked = true;
    assert.equal((await execute('EdenVoice.Auth.validateSession()')).state, 'unauthenticated');
    await page.locator('.ev-login-form').waitFor({ state: 'visible' });
    await login(); await page.getByText(user.name, { exact: true }).waitFor();
    assert.equal(await execute(`(async () => { const medicalCommands = await EdenVoice.PersonalCommands.load(); return EdenVoice.processMedicalCommands('cisto simples', {}, console, { examName: 'mama', medicalCommands }); })()`), 'FRASE A');
    await page.getByRole('button', { name: 'Sair', exact: true }).click();
    await page.locator('.ev-login-form').waitFor({ state: 'visible' });
    assert.equal(await execute('EdenVoice.PersonalCommands.snapshot()'), null);
    assert.equal(await worker.evaluate(async () => !!(await chrome.storage.local.get('edenVoiceSession')).edenVoiceSession), false);
    assert.ok(!logs.some(line => line.includes(token) || line.includes('correct-password')));
  });
  await t.test('trocar de conta não expõe gravações do médico anterior', async () => {
    backendUser = { ...user, id: 'other-doctor', name: 'Dra. Outra' };
    await login();
    await page.getByText(backendUser.name, { exact: true }).waitFor();
    assert.equal(await execute(`(async () => { const medicalCommands = await EdenVoice.PersonalCommands.load(); return EdenVoice.processMedicalCommands('cisto simples', {}, console, { examName: 'mama', medicalCommands }); })()`), 'FRASE B');
    assert.ok(!(await execute('JSON.stringify(EdenVoice.PersonalCommands.snapshot())')).includes('FRASE A'));
    assert.deepEqual(await execute('EdenVoice.AudioStore.getRecentRecordings()'), []);
    assert.equal(await execute(`(async () => { try { await EdenVoice.AudioStore.getRecording(${JSON.stringify(id)}); return true; } catch { return false; } })()`), false);
    assert.equal(await execute(`(async () => { try { await EdenVoice.AudioStore.updateRecording(${JSON.stringify(id)}, { status: 'pending' }); return true; } catch { return false; } })()`), false);
    assert.equal(await worker.evaluate(async () => (await EdenVoice.AudioStore.getRecentRecordings()).length), 2, 'dados anteriores preservados');
  });

});
