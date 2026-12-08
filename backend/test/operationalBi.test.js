import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import platformData from '../src/routes/platformData.js';

test('BI restringe acesso, consolida ditados e expõe somente métricas agregadas', async t => {
  const now = new Date('2026-12-08T15:00:00Z');
  const doctorUserId = 'medico-1';
  const recording = {
    recordingId: 'gravacao-1', doctorUserId, doctor: { name: 'Médico A' },
    createdAt: new Date('2026-12-08T11:00:00Z'), status: 'PROCESSED',
    examName: 'Mama', examContextId: 'mama', durationMs: 42000,
  };
  const database = { audioRecording: { findMany: async ({ where }) => [
    recording,
    { ...recording, recordingId: 'gravacao-anterior', createdAt: new Date('2026-12-07T11:00:00Z') },
  ].filter(({ createdAt }) => createdAt >= where.createdAt.gte && createdAt <= where.createdAt.lte) } };
  const log = {
    id: 'log-1', recordingId: recording.recordingId, doctorUserId, doctorName: 'Médico A',
    timestamp: '2026-12-08T11:00:00Z', status: 'success', exam: { name: 'Mama', contextId: 'mama' },
    patient: { name: 'Paciente Confidencial' }, transcription: { durationMs: 1200 },
  };
  const store = { list: () => [
    log, { ...log, id: 'log-duplicado' },
    { ...log, id: 'log-2', recordingId: 'gravacao-2', status: 'error', patient: { name: ' paciente  confidencial ' } },
    { ...log, id: 'log-3', recordingId: 'gravacao-3', status: 'processing', timestamp: '2026-12-08T01:00:00Z', patient: {} },
  ] };
  t.mock.timers.enable({ apis: ['Date'], now });
  const app = Fastify();
  t.after(() => app.close());
  app.decorate('authenticateRequest', async (request, reply) => {
    if (!request.headers.authorization) return reply.code(401).send();
    request.user = { role: request.headers.authorization };
  });
  await app.register(platformData, { database, store });
  const request = (url, authorization) => app.inject({ url, headers: authorization ? { authorization } : {} });
  assert.equal((await request('/admin/bi')).statusCode, 401);
  assert.equal((await request('/admin/bi', 'DOCTOR')).statusCode, 403);
  assert.equal((await request('/admin/bi?days=45', 'ADMIN')).statusCode, 400);
  const response = await request('/admin/bi?days=1&doctor=medico-1&exam=mama', 'ADMIN');
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers['cache-control'], 'no-store');
  const { data } = response.json();
  assert.deepEqual(data.daily, [{ date: '2026-12-08', total: 2, errors: 1 }]);
  assert.deepEqual(data.hourly[8], { hour: 8, total: 2, errors: 1 });
  assert.equal(data.summary.completed, 1);
  assert.equal(data.summary.audioMs, 42000);
  assert.equal(data.summary.medianMs, 1200);
  assert.equal(data.summary.p90Ms, 1200);
  assert.equal(data.summary.patients, 1);
  assert.equal(data.summary.patientSamples, 2);
  assert.equal(data.previous.total, 1);
  assert.equal(data.doctors[0].total, 2);
  assert.equal(data.exams[0].id, 'mama');
  assert.doesNotMatch(response.body, /confidencial/i);
  assert.equal((await request('/admin/bi?days=1&exam=tireoide', 'ADMIN')).json().data.summary.total, 0);
});
