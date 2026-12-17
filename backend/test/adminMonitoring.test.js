import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createTranscriptionLogStore } from '../src/services/transcriptionLogStore.js';
import { resolveExamMetadata } from '../src/config/examCatalog.js';
import { prepareClinicalDictation } from '../src/services/clinicalPipeline.js';

test('admin: registros antigos, IA, fallback, comandos, volume, etapas e erros', { timeout: 30000 }, async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage(); const exceptions = [];
  page.on('pageerror', e => exceptions.push(e.message));
  const store = createTranscriptionLogStore(); const { id } = store.begin({ patient: { patientName: 'Paciente de teste' }, exam: { name: 'Abdome' } });
  store.serverAudio(id, { recordingId: id, patient: { name: 'Nome canônico' }, exam: { name: 'Abdome' } });
  store.addTranscript(id, { clinicalFilter: { mode: 'ai' }, filterDetails: { segments: [{ text: 'Rim direito.', includeInReport: true, reason: 'report' }, { text: 'Vamos lá.', includeInReport: false, reason: 'conversation' }] },
    measurements: [{ structure: 'rim_direito', values: [11,4.3,4.8], axes: { longitudinal: 11, anteroposterior: 4.3, transverse: 4.8 }, unit: 'cm', volume: 118.7, volumeUnit: 'cm³' }, { structure: 'lobo_direito_tireoide', values: [4.5,3.2,1], unit: 'cm' }],
    systemCommands: [{ id: 'calculate-volume', label: 'Calcular volume', detectedText: 'Calcular o volume', action: 'calculate_volume', executed: true }],
    finalText: 'Texto processado para revisão.',
    commands: [{ id: 'teste', label: 'Siliconoma', alias: 'siliconeoma', detectedText: 'siliconeoma', replacement: 'Substituição de teste', negated: false, execute: true }] });
  let logs = store.list(); logs[0].processing = { attemptCount: 2, checkpoints: [{ stage: 'capture', status: 'success' }, { stage: 'storage', status: 'success' }, { stage: 'audio_validation', status: 'success' }, { stage: 'transcription', status: 'failed', code: 'BACKEND_502' }] };
  logs[0].error = { code: 'BACKEND_502', stage: 'transcription', technical: { httpStatus: 502 } };
  await page.route('http://admin.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/auth/me') return route.fulfill({ json: { success: true, data: { user: { name: 'Admin', role: 'ADMIN' } } } });
    if (path === '/admin/transcription-logs') return route.fulfill({ json: { success: true, data: { logs } } });
    if (path === '/admin/dashboard') return route.fulfill({ json: { success: true, data: { transcriptions: 1, errors: 0, doctors: 1, users: 1, recordings: 1, bytes: 1000 } } });
    if (path === '/app') return route.fulfill({ contentType: 'text/html', body: await readFile(new URL('../public/admin.html', import.meta.url)) });
    const file = { '/app/transcriptions': 'admin.html', '/admin/app.js': 'app.js', '/admin/ui.js': 'ui.js', '/admin/pages.js': 'pages.js', '/admin/bi.js': 'bi.js', '/admin/transcriptionDetails.js': 'transcriptionDetails.js', '/admin/ai.js': 'ai.js', '/admin/commandCatalog.js': 'commandCatalog.generated.js', '/admin/audio.js': 'audio.js', '/admin/errorMessages.js': 'errorMessages.js', '/admin/styles.css': 'admin.css' }[path];
    if (!file) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html', body: await readFile(new URL(`../public/${file}`, import.meta.url)) });
  });
  await page.goto('http://admin.test/app');
  await page.getByRole('cell', { name: 'Nome canônico', exact: true }).waitFor();
  await page.goto('http://admin.test/app/transcriptions');
  await page.getByRole('cell', { name: 'Nome canônico', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Detalhes' }).click();
  const panel = page.locator('.detail-panel');
  await panel.getByRole('heading', { name: 'Nome canônico', exact: true }).waitFor();
  let text = await panel.textContent();
  for (const expected of ['IA (ai)', 'INCLUÍDO', 'IGNORADO', 'Rim direito.', 'Vamos lá.', 'siliconeoma', 'Substituição de teste', '118,7', 'contexto, unidade ou dimensões não elegíveis', 'Comandos do sistema', 'Calcular volume', 'Expressão detectada: "Calcular o volume"', 'Ação: calculate_volume', 'Executado: Sim', 'Longitudinal: 11', 'Ântero-posterior: 4,3', 'Transversal: 4,8', 'BACKEND_502', '502']) assert.ok(text.includes(expected), expected);
  assert.equal(await panel.getByText('Texto final preparado', { exact: true }).count(), 1);
  assert.equal(await panel.getByText('Texto final inserido no Eden', { exact: true }).count(), 0);
  logs[0].insertion = { success: true, insertedAt: new Date().toISOString() };
  await page.reload();
  await page.getByRole('button', { name: 'Detalhes' }).click();
  await panel.getByText('Texto final inserido no Eden', { exact: true }).waitFor();
  const steps = await panel.locator('ol').first().textContent();
  assert.ok(steps.indexOf('Áudio capturado') < steps.indexOf('Áudio persistido'));
  assert.ok(steps.indexOf('Validação do áudio') < steps.indexOf('Transcrição'));
  logs[0].clinicalFilter = { mode: 'deterministic_fallback', fallbackReason: 'AI_CLASSIFIER_TIMEOUT' };
  await page.reload();
  await page.getByRole('button', { name: 'Detalhes' }).click();
  await page.getByText('Motivo: AI_CLASSIFIER_TIMEOUT', { exact: true }).waitFor();
  assert.ok((await panel.textContent()).includes('deterministic_fallback'));
  logs = [{ id: 'legacy', timestamp: new Date().toISOString(), patient: { name: 'Registro antigo' }, status: 'success' }];
  await page.reload();
  await page.getByRole('button', { name: 'Detalhes' }).click();
  await panel.getByRole('heading', { name: 'Registro antigo' }).waitFor();
  assert.ok((await panel.textContent()).includes('Não disponível'));

  const originalText = 'Útero 8,1 por 4,6 por 6,0. Endométrio com espessura de 8 milímetros. Ovário direito 2,9 por 2,0 por 2,4, volume 7,3 cm³.';
  const transvaginal = store.begin({ exam: { name: 'Transvaginal', contextId: 'transvaginal' } });
  const result = prepareClinicalDictation(originalText, { examContextId: 'transvaginal' }, { info() {}, warn() {} });
  store.addTranscript(transvaginal.id, { ...result, originalText, finalText: result.text });
  const identity = { patientId: 'patient-admin-test', studyId: 'study-admin-test' };
  store.metadata(transvaginal.id, {
    examSnapshot: { identity, examName: 'Transvaginal', clinical: { procedureCode: 'TV-TEST' }, source: 'structured_dom' },
    processing: { identityCurrent: { identity, examName: 'US Transvaginal', source: 'pacs_study' },
      identityResult: { status: 'MATCH', reason: 'STRUCTURED_IDENTITY_MATCH' },
      identityEvents: [{ code: 'EXAM_IDENTITY_MATCH', status: 'MATCH' }] },
  });
  logs = store.list().filter(log => log.id === transvaginal.id);
  await page.reload();
  await page.getByRole('button', { name: 'Detalhes' }).click();
  for (const expected of ['Útero', 'Volume: 116,92 cm³', 'Origem: Calculado', 'Endométrio', '8 mm',
    'Volume: Não aplicável', 'Ovário direito', 'Volume: 7,3 cm³', 'Origem: Informado pelo médico']) {
    await panel.getByText(expected, { exact: true }).waitFor();
  }
  await panel.getByText('Eventos de medidas', { exact: true }).click();
  assert.match(await panel.textContent(), /VOLUME_CALCULATION_SKIPPED_ALREADY_PROVIDED/);
  for (const expected of ['Identidade original', 'Identidade atual', 'US Transvaginal', 'TV-TEST', 'MATCH', 'STRUCTURED_IDENTITY_MATCH']) {
    await panel.getByText(expected, { exact: true }).waitFor();
  }
  const combined = store.begin({ exam: resolveExamMetadata('Mamaria com axilas') });
  logs = store.list().filter(log => log.id === combined.id);
  await page.reload();
  await page.getByRole('button', { name: 'Detalhes' }).click();
  await panel.getByText('Mama + Axilas · Automático', { exact: true }).waitFor();
  assert.deepEqual(exceptions, []);
});
