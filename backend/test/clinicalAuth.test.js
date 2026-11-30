import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { tokenHash } from '../src/services/authService.js';
import { createTranscriptionLogStore } from '../src/services/transcriptionLogStore.js';

const token = 'a'.repeat(43);
const user = { id: '11111111-1111-4111-8111-111111111111', name: 'Dra. Maria', login: 'maria', role: 'DOCTOR', active: true };
const database = { $disconnect: async () => {}, session: { findUnique: async ({ where }) => where.tokenHash === tokenHash(token)
  ? { id: 'session', user, revokedAt: null, lastSeenAt: new Date(), expiresAt: new Date(Date.now() + 3600000) } : null } };
const payload = (fields = {}) => Buffer.from('--test\r\nContent-Disposition: form-data; name="audio"; filename="audio.webm"\r\nContent-Type: audio/webm\r\n\r\naudio\r\n'
  + Object.entries(fields).map(([key, value]) => `--test\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`).join('') + '--test--\r\n');
test('rotas clínicas exigem sessão; identidade vem exclusivamente do backend', async t => {
  const store = createTranscriptionLogStore();
  const app = await buildApp({ logger: false, authRequired: true, database, transcriptionLogStore: store,
    transcribeAudio: async () => 'Texto clínico.', clinicalFilterConfig: { enabled: false } });
  t.after(() => app.close());
  for (const [method, url] of [['POST', '/transcribe'], ['POST', '/monitoring'], ['POST', '/classify-clinical-segments'], ['GET', '/medical-commands'], ['POST', '/transcribe/11111111-1111-4111-8111-111111111111/status']]) {
    const response = await app.inject({ method, url });
    assert.equal(response.statusCode, 401, url);
    assert.equal(response.json().error.code, 'AUTH_REQUIRED');
  }
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'multipart/form-data; boundary=test' };
  const response = await app.inject({ method: 'POST', url: '/transcribe', headers,
    payload: payload({ monitoring: JSON.stringify({ recordingId: 'recording-test', doctorUserId: 'attacker', doctorName: 'attacker' }) }) });
  assert.equal(response.statusCode, 200, response.body);
  const log = store.list()[0];
  assert.equal(log.doctorUserId, user.id);
  assert.equal(log.doctorName, user.name);
  assert.equal(log.doctorLogin, user.login);
  assert.equal(log.recordingId, 'recording-test');
  assert.equal((await app.inject({ method: 'POST', url: '/transcribe', headers, payload: payload({ doctorUserId: 'attacker' }) })).statusCode, 400);
  const monitor = await app.inject({ method: 'POST', url: '/monitoring', headers: { authorization: `Bearer ${token}` },
    payload: { eventId: 'event', recordingId: 'rec', doctorUserId: 'attacker', doctorName: 'attacker' } });
  assert.equal(monitor.statusCode, 200);
  assert.equal(store.list()[0].doctorUserId, user.id);
});
test('AUTH_REQUIRED=false preserva legado sem atribuir identidade enviada pelo cliente', async t => {
  const app = await buildApp({ logger: false, authRequired: false, database: null });
  t.after(() => app.close());
  assert.equal((await app.inject({ method: 'POST', url: '/transcribe' })).statusCode, 415);
});
