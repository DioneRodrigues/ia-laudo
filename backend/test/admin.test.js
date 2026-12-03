import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp as realBuildApp } from '../src/app.js';
import { createTranscriptionLogStore } from '../src/services/transcriptionLogStore.js';

function transcriptionRequest() {
  const boundary = 'eden-admin-test';
  const fields = [
    ['patientContext', JSON.stringify({ patientName: 'Paciente Teste', gender: 'Feminino', age: '42 anos', examName: 'Ultrassonografia da Tireoide' })],
    ['audioDurationSeconds', '47'], ['recordingStartedAt', '2026-10-05T09:00:00-03:00'],
    ['recordingFinishedAt', '2026-10-05T09:00:47-03:00'],
  ].map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`).join('');
  const prefix = `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="audio.webm"\r\nContent-Type: audio/webm\r\n\r\nfake-audio\r\n`;
  return { method: 'POST', url: '/transcribe', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: `${prefix}${fields}--${boundary}--\r\n` };
}

test('log store limita registros e requer token one-time para finalizar status', () => {
  const store = createTranscriptionLogStore({ maxEntries: 2 });
  const first = store.begin({ patient: { patientName: 'Paciente A' } });
  store.addTranscript(first.id, { originalText: 'Chammas três', finalText: 'Chammas III expandido', commands: [{ id: 'x', label: 'X', alias: 'Chammas três', detectedText: 'Chammas três', replacement: 'Chammas III expandido' }], durationMs: 3210 });
  assert.equal(store.finish(first.id, 'token-incorreto', { status: 'success' }), false);
  assert.equal(store.finish(first.id, first.token, { status: 'success' }), true);
  assert.equal(store.finish(first.id, first.token, { status: 'error' }), false);
  store.begin({ patient: { patientName: 'Paciente B' } });
  store.begin({ patient: { patientName: 'Paciente C' } });
  const logs = store.list();
  assert.equal(logs.length, 2);
  assert.equal(logs[0].patient.name, 'Paciente C');
  assert.equal(logs[1].patient.name, 'Paciente B');
  assert.equal(logs.some((log) => log.id === first.id), false);
});

test('transcrição e callback de inserção alimentam o painel administrativo', async (t) => {
  const uploadsDir = await mkdtemp(join(tmpdir(), 'eden-admin-flow-'));
  const store = createTranscriptionLogStore();
  const app = await buildApp({
    logger: false, uploadsDir, transcriptionLogStore: store,
    adminPassword: 'senha-administrativa-bem-forte',
    adminSessionSecret: 'segredo-de-sessao-com-mais-de-32-bytes',
    adminCookieSecure: false,
    transcribeAudio: async () => 'Chammas três.',
  });
  t.after(async () => { await app.close(); await rm(uploadsDir, { recursive: true, force: true }); });
  const result = await app.inject(transcriptionRequest());
  assert.equal(result.statusCode, 200);
  const { logId, completionToken } = result.json();
  const pending = store.list()[0];
  assert.equal(pending.status, 'processing');
  assert.equal(pending.patient.name, 'Paciente Teste');
  assert.equal(pending.exam.name, 'Ultrassonografia da Tireoide');
  assert.equal(pending.exam.contextId, 'tireoide');
  assert.equal(pending.exam.resolution, 'automatic');
  assert.equal(pending.audio.durationSeconds, 47);
  assert.equal(pending.transcription.originalText, 'Chammas três.');
  assert.equal(pending.commands.length, 1);
  const update = await app.inject({ method: 'POST', url: `/transcribe/${logId}/status`, payload: { status: 'success', completionToken } });
  assert.equal(update.statusCode, 200);
  assert.equal(store.list()[0].status, 'success');
  assert.equal((await app.inject({ method: 'POST', url: `/transcribe/${logId}/status`, payload: { status: 'error', completionToken } })).statusCode, 404);
});

test('aplicação única, sem rotas de login antigas e com APIs protegidas', async t => {
  const app = await buildApp({ logger: false, database: null });
  t.after(() => app.close());
  const redirect = await app.inject('/admin');
  assert.equal(redirect.headers.location, '/app');
  for (const path of ['/app', '/app/users', '/app/my/commands']) {
    const page = await app.inject(path);
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /Carregando sua sessão/);
    assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  }
  const script = await app.inject('/admin/app.js');
  assert.match(script.body, /\/auth\/login/);
  assert.doesNotMatch(script.body, /ADMIN_PASSWORD|ADMIN_SESSION_SECRET|\/admin\/api/);
  assert.equal((await app.inject({ method: 'POST', url: '/admin/api/login' })).statusCode, 404);
  for (const path of ['/admin/transcription-logs', '/admin/audit', '/admin/dashboard', '/me/transcription-logs']) {
    assert.equal((await app.inject(path)).statusCode, 401);
  }
});

function buildApp(options = {}) { return realBuildApp({ classifyClinicalSegments: async () => { throw new Error('Offline test'); }, ...options }); }
