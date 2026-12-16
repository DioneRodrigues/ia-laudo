import { createTranscriptionLogStore } from '../src/services/transcriptionLogStore.js';
import { getMedicalCommandCatalog } from '../src/services/commandProcessor.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { buildApp as realBuildApp } from '../src/app.js';
import { processMedicalCommands } from '../src/services/commandProcessor.js';

test('Chrome: TipTap real e fluxo de ditado com microfone simulado', { timeout: 180000 }, async (t) => {
  const bundle = await build({ entryPoints: [fileURLToPath(new URL('./fixtures/editor.js', import.meta.url))], bundle: true, write: false, format: 'iife' });
  const logo = await readFile(new URL('../../extension/assets/clinicadamama-logo.png', import.meta.url));
  const server = createServer((request, response) => {
    if (request.url === '/assets/clinicadamama-logo.png') { response.setHeader('Content-Type', 'image/png'); response.end(logo); return; }
    response.setHeader('Content-Type', request.url === '/editor.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/editor.js' ? bundle.outputFiles[0].text : '<!doctype html><html><body><div id="editor"></div><script src="/editor.js"></script></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const uploadsDir = await mkdtemp(join(tmpdir(), 'eden-browser-'));
  let transcript = 'Observa-se fígado de dimensões normais.';
  let commandFailure = false;
  const store = createTranscriptionLogStore();
  const app = await buildApp({ logger: false, uploadsDir, corsOrigin: origin, transcriptionLogStore: store,
    adminPassword: 'senha-administrativa-bem-forte',
    adminSessionSecret: 'segredo-de-sessao-com-mais-de-32-bytes',
    adminCookieSecure: false,
    processMedicalCommands: (...args) => {
      if (commandFailure) throw new Error('Falha simulada');
      return processMedicalCommands(...args);
    }, transcribeAudio: async (path) => {
    assert.ok((await readFile(path)).length > 0); return transcript;
  } });
  const api = await app.listen({ port: 0, host: '127.0.0.1' });
  t.after(async () => { await app.close(); await rm(uploadsDir, { recursive: true, force: true }); });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const script = (name) => page.addScriptTag({ path: fileURLToPath(new URL(`../../extension/content/${name}.js`, import.meta.url)) });
  const prepare = async (controller = false) => {
    await page.goto(origin);
    await page.waitForFunction(() => window.testEditor);
    await script('config');
    await page.evaluate(commands => { EdenVoice.PersonalCommands = { load: async () => commands }; }, getMedicalCommandCatalog());
    await page.addScriptTag({ path: fileURLToPath(new URL('../../extension/utils/errorMessages.js', import.meta.url)) });
    await page.addScriptTag({ path: fileURLToPath(new URL('../../extension/services/audioDiagnostics.js', import.meta.url)) });
    await page.evaluate((api) => { EdenVoice.CONFIG = { ...EdenVoice.CONFIG, API_BASE_URL: api, AUTO_SUBMIT: false }; }, api);
    await page.addScriptTag({ path: fileURLToPath(new URL('../../extension/storage/audioStore.js', import.meta.url)) });
    await page.evaluate(async () => { for (const row of await EdenVoice.AudioStore.getRecentRecordings()) await EdenVoice.AudioStore.deleteRecording(row.id); });
    await page.addScriptTag({ path: fileURLToPath(new URL('../../extension/background/apiBridge.js', import.meta.url)) });
    await page.evaluate(() => {
      const local = {};
      const user = { id: 'test-doctor', name: 'Dra. Teste', role: 'DOCTOR' };
      EdenVoice.Auth = { getState: () => ({ state: 'authenticated', user }), getCurrentUser: () => user, canAccess: () => true, canUseDictation: () => true, initialize: async () => {}, validateSession: async () => ({ state: 'authenticated', user }) };
      let logs = [];
      const sendMessage = async message => {
        if (message.type !== 'eden-voice:logs') return window.testApiBridge.handle(message, { id: extensionId });
        if (message.action === 'getLogs') return logs;
        if (message.action === 'clearLogs') { logs = []; return; }
        logs = [message.log, ...logs.filter(row => row.id !== message.log.id)].slice(0, 100); return message.log;
      };
      const extensionId = 'abcdefghijklmnopabcdefghijklmnop';
      window.testApiBridge = EdenVoiceApiBridge.createHandler({ apiBaseUrl: EdenVoice.CONFIG.API_BASE_URL,
        extensionId, getRecording: EdenVoice.AudioStore.getRecording, fetchImpl: window.fetch.bind(window) });
      EdenVoice.AudioBroker = { call: (_method, message) => testApiBridge.handle(message, { id: extensionId }) };
      window.chrome = {
        runtime: { getURL: (path) => `${location.origin}/${path}`, sendMessage },
        storage: { local: {
          get: async (key) => ({ [key]: local[key] || [] }),
          set: async (values) => Object.assign(local, values),
        } },
      };
    });
    await script('logConfig');
    await page.addScriptTag({ path: fileURLToPath(new URL('../../extension/utils/logger.js', import.meta.url)) });
    await page.addScriptTag({ path: fileURLToPath(new URL('../../extension/storage/logStore.js', import.meta.url)) });
    await script('patientContext');
    await script('monitoring');
    await script('medicalCommandCatalog');
    await script('apiClient');
    await script('edenEditor');
    await page.addScriptTag({ path: fileURLToPath(new URL('../../extension/services/commandProcessor.generated.js', import.meta.url)) });
    await page.addScriptTag({ path: fileURLToPath(new URL('../../extension/services/recordingProcessor.js', import.meta.url)) });
    if (controller) {
      await page.evaluate(() => {
        const header = document.createElement('div');
        header.dataset.studyId = 'study-1';
        header.dataset.patientId = 'patient-1';
        header.dataset.testid = 'study-reason-trigger';
        document.body.append(header);
        const read = EdenVoice.getPatientContext; EdenVoice.getPatientContext = () => { const ctx = read(); return { ...ctx, patientName: ctx.patientName || 'Paciente não identificado', examName: ctx.examName || 'Exame de teste' }; }; });
      await page.evaluate(() => {
        const snapshot = EdenVoice.getExamSnapshot;
        EdenVoice.getExamSnapshot = verified => {
          const headers = document.querySelectorAll('[data-testid="study-reason-trigger"]');
          if (headers.length > 1) {
            const fallback = headers[0];
            headers[1].dataset.studyId ||= fallback.dataset.studyId;
            headers[1].dataset.patientId ||= fallback.dataset.patientId;
            fallback.remove();
          }
          return snapshot(verified);
        };
      });
      for (const name of ['recorder', 'edenControls', 'ui', 'content']) await script(name);
      await page.addStyleTag({ path: fileURLToPath(new URL('../../extension/styles/content.css', import.meta.url)) });
    }
  };
  const nativeControls = async ({ active = false, unknown = false, disabled = false, pauseFails = false } = {}) => {
    await page.evaluate((options) => {
      EdenVoice.CONFIG = { ...EdenVoice.CONFIG, AUTO_SUBMIT: true, EDEN_CONTROL_TIMEOUT_MS: 600 };
      window.nativeClicks = 0; window.submitClicks = 0; window.submittedText = '';
      const toggle = document.createElement('div');
      toggle.dataset.testid = 'toggle-eden-ai-dictation-button';
      toggle.tabIndex = 0;
      toggle.innerHTML = '<svg width="53" height="53"><circle cx="26" cy="26" r="20" /></svg><span></span>';
      toggle.querySelector('span').textContent = options.unknown ? 'Estado desconhecido' : options.active ? 'Escutando' : 'Escuta em pausa.';
      toggle.onclick = () => {
        nativeClicks++;
        if (!options.pauseFails) toggle.querySelector('span').textContent = toggle.textContent.includes('pausa') ? 'Escutando' : 'Escuta em pausa.';
      };
      const submit = document.createElement('button');
      submit.dataset.testid = 'execute-eden-ai-command-button';
      submit.textContent = 'Criar relatório'; submit.disabled = options.disabled;
      submit.onclick = () => { submitClicks++; submittedText = testEditor.getText(); testEditor.commands.clearContent(); };
      document.body.prepend(toggle, submit);
    }, { active, unknown, disabled, pauseFails });
  };
  await t.test('botão nativo inicia, finaliza, transcreve e envia uma única vez', async () => {
    await prepare(true); await nativeControls();
    await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    assert.equal(await page.evaluate(() => nativeClicks), 0);
    await page.waitForTimeout(650);
    await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
    await page.getByText('Comando enviado ao Eden', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => [nativeClicks, submitClicks, submittedText]), [0, 1, 'Observa-se fígado de dimensões normais.']);
    assert.equal(await page.evaluate(() => testEditor.getText()), '');
    assert.equal(store.list().length, 1);
  });
  await t.test('aba Meus comandos pesquisa e oferece edição do catálogo pessoal', async () => {
    await prepare(true);
    await page.evaluate(() => {
      const commands = [{ id: 'test-command', label: 'Cisto simples', category: 'Mama', examContextId: 'mama', aliases: ['cisto simples'], replacement: 'Texto pessoal @', active: true }];
      EdenVoice.PersonalCommands = { list: async () => commands, load: async () => commands, snapshot: () => ({ source: 'database' }), save: async () => {} };
    });
    await page.locator('#ev-tab-masks').click();
    const catalog = page.locator('#ev-view-masks');
    await catalog.getByRole('heading', { name: 'Meus comandos' }).waitFor();
    await catalog.locator('.ev-mask-card').first().waitFor();
    await page.evaluate(() => { window.open = url => { window.editedPhrasesUrl = url; }; });
    await catalog.getByRole('button', { name: 'Editar frases', exact: true }).click();
    assert.equal(await page.evaluate(() => new URL(window.editedPhrasesUrl).pathname), '/app/my/commands');
    assert.equal(await page.evaluate(() => new URL(window.editedPhrasesUrl).search), '');

    assert.equal(await catalog.locator('.ev-mask-card').count(), 1);
    await catalog.locator('summary').click();
    assert.equal((await catalog.innerText()).includes('Texto pessoal @'), true);
    await catalog.getByRole('button', { name: 'Editar', exact: true }).click();
    assert.equal(await catalog.getByLabel('Texto inserido').inputValue(), 'Texto pessoal @');
    await catalog.getByRole('button', { name: 'Cancelar' }).click();
    await catalog.getByRole('searchbox', { name: 'Buscar comandos' }).fill('termo inexistente');
    assert.equal(await catalog.locator('.ev-mask-card').count(), 0);
  });
  await t.test('contexto do paciente/exame e storage local limitado a 100 logs', async () => {
    await prepare();
    const parsed = await page.evaluate(() => {
      const block = document.createElement('section'); block.id = 'patient-info-minimize-tabs-section';
      const name = document.createElement('p'); name.textContent = 'Dionismar Rodrigues,';
      const info = document.createElement('p'); info.textContent = 'Masculino, 31 anos';
      block.append(name, info); document.body.append(block);
      const exam = document.createElement('div'); exam.dataset.testid = 'study-reason-trigger';
      const title = document.createElement('p'); title.textContent = 'Densitometria Ossea 1 segmento'; exam.append(title); document.body.append(exam);
      return EdenVoice.getPatientContext();
    });
    assert.deepEqual(parsed, { patientName: 'Dionismar Rodrigues', gender: 'Masculino', age: '31 anos', examName: 'Densitometria Ossea 1 segmento', patientInfoRaw: null });
    assert.equal(await page.evaluate(() => EdenVoice.getPatientContext(document.createElement('div')).patientName), null);
    assert.equal(await page.evaluate(() => EdenVoice.getPatientContext({ querySelector: () => null }).examName), null);
    const raw = await page.evaluate(() => {
      const block = document.querySelector('#patient-info-minimize-tabs-section p:nth-child(2)');
      block.textContent = 'Informação não padronizada';
      return EdenVoice.getPatientContext().patientInfoRaw;
    });
    assert.equal(raw, 'Informação não padronizada');
    const saved = await page.evaluate(async () => {
      for (let i = 0; i < 105; i++) await EdenVoice.LogStore.saveLog({ id: `log-${i}`, status: 'success' });
      const logs = await EdenVoice.LogStore.getLogs();
      return { length: logs.length, first: logs[0].id, last: logs.at(-1).id, byId: (await EdenVoice.LogStore.getLogById('log-104')).id };
    });
    assert.deepEqual(saved, { length: 100, first: 'log-104', last: 'log-5', byId: 'log-104' });
    await page.evaluate(() => EdenVoice.LogStore.clearLogs());
    assert.deepEqual(await page.evaluate(() => EdenVoice.LogStore.getLogs()), []);
  });
  await t.test('painel ocupa o editor, fecha para edição manual e reabre sem perder texto', async () => {
    await prepare(true);
    await page.evaluate(() => {
      document.querySelector('#editor').style.cssText = 'width:560px;max-width:100%;margin:70px auto';
      testEditor.commands.setContent('<p>Rascunho anterior.</p>');
    });
    await page.waitForTimeout(100);
    const editorBox = await page.locator('.tiptap').boundingBox();
    const panelBox = await page.locator('#eden-voice-transcriber-root').boundingBox();
    for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(editorBox[key] - panelBox[key]) < 2);
    assert.equal(await page.locator('.tiptap #eden-voice-transcriber-root').count(), 0);
    assert.equal(await page.locator('.ev-logo').evaluate((img) => img.complete && img.naturalWidth > 0), true);
    await mkdir(new URL('../../test-results/', import.meta.url), { recursive: true });
    await page.locator('#eden-voice-transcriber-root').screenshot({ path: fileURLToPath(new URL('../../test-results/mama-idle.png', import.meta.url)) });
    await page.getByRole('button', { name: 'Fechar painel' }).click();
    assert.equal(await page.locator('.ev-panel').isVisible(), false);
    assert.equal(await page.locator('.tiptap').getAttribute('data-eden-voice-covered'), null);
    await page.locator('.tiptap').fill('Edição manual.');
    await page.getByRole('button', { name: 'Abrir ditado da Mama' }).click();
    assert.equal(await page.locator('.ev-panel').isVisible(), true);
    assert.equal(await page.evaluate(() => testEditor.getText()), 'Edição manual.');
    await page.setViewportSize({ width: 360, height: 700 });
    await page.waitForTimeout(100);
    const narrow = await page.locator('#eden-voice-transcriber-root').boundingBox();
    assert.ok(narrow.x >= 0 && narrow.x + narrow.width <= 361);
    assert.equal(await page.locator('.ev-body').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    await page.locator('#eden-voice-transcriber-root').screenshot({ path: fileURLToPath(new URL('../../test-results/mama-mobile.png', import.meta.url)) });
    await page.setViewportSize({ width: 1280, height: 720 });
  });
  await t.test('indicador de gravação, movimento reduzido e fechar preservam o áudio', async () => {
    await prepare(true);
    await page.evaluate(() => {
      document.querySelector('#editor').style.cssText = 'width:560px;max-width:100%;margin:60px auto';
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (...args) => { window.testStream = await get(...args); return testStream; };
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    assert.equal(await page.locator('.ev-record-dot').evaluate((el) => getComputedStyle(el).animationName), 'ev-record-pulse');
    await page.waitForTimeout(650);
    await page.locator('#eden-voice-transcriber-root').screenshot({ path: fileURLToPath(new URL('../../test-results/mama-recording.png', import.meta.url)) });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.locator('.ev-record-dot').evaluate((el) => getComputedStyle(el).animationName), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.getByRole('button', { name: 'Fechar painel' }).click();
    await page.getByRole('button', { name: 'Abrir ditado da Mama' }).waitFor();
    assert.equal(await page.evaluate(() => testStream.getTracks().every((track) => track.readyState === 'ended')), true);
    await page.getByRole('button', { name: 'Abrir ditado da Mama' }).click();
    assert.equal(await page.locator('.ev-local-player').isVisible(), true);
    assert.equal(await page.getByRole('button', { name: 'Transcrever', exact: true }).isVisible(), true);
  });
  await t.test('fechar durante transcrição impede sobrescrever edição manual', async () => {
    await prepare(true);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route('**/transcribe', async (route) => {
      await gate;
      await route.fulfill({ json: { success: true, text: 'Resposta tardia.' } }).catch(() => {});
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.waitForTimeout(550);
    await page.getByRole('button', { name: 'Finalizar' }).click();
    await page.getByRole('button', { name: 'Transcrever', exact: true }).click();
    await page.getByRole('button', { name: 'Fechar painel' }).click();
    await page.locator('.tiptap').fill('Texto manual preservado.');
    release();
    await page.unrouteAll({ behavior: 'wait' });
    assert.equal(await page.evaluate(() => testEditor.getText()), 'Texto manual preservado.');
  });
  for (const processorFails of [false, true]) {
    await t.test(`comandos médicos antes de inserir/enviar; fallback=${processorFails}`, async () => {
      await prepare(true); await nativeControls();
      await page.evaluate(() => { const exam = document.createElement('div'); exam.dataset.testid = 'study-reason-trigger'; exam.textContent = 'Tireoide'; document.body.append(exam); });
      const original = 'Nódulo sólido. Chammas 3.';
      transcript = original;
      commandFailure = processorFails;
      try {
        await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
        await page.getByRole('button', { name: 'Finalizar' }).waitFor();
        await page.waitForTimeout(650);
        await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
        if (processorFails) {
          await page.getByRole('alert').filter({ hasText: 'Falha nos comandos médicos' }).waitFor();
          assert.equal(await page.evaluate(() => submitClicks), 0);
          await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
        }
        await page.getByText('Comando enviado ao Eden', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => submittedText), 'Nódulo sólido. , ao efeito Doppler observa-se predomínio da vascularização periférica sobre a central (Tipo III de Chammas).');
        assert.equal(await page.locator('.ev-medical-commands').isVisible(), true);
        if (!processorFails) {
          assert.equal(await page.locator('.ev-medical-commands').innerText(), '1 comando médico aplicado');
          assert.equal(await page.locator('.ev-command-list strong').innerText(), 'Tireoide - Chammas III');
          assert.equal(await page.locator('.ev-alias').innerText(), 'Reconhecido: “chammas 3”');
          assert.ok((await page.locator('.ev-command-list p').innerText()).includes('predomínio da vascularização periférica sobre a central'));
          await page.evaluate(() => { document.querySelector('#editor').style.cssText = 'width:560px;max-width:100%;margin:60px auto'; });
          await page.waitForTimeout(100);
          await page.locator('#eden-voice-transcriber-root').screenshot({ path: fileURLToPath(new URL('../../test-results/mama-commands.png', import.meta.url)) });
        }
        await page.getByRole('button', { name: 'Novo ditado' }).click();
        assert.equal(await page.locator('.ev-medical-commands').isVisible(), false);
      } finally { transcript = 'Observa-se fígado de dimensões normais.'; commandFailure = false; }
    });
  }
  await t.test('registra transcrição original, texto final, múltiplos comandos e destaque seguro', async () => {
    await prepare(true);
    const original = 'Chammas 1. Chammas 5. <img src=x onerror=alert(1)>.';
    transcript = original;
    await page.evaluate(() => {
      const block = document.createElement('section'); block.id = 'patient-info-minimize-tabs-section';
      const name = document.createElement('p'); name.textContent = 'Dionismar Rodrigues';
      const info = document.createElement('p'); info.textContent = 'Masculino, 31 anos'; block.append(name, info); document.body.append(block);
      const exam = document.createElement('div'); exam.dataset.testid = 'study-reason-trigger'; exam.textContent = 'Ultrassonografia da Tireoide'; document.body.append(exam);
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.waitForTimeout(550);
    await page.getByRole('button', { name: 'Finalizar' }).click();
    await page.getByRole('button', { name: 'Transcrever', exact: true }).click();
    await page.getByText('Texto inserido no Eden', { exact: true }).waitFor();
    const log = await page.evaluate(() => EdenVoice.LogStore.getLogs().then((logs) => logs[0]));
    assert.equal(log.status, 'success');
    assert.equal(log.patient.name, 'Dionismar Rodrigues');
    assert.equal(log.patient.gender, 'Masculino');
    assert.equal(log.patient.age, '31 anos');
    assert.equal(log.exam.name, 'Ultrassonografia da Tireoide');
    assert.equal(log.transcription.originalText, original);
    assert.equal(log.commands.length, 2);
    assert.ok(log.finalText.includes('Chammas V'));
    assert.equal(typeof log.timestamp, 'string');
    await page.getByRole('tab', { name: 'Histórico' }).click();
    await page.getByText('Detalhes', { exact: true }).click();
    assert.equal(await page.locator('.ev-log-original-text mark').count(), 2);
    assert.equal(await page.locator('.ev-log-original-text img').count(), 0);
    assert.equal(await page.locator('p.ev-log-original-text').innerText(), original.replace('Chammas 1', 'Chammas 1 → Tireoide - Chammas I').replace('Chammas 5', 'Chammas 5 → Tireoide - Chammas V'));
    assert.ok((await page.locator('p.ev-log-final-text').innerText()).includes('nódulo apenas com vascularização central'));
    await page.locator('#eden-voice-transcriber-root').screenshot({ path: fileURLToPath(new URL('../../test-results/history-detail.png', import.meta.url)) });
  });
  await t.test('pausa e retoma o mesmo áudio, congela cronômetro e finaliza pausado', async () => {
    await prepare(true);
    await page.evaluate(() => {
      const Original = EdenVoice.AudioRecorder;
      EdenVoice.AudioRecorder = class extends Original {
        constructor(...args) { super(...args); window.pauseTestRecorder = this; }
      };
    });
    transcript = 'Observa-se rim direito de dimensões normais.';
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Pausar captura' }).waitFor();
    await page.waitForTimeout(650);
    await page.getByRole('button', { name: 'Pausar captura' }).click();
    assert.equal(await page.evaluate(() => pauseTestRecorder.recorder.state), 'paused');
    const elapsed = await page.evaluate(() => pauseTestRecorder.durationSeconds());
    const timer = await page.locator('.ev-timer').innerText();
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => pauseTestRecorder.durationSeconds()), elapsed);
    assert.equal(await page.locator('.ev-timer').innerText(), timer);
    await page.evaluate(() => { window.originalMediaRecorder = pauseTestRecorder.recorder; });
    await page.getByRole('button', { name: 'Retomar captura' }).click();
    assert.equal(await page.evaluate(() => pauseTestRecorder.recorder === originalMediaRecorder && originalMediaRecorder.state === 'recording'), true);
    await page.waitForTimeout(650);
    await page.getByRole('button', { name: 'Pausar captura' }).click();
    assert.ok(await page.evaluate(() => pauseTestRecorder.durationSeconds()) > elapsed);
    const capturedSeconds = await page.evaluate(() => pauseTestRecorder.durationSeconds());
    await page.getByRole('button', { name: 'Finalizar', exact: true }).click();
    await page.getByRole('button', { name: 'Transcrever', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => pauseTestRecorder.stream), null);
    assert.ok(await page.evaluate(async () => (await pauseTestRecorder.finished).size) > 0);
    await page.getByRole('button', { name: 'Transcrever', exact: true }).click();
    await page.getByText('Texto inserido no Eden', { exact: true }).waitFor();
    const log = await page.evaluate(() => EdenVoice.LogStore.getLogs().then((logs) => logs[0]));
    assert.equal(log.audio.durationSeconds, capturedSeconds);
    assert.equal(log.finalText, transcript);
  });
  await t.test('fechar painel durante pausa finaliza e preserva áudio', async () => {
    await prepare(true);
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Pausar captura' }).waitFor();
    await page.waitForTimeout(650);
    await page.getByRole('button', { name: 'Pausar captura' }).click();
    await page.getByRole('button', { name: 'Fechar painel' }).click();
    await page.getByRole('button', { name: 'Abrir ditado da Mama' }).click();
    await page.getByRole('button', { name: 'Transcrever', exact: true }).waitFor();
    assert.equal(await page.locator('.ev-local-player').isVisible(), true);
  });
  await t.test('exame desconhecido preserva fala e mostra aviso no painel e histórico', async () => {
    await prepare(true);
    transcript = 'Cisto simples.';
    await page.evaluate(() => {
      const exam = document.createElement('div'); exam.dataset.testid = 'study-reason-trigger';
      exam.textContent = 'US XYZ 123'; document.body.append(exam);
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.waitForTimeout(550);
    await page.getByRole('button', { name: 'Finalizar' }).click();
    await page.getByRole('button', { name: 'Transcrever', exact: true }).click();
    await page.getByText('Texto inserido no Eden', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => testEditor.getText()), transcript);
    assert.match(await page.locator('.ev-body .ev-exam-warning').innerText(), /US XYZ 123/);
    const log = await page.evaluate(() => EdenVoice.LogStore.getLogs().then((logs) => logs[0]));
    assert.equal(log.exam.contextId, null);
    assert.equal(log.exam.resolution, 'unresolved');
    assert.equal(log.commands.length, 0);
    await page.getByRole('tab', { name: 'Histórico' }).click();
    await page.locator('.ev-history-content .ev-exam-warning').waitFor();
    assert.match(await page.locator('.ev-history-content').innerText(), /Não identificado/);
  });
  await t.test('medida mamária incerta fica no histórico sem escrever no TipTap', async () => {
    await prepare(true);
    transcript = 'Quatro, poldões, as duas horas da mama direita.';
    await page.evaluate(() => {
      document.querySelector('[data-testid="study-reason-trigger"]').textContent = 'Mama';
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Finalizar' }).click();
    const before = await page.evaluate(() => testEditor.getText());
    await page.getByRole('button', { name: 'Transcrever', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Confira a medida no ditado' }).waitFor();
    assert.equal(await page.evaluate(() => testEditor.getText()), before);
    const log = await page.evaluate(() => EdenVoice.LogStore.getLogs().then(logs => logs[0]));
    assert.equal(log.error.code, 'MEASUREMENT_REVIEW_REQUIRED');
    assert.equal(log.transcription.originalText, transcript);
    assert.equal(log.finalText, transcript);
    assert.equal(log.filterDetails.segments[0].reason, 'uncertain_clinical');
    assert.deepEqual(log.measurements, []);
    assert.equal(log.insertion.success, false);
  });
  await t.test('troca do exame após gravar salva transcrição e bloqueia inserção', async () => {
    await prepare(true);
    await page.evaluate(() => {
      const exam = document.createElement('div'); exam.dataset.testid = 'study-reason-trigger';
      exam.textContent = 'Mama'; document.body.append(exam);
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.waitForTimeout(550);
    await page.getByRole('button', { name: 'Finalizar' }).click();
    const before = await page.evaluate(() => testEditor.getText());
    await page.evaluate(() => {
      const exam = document.querySelector('[data-testid="study-reason-trigger"]');
      exam.textContent = 'Transvaginal';
      exam.dataset.studyId = 'study-2';
    });
    await page.getByRole('button', { name: 'Transcrever', exact: true }).click();
    await page.getByRole('alert').waitFor();
    assert.equal(await page.evaluate(() => testEditor.getText()), before);
    const log = await page.evaluate(() => EdenVoice.LogStore.getLogs().then((logs) => logs[0]));
    assert.equal(log.status, 'error');
    assert.equal(log.exam.name, 'Mama');
    assert.equal(log.transcription.originalText, transcript);
    assert.equal(log.error.code, 'CONTEXT_MISMATCH');
    assert.deepEqual(log.error.technical, { reason: 'MISMATCH_EXAM', contextReason: 'MISMATCH_EXAM', contextCheck: 'AFTER_TRANSCRIPTION' });
  });
  await t.test('falha na inserção salva transcrição e erro com stage eden-editor', async () => {
    await prepare(true);
    transcript = 'Observa-se rim de dimensões normais.';
    await page.evaluate(() => { EdenVoice.insertTextIntoEden = async () => { throw new Error('Editor TipTap não encontrado'); }; });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.waitForTimeout(550);
    await page.getByRole('button', { name: 'Finalizar' }).click();
    await page.getByRole('button', { name: 'Transcrever', exact: true }).click();
    await page.getByRole('alert').waitFor();
    await page.waitForFunction(async () => (await EdenVoice.LogStore.getLogs()).length === 1);
    const log = await page.evaluate(() => EdenVoice.LogStore.getLogs().then((logs) => logs[0]));
    assert.equal(log.status, 'error');
    assert.equal(log.error.stage, 'eden-editor');
    assert.equal(log.transcription.originalText, transcript);
    assert.equal(log.finalText, transcript);
    transcript = 'Observa-se fígado de dimensões normais.';
  });
  await t.test('logger aplica timestamp local e evita texto clínico integral por padrão', async () => {
    await prepare();
    await page.evaluate(() => {
      window.capturedLogs = [];
      for (const level of ['info', 'warn', 'error']) console[level] = (...args) => capturedLogs.push([level, ...args]);
      EdenVoice.Logger.info('Transcrição recebida: 42 caracteres');
      EdenVoice.Logger.text('Texto', 'paciente e conteúdo clínico privado');
    });
    const output = await page.evaluate(() => capturedLogs);
    assert.match(output[0][1], /^\[\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}\] \[Eden Voice\]/);
    assert.ok(!JSON.stringify(output).includes('conteúdo clínico privado'));
  });
  await t.test('pausa nativa é confirmada antes de abrir o microfone', async () => {
    await prepare(true); await nativeControls({ active: true });
    await page.evaluate(() => {
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (...args) => {
        window.pausedBeforeMicrophone = document.querySelector('[data-testid="toggle-eden-ai-dictation-button"]').textContent.includes('pausa');
        return get(...args);
      };
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    assert.deepEqual(await page.evaluate(() => [nativeClicks, pausedBeforeMicrophone]), [1, true]);
  });
  await t.test('reativação durante permissão do microfone é pausada imediatamente', async () => {
    await prepare(true); await nativeControls();
    await page.evaluate(() => {
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (...args) => {
        document.querySelector('[data-testid="toggle-eden-ai-dictation-button"] span').textContent = 'Escutando';
        await new Promise((resolve) => setTimeout(resolve, 100));
        window.pausedDuringPermission = document.querySelector('[data-testid="toggle-eden-ai-dictation-button"] span').textContent.includes('pausa');
        return get(...args);
      };
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    assert.deepEqual(await page.evaluate(() => [nativeClicks, pausedDuringPermission]), [1, true]);
  });
  await t.test('vigia reativações e remontagens sem repetir clique durante pausa pendente', async () => {
    await prepare(true); await nativeControls();
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.evaluate(() => {
      const button = document.querySelector('[data-testid="toggle-eden-ai-dictation-button"]');
      button.onclick = () => {
        nativeClicks++;
        setTimeout(() => button.setAttribute('aria-pressed', 'false'), 150);
      };
      // O rótulo antigo ainda diz pausado; aria-pressed informa a reativação.
      button.setAttribute('aria-pressed', 'true');
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="toggle-eden-ai-dictation-button"]').getAttribute('aria-pressed') === 'false');
    assert.equal(await page.evaluate(() => nativeClicks), 1);
    await page.evaluate(() => {
      const old = document.querySelector('[data-testid="toggle-eden-ai-dictation-button"]');
      const button = old.cloneNode(true);
      button.removeAttribute('aria-pressed');
      button.querySelector('span').textContent = 'Escutando';
      button.onclick = () => { nativeClicks++; button.querySelector('span').textContent = 'Escuta em pausa.'; };
      old.replaceWith(button);
    });
    await page.waitForFunction(() => nativeClicks === 2);
    assert.equal(await page.getByRole('button', { name: 'Finalizar' }).isVisible(), true);
    await page.waitForTimeout(550);
    await page.getByRole('button', { name: 'Finalizar' }).click();
    await page.getByRole('button', { name: 'Manter no histórico' }).click();
    await page.evaluate(() => {
      document.querySelector('[data-testid="toggle-eden-ai-dictation-button"] span').textContent = 'Escutando';
    });
    await page.waitForTimeout(350);
    await page.waitForFunction(() => nativeClicks === 3);
    assert.equal(await page.evaluate(() => nativeClicks), 3);
  });
  await t.test('proteção permanente pausa Eden antes de Novo ditado e sem abrir microfone', async () => {
    await prepare(true);
    await page.evaluate(() => {
      window.micRequests = 0;
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (...args) => { micRequests++; return get(...args); };
      testEditor.destroy();
      document.querySelector('#editor').replaceChildren();
    });
    await nativeControls({ active: true });
    await page.waitForFunction(() => nativeClicks === 1);
    assert.equal(await page.evaluate(() => micRequests), 0);
    await page.evaluate(() => {
      document.querySelector('[data-testid="toggle-eden-ai-dictation-button"] span').textContent = 'Escutando';
    });
    await page.waitForFunction(() => nativeClicks === 2);
    assert.equal(await page.evaluate(() => micRequests), 0);
  });
  await t.test('se Eden recusar pausa durante gravação, finaliza e preserva áudio', async () => {
    await prepare(true); await nativeControls({ pauseFails: true });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.evaluate(() => {
      document.querySelector('[data-testid="toggle-eden-ai-dictation-button"] span').textContent = 'Escutando';
    });
    await page.getByRole('alert').filter({ hasText: 'O Eden não confirmou a pausa' }).waitFor();
    assert.equal(await page.evaluate(() => nativeClicks), 1);
    assert.equal(await page.getByRole('button', { name: 'Transcrever', exact: true }).isVisible(), true);
    assert.equal(await page.locator('.ev-local-player').isVisible(), true);
    assert.ok(await page.locator('.ev-local-player').getAttribute('src'));
  });
  for (const options of [{ unknown: true }, { active: true, pauseFails: true }]) {
    await t.test(`não abre microfone sem pausa confirmada: ${JSON.stringify(options)}`, async () => {
      await prepare(true); await nativeControls(options);
      await page.evaluate(() => { window.micRequests = 0; navigator.mediaDevices.getUserMedia = async () => { micRequests++; throw new Error('Não deveria gravar'); }; });
      await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
      await page.getByRole('alert').filter({ hasText: /pausa/ }).waitFor();
      assert.equal(await page.evaluate(() => micRequests), 0);
    });
  }
  await t.test('envio espera botão habilitar e bloqueia clique manual durante processamento', async () => {
    await prepare(true); await nativeControls({ disabled: true });
    await page.evaluate(() => testEditor.commands.setContent('<p>Texto existente.</p>'));
    await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
    await page.getByText('Texto inserido. Enviando ao Eden…', { exact: true }).waitFor();
    await page.evaluate(() => {
      const button = document.querySelector('[data-testid="execute-eden-ai-command-button"]');
      button.disabled = false;
      button.click();
    });
    await page.getByText('Comando enviado ao Eden', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => [submitClicks, submittedText]), [1, 'Observa-se fígado de dimensões normais.']);
  });
  await t.test('botão indisponível preserva texto e não reenvia nem reinsere', async () => {
    await prepare(true); await nativeControls({ disabled: true });
    await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
    await page.getByRole('alert').filter({ hasText: 'Envie pelo Eden manualmente' }).waitFor();
    assert.equal(await page.evaluate(() => submitClicks), 0);
    assert.equal(await page.evaluate(() => testEditor.getText()), 'Observa-se fígado de dimensões normais.');
  });
  await t.test('mudança de rota sem prova de outra identidade cancela o envio pelo editor', async () => {
    await prepare(true); await nativeControls({ disabled: true });
    await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
    await page.getByText('Texto inserido. Enviando ao Eden…', { exact: true }).waitFor();
    await page.evaluate(() => {
      history.pushState({}, '', '/outro-exame');
      document.querySelector('[data-testid="execute-eden-ai-command-button"]').disabled = false;
    });
    await page.getByRole('alert').filter({ hasText: 'Não foi possível confirmar o editor do exame' }).waitFor();
    assert.equal(await page.evaluate(() => submitClicks), 0);
    const log = await page.evaluate(() => EdenVoice.LogStore.getLogs().then((logs) => logs[0]));
    assert.equal(log.error.code, 'EDITOR_CONTEXT_UNAVAILABLE');
    assert.equal(log.error.technical.contextReason, 'URL_CHANGED');
  });
  await t.test('falha ao inserir impede Criar relatório', async () => {
    await prepare(true); await nativeControls();
    await page.evaluate(() => { EdenVoice.insertTextIntoEden = async () => { throw new Error('Inserção recusada.'); }; });
    await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.locator('[data-testid="toggle-eden-ai-dictation-button"] svg').click();
    await page.getByRole('alert').filter({ hasText: 'Não foi possível inserir o texto no Eden' }).waitFor();
    assert.equal(await page.evaluate(() => submitClicks), 0);
  });
  await t.test('inserção modifica o estado interno e permite edição posterior', async () => {
    await prepare();
    await page.evaluate(() => EdenVoice.insertTextIntoEden('Primeiro texto.', EdenVoice.captureContext(), () => true));
    assert.equal(await page.evaluate(() => testEditor.getText()), 'Primeiro texto.');
    await page.evaluate(() => EdenVoice.insertTextIntoEden('Segundo texto.', EdenVoice.captureContext(), () => true));
    assert.equal(await page.evaluate(() => testEditor.getText()), 'Segundo texto.');
    await page.keyboard.type(' Continuacao.');
    assert.ok((await page.evaluate(() => testEditor.getText())).endsWith('Segundo texto. Continuacao.'));
  });
  await t.test('fallback paste atualiza o documento ProseMirror', async () => {
    await prepare();
    await page.evaluate(() => { document.execCommand = () => false; testEditor.commands.setContent('<p>Existente.</p>'); });
    const result = await page.evaluate(() => EdenVoice.insertTextIntoEden('Novo texto.', EdenVoice.captureContext(), () => true));
    assert.equal(result.method, 'ClipboardEvent(paste)');
    assert.equal(await page.evaluate(() => testEditor.getText()), 'Novo texto.');
  });
  await t.test('inserção parcial não é confundida com sucesso nem repetida', async () => {
    await prepare();
    await page.evaluate(() => {
      testEditor.commands.setContent('<p>Texto anterior.</p>');
      const exec = document.execCommand.bind(document);
      document.execCommand = (command, ...args) => command === 'insertLineBreak' ? false : exec(command, ...args);
    });
    await assert.rejects(page.evaluate(() => EdenVoice.insertTextIntoEden('Linha um.\nLinha dois.', EdenVoice.captureContext(), () => true)), /confirmar a inserção completa/);
    assert.equal(await page.evaluate(() => testEditor.getText().trim()), 'Linha um.');
  });
  await t.test('substituição por texto idêntico não duplica nem falha', async () => {
    await prepare();
    await page.evaluate(() => testEditor.commands.setContent('<p>Mesmo texto.</p>'));
    assert.equal((await page.evaluate(() => EdenVoice.insertTextIntoEden('Mesmo texto.', EdenVoice.captureContext(), () => true))).method, 'unchanged');
    assert.equal(await page.evaluate(() => testEditor.getText()), 'Mesmo texto.');
  });
  await t.test('ambos os métodos recusados preservam texto anterior', async () => {
    await prepare();
    await page.evaluate(() => {
      testEditor.commands.setContent('<p>Texto anterior.</p>');
      document.execCommand = () => false;
      document.querySelector('.tiptap').addEventListener('paste', (event) => event.stopImmediatePropagation(), true);
    });
    await assert.rejects(page.evaluate(() => EdenVoice.insertTextIntoEden('Novo texto.', EdenVoice.captureContext(), () => true)), /recusou a inserção/);
    assert.equal(await page.evaluate(() => testEditor.getText()), 'Texto anterior.');
  });
  await t.test('não interpreta HTML nem escolhe entre dois editores', async () => {
    await prepare();
    await page.evaluate(() => EdenVoice.insertTextIntoEden('<img src=x onerror=alert(1)>', EdenVoice.captureContext(), () => true));
    assert.equal(await page.locator('.tiptap img').count(), 0);
    assert.equal(await page.evaluate(() => testEditor.getText()), '<img src=x onerror=alert(1)>');
    await page.evaluate(() => document.body.append(document.querySelector('.tiptap').cloneNode(true)));
    await assert.rejects(page.evaluate(() => EdenVoice.insertTextIntoEden('Não inserir', EdenVoice.captureContext(), () => true)), /Mais de um editor/);
  });
  await t.test('grava, fecha tracks, reproduz, envia multipart e insere', async () => {
    await prepare(true);
    await page.evaluate(() => {
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (...args) => { window.testStream = await get(...args); return testStream; };
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(1200);
    await page.waitForTimeout(550);
    await page.getByRole('button', { name: 'Finalizar' }).click();
    await page.getByRole('button', { name: 'Transcrever', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => testStream.getTracks().every((track) => track.readyState === 'ended')), true);
    assert.match(await page.locator('.ev-local-player').getAttribute('src'), /storage\/player.html/);
    await page.getByRole('button', { name: 'Transcrever', exact: true }).click();
    await page.getByText('Texto inserido no Eden', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => testEditor.getText()), 'Observa-se fígado de dimensões normais.');
    assert.equal(await page.locator('#eden-voice-transcriber-root').count(), 1);
    assert.equal(await page.locator('.ev-local-player').getAttribute('src'), null);
    await page.getByRole('tab', { name: 'Histórico' }).click();
    await page.getByRole('button', { name: 'Ouvir áudio', exact: true }).click();
    assert.match(await page.locator('.ev-history-content iframe').getAttribute('src'), /storage\/player.html/);
    await page.evaluate(() => { document.querySelector('#editor').style.cssText = 'width:360px;max-width:100%;margin:24px auto'; });
    await page.waitForTimeout(100);
    await page.locator('#eden-voice-transcriber-root').screenshot({ path: fileURLToPath(new URL('../../test-results/history-player.png', import.meta.url)) });
  });
  await t.test('troca de rota durante requisição impede inserir', async () => {
    await prepare(true);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route('**/transcribe', async (route) => {
      await gate;
      await route.fulfill({ json: { success: true, text: 'Texto preparado.', pipelineVersion: 5 } }).catch(() => {});
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.waitForTimeout(550);
    await page.getByRole('button', { name: 'Finalizar' }).click();
    try {
      await Promise.all([
        page.waitForRequest('**/transcribe'),
        page.getByRole('button', { name: 'Transcrever', exact: true }).click(),
      ]);
      await page.evaluate(() => history.pushState({}, '', '/outro-exame'));
    } finally { release(); }
    await page.getByRole('alert').filter({ hasText: 'Não foi possível confirmar o editor do exame' }).waitFor();
    assert.equal(await page.evaluate(() => testEditor.getText()), '');
    await page.unrouteAll({ behavior: 'wait' });
  });
  await t.test('SPA: editor tardio, painel único e remontagem', async () => {
    await prepare();
    await page.evaluate(() => { window.savedEditor = document.querySelector('#editor'); savedEditor.remove(); });
    for (const name of ['recorder', 'edenControls', 'ui', 'content']) await script(name);
    assert.equal(await page.locator('#eden-voice-transcriber-root').count(), 0);
    await page.evaluate(() => document.body.append(savedEditor));
    await page.locator('#eden-voice-transcriber-root').waitFor();
    await page.evaluate(() => document.querySelector('#eden-voice-transcriber-root').remove());
    await page.locator('#eden-voice-transcriber-root').waitFor();
    await script('config');
    await page.evaluate(commands => { EdenVoice.PersonalCommands = { load: async () => commands }; }, getMedicalCommandCatalog());
    await page.addScriptTag({ path: fileURLToPath(new URL('../../extension/utils/errorMessages.js', import.meta.url)) });
    await page.addScriptTag({ path: fileURLToPath(new URL('../../extension/services/audioDiagnostics.js', import.meta.url)) });
    await script('content');
    assert.equal(await page.locator('#eden-voice-transcriber-root').count(), 1);
  });
  for (const [name, message] of [['NotAllowedError', 'Acesso ao microfone recusado'], ['NotFoundError', 'Nenhuma entrada de áudio encontrada']]) {
    await t.test(`microfone: ${name}`, async () => {
      await prepare(true);
      await page.evaluate((name) => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('teste', name); }; }, name);
      await page.getByRole('button', { name: 'Iniciar gravação' }).click();
      await page.getByRole('alert').filter({ hasText: message }).waitFor();
    });
  }
  await t.test('microfone liberado após permissão tardia em outra rota', async () => {
    await prepare(true);
    await page.evaluate(() => {
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => {
        window.grantMicrophone = async () => { window.lateStream = await get({ audio: true }); resolve(lateStream); };
      });
    });
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.evaluate(() => history.pushState({}, '', '/novo'));
    await page.getByRole('alert').filter({ hasText: 'A página ou o editor mudou' }).waitFor();
    await page.evaluate(() => grantMicrophone());
    await page.waitForFunction(() => lateStream.getTracks().every((track) => track.readyState === 'ended'));
  });
  for (const [label, response, expected] of [
    ['JSON inválido', { status: 200, contentType: 'text/html', body: '<html>erro</html>' }, 'Serviço de transcrição temporariamente indisponível'],
    ['gateway 502 sem JSON', { status: 502, contentType: 'text/html', body: '<html>Bad Gateway</html>' }, 'Serviço de transcrição temporariamente indisponível'],
    ['502 com upstream de fala vazia', { status: 502, json: { upstreamCode: 'TRANSCRIPTION_EMPTY' } }, 'Não foi possível reconhecer a fala'],
    ['texto ausente', { json: { success: true } }, 'Não foi possível reconhecer a fala'],
    ['erro HTTP', { status: 503, json: { success: false, error: 'Serviço indisponível.' } }, 'Serviço de transcrição temporariamente indisponível'],
  ]) await t.test(`resposta do backend: ${label}`, async () => {
    await prepare(true);
    await page.route('**/transcribe', (route) => route.fulfill(response));
    await page.getByRole('button', { name: 'Iniciar gravação' }).click();
    await page.getByRole('button', { name: 'Finalizar' }).waitFor();
    await page.waitForTimeout(650);
    await page.waitForTimeout(550);
    await page.getByRole('button', { name: 'Finalizar' }).click();
    await page.getByRole('button', { name: 'Transcrever', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: expected }).waitFor();
    assert.equal(await page.evaluate(() => testEditor.getText()), '');
    if (label === '502 com upstream de fala vazia') {
      await page.getByRole('link', { name: /Ouvir áudio/ }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Tentar novamente', exact: true }).count(), 0);
      const savedIds = await page.evaluate(async () => (await EdenVoice.AudioStore.getRecentRecordings()).map(row => row.id));
      await page.getByRole('button', { name: 'Gravar novamente', exact: true }).click();
      await page.getByRole('button', { name: 'Finalizar' }).waitFor();
      await page.waitForTimeout(1200);
      await page.getByRole('button', { name: 'Finalizar' }).click();
      await page.getByRole('button', { name: 'Transcrever', exact: true }).waitFor();
      const newIds = await page.evaluate(async () => (await EdenVoice.AudioStore.getRecentRecordings()).map(row => row.id));
      assert.equal(newIds.filter(id => !savedIds.includes(id)).length, 1);
    }
    await page.getByRole('button', { name: 'Manter no histórico' }).click();
    await page.getByRole('button', { name: 'Iniciar gravação' }).waitFor();
    await page.unrouteAll({ behavior: 'wait' });
  });
});

function buildApp(options = {}) { return realBuildApp({ classifyClinicalSegments: async () => { throw new Error('Offline test'); }, ...options }); }
