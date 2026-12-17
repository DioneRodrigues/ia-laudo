import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createTranscriptionLogStore } from '../src/services/transcriptionLogStore.js';
import { sanitizeMonitoring } from '../src/services/monitoringMetadata.js';
const source = async p => readFile(new URL(`../../${p}`, import.meta.url), 'utf8');
async function harness() {
  const window = { addEventListener() {}, dispatchEvent() {} };
  const context = vm.createContext({ Blob, setTimeout, clearTimeout, AbortController, Event, navigator: { onLine: true }, window, console: { info() {}, warn() {}, error() {} } });
  for (const p of ['extension/utils/errorMessages.js', 'extension/services/audioDiagnostics.js']) vm.runInContext(await source(p), context);
  return context;
}
const decoded = (value, duration = 1) => ({ duration, numberOfChannels: 1, getChannelData: () => new Float32Array(48000 * duration).fill(value) });
const blob = () => new Blob([new Uint8Array(2000)], { type: 'audio/webm' });

test('mapper compartilhado não diverge e nunca exibe detalhes internos', async () => {
  assert.equal(await source('backend/public/errorMessages.js'), await source('extension/utils/errorMessages.js'));
  const { EdenVoice: EV } = await harness();
  for (const code of ['AUDIO_SILENT','AUDIO_TRACK_MUTED','TRANSCRIPTION_EMPTY','BACKEND_502','NETWORK_OFFLINE','UNKNOWN']) {
    const error = EV.createProcessingError('transcription', { code, message: 'proxy porta 3001 Authorization JWT' });
    assert.doesNotMatch(error.message, /proxy|3001|Authorization|JWT/);
    assert.ok(error.userMessage);
  }
});
for (const [name, options, expected, valid] of [
  ['fala', { amplitude: 0.02 }, 'ok', true],
  ['silêncio com bytes', { amplitude: 0 }, 'silent', false],
  ['fala baixa', { amplitude: 0.0002 }, 'ok', true],
  ['track muted', { amplitude: 0, track: { muted: true } }, 'track_muted', false],
  ['track ended com fala anterior', { amplitude: 0.02, track: { readyState: 'ended' } }, 'ok', true],
  ['track ended silenciosa', { amplitude: 0, track: { readyState: 'ended' } }, 'track_ended', false],
  ['muito curto', { amplitude: 0.02, durationMs: 200 }, 'too_short', false],
  ['decode falhou', { fail: true }, 'decode_failed', true],
  ['vazio', { empty: true }, 'empty_blob', false],
]) test(`diagnóstico: ${name}`, async () => {
  const { EdenVoice: EV } = await harness();
  const result = await EV.analyzeRecordedAudio({ blob: options.empty ? new Blob([]) : blob(), durationMs: options.durationMs ?? 1000, mediaTrackInfo: options.track,
    decodeAudio: async () => { if (options.fail) throw Error('unsupported'); return decoded(options.amplitude); } });
  assert.equal(result.status, expected); assert.equal(result.valid, valid);
});

for (const scenario of [
  { name: 'fala chama transcribe', amplitude: .02 },
  { name: 'silêncio não chama transcribe', amplitude: 0, code: 'AUDIO_SILENT', local: true },
  { name: 'mutado', amplitude: 0, track: { muted: true }, code: 'AUDIO_TRACK_MUTED', local: true },
  { name: 'curto', amplitude: .02, duration: .2, code: 'AUDIO_TOO_SHORT', local: true },
  { name: 'empty preservado', amplitude: .02, code: 'TRANSCRIPTION_EMPTY', status: 502 },
  { name: 'caso real: código upstream e baixa energia', amplitude: .000625, spike: .007431982, duration: 1.2836, track: { muted: true, enabled: true, readyState: 'live' }, code: 'TRANSCRIPTION_EMPTY', status: 502, upstream: true },
  { name: '502 só com upstream TRANSCRIPTION_EMPTY', amplitude: .02, code: 'TRANSCRIPTION_EMPTY', status: 502, upstreamOnly: true },
  { name: '200 com domínio TRANSCRIPTION_EMPTY', amplitude: .02, code: 'TRANSCRIPTION_EMPTY', status: 200, upstreamOnly: true },
  { name: '200 com transcrição vazia', amplitude: .02, code: 'TRANSCRIPTION_EMPTY', status: 200, emptyText: true },
  { name: '502 real', amplitude: .02, code: 'BACKEND_502', status: 502 },
  { name: 'offline', amplitude: .02, code: 'NETWORK_OFFLINE', offline: true, local: true },
]) test(`pipeline: ${scenario.name}; áudio e causa preservados no admin`, async () => {
  const context = await harness(), EV = context.EdenVoice;
  let row = { id: 'test-id', createdAt: new Date().toISOString(), status: 'pending', patient: { name: 'Teste' }, exam: { name: 'Abdome' },
    audio: { blob: scenario.upstream ? new Blob([new Uint8Array(20463)], { type: 'audio/webm;codecs=opus' }) : blob(), durationSeconds: scenario.duration || 1, track: scenario.track }, recording: {}, processing: {}, transcription: {}, insertion: {} };
  const originalBlob = row.audio.blob;
  // Use the same metadata-only acknowledgement as the extension broker.
  EV.AudioStore = { claim: async () => true, release: async () => {}, getRecording: async () => row, getRecentRecordings: async () => [], cleanupRecordings: async () => {},
    updateRecording: async (_id, patch) => { const previous = row; row = { ...row, ...patch }; for (const k of ['audio','processing','transcription','insertion']) if (patch[k]) row[k] = { ...previous[k], ...patch[k] }; return { ...row, audio: { ...row.audio, blob: undefined } }; } };
  // Broker omits blob, it does not explicitly overwrite with undefined.
  const update = EV.AudioStore.updateRecording;
  EV.AudioStore.updateRecording = async (...args) => { const result = await update(...args); delete result.audio.blob; return result; };
  const analyze = EV.analyzeRecordedAudio;
  EV.analyzeRecordedAudio = options => analyze({ ...options, decodeAudio: async () => {
    if (!scenario.spike) return decoded(scenario.amplitude);
    const samples = new Float32Array(1000).fill(Math.sqrt((1000 * .0006662399 ** 2 - scenario.spike ** 2) / 999));
    samples[0] = scenario.spike;
    return { duration: 1.2836, numberOfChannels: 1, getChannelData: () => samples };
  } });
  EV.CONFIG = { REQUEST_TIMEOUT_MS: 1000, AUTO_SUBMIT: false }; EV.AUDIO_RETENTION = { MAX_AUTO_RETRIES: 3 };
  const snapshot = { identity: { patientId: 'patient', studyId: 'study' }, examName: 'Abdome' };
  row.examSnapshot = snapshot;
  for (const script of ['content/patientContext.js', 'services/commandProcessor.generated.js']) {
    vm.runInContext(await source(`extension/${script}`), context);
  }
  EV.getExamSnapshot = () => snapshot; EV.captureExamSnapshot = async () => snapshot;
  EV.captureContext = () => ({}); EV.contextIsCurrent = () => true; EV.getPatientContext = () => ({ patientName: 'Teste', examName: 'Abdome' });
  EV.insertTextIntoEden = async () => {}; EV.LogStore = { saveLog: async () => {} };
  let calls = 0, event;
  EV.ApiClient = { request: async args => { if (args.path === '/monitoring') { event = args.json; return { ok: true }; }
    calls++;
    if (scenario.emptyText) return { ok: true, status: 200, data: { success: true, text: ' ' } };
    if (scenario.upstreamOnly) return { ok: scenario.status === 200, status: scenario.status, data: { upstreamCode: scenario.code } };
    if (scenario.status) return { ok: false, status: scenario.status, data: scenario.upstream ? { code: 'BACKEND_502', upstreamCode: scenario.code } : scenario.code === 'TRANSCRIPTION_EMPTY' ? { code: scenario.code } : {} };
    return { ok: true, data: { success: true, text: 'Laudo.', pipelineVersion: 5, clinicalFilter: { mode: 'ai' } } };
  } };
  context.navigator.onLine = !scenario.offline;
  vm.runInContext(await source('extension/services/recordingProcessor.js'), context);
  const result = await EV.RecordingProcessor.processRecording(row.id);
  assert.equal(calls, scenario.local ? 0 : 1);
  assert.equal(row.audio.blob, originalBlob);
  if (scenario.code) {
    assert.equal(result.processing.lastError.code, scenario.code);
    if (scenario.code === 'TRANSCRIPTION_EMPTY') {
      assert.equal(result.processing.autoRetryable, false);
      assert.equal(result.processing.retryDecision, 'manual_action_required');
      assert.match(result.processing.lastError.message, /Não foi possível reconhecer a fala/);
      for (let retry = 0; retry < 4; retry++) await EV.RecordingProcessor.processRecording(row.id, { automatic: true });
      await EV.RecordingProcessor.processRecording(row.id);
      assert.equal(calls, 1);
      assert.equal(row.audio.blob, originalBlob);
    }
    if (scenario.upstream) assert.equal(result.audio.diagnostics.validationReason, 'AUDIO_LOW_ENERGY_SUSPECTED');
    if (scenario.code === 'BACKEND_502') assert.equal(result.processing.autoRetryable, true);
    if (scenario.offline) { assert.equal(event, undefined); context.navigator.onLine = true; EV.AudioStore.getRecentRecordings = async () => [row]; await EV.RecordingProcessor.flushMonitoring(); }
    const store = createTranscriptionLogStore(); store.receive(event);
    const remote = store.list()[0];
    assert.equal(remote.error.code, result.processing.lastError.code);
    assert.equal(remote.error.stage, result.processing.lastError.stage);
    assert.equal(remote.error.userMessage, result.processing.lastError.userMessage);
    assert.equal(remote.processing.attemptCount, 1);
    assert.equal(remote.audio.blob, undefined);
  } else {
    assert.equal(result.status, 'success');
    assert.deepEqual(Array.from(result.processing.checkpoints, c => c.stage), ['audio_validation','transcription','clinical_filter','measurements','commands','context','insertion']);
  }
});

test('metadata allowlist exclui identificadores e secrets', () => {
  const result = sanitizeMonitoring({ token: 'secret', audio: { blob: 'raw', diagnostics: { track: { deviceId: 'secret', label: 'private', enabled: true } } }, processing: { authorization: 'secret' } });
  assert.doesNotMatch(JSON.stringify(result), /secret|raw|private|deviceId/);
});

test('admin mantém filtro, comandos e matemática sem mudar calculador', () => {
  const store = createTranscriptionLogStore(); const { id } = store.begin({});
  store.addTranscript(id, { clinicalFilter: { mode: 'deterministic_fallback', fallbackReason: 'AI_CLASSIFIER_TIMEOUT' }, filterDetails: { segments: [{ text: 'Trecho.', includeInReport: true }] },
    commands: [{ id: 'siliconoma', alias: 'siliconoma', replacement: 'Texto.', negated: false, execute: true }], measurements: [{ structure: 'rim_direito', values: [11,4.3,4.8], unit: 'cm', volume: 118.7, volumeUnit: 'cm³' }, { structure: 'tireoide', values: [4,3,2], unit: 'cm' }] });
  const log = store.list()[0];
  assert.equal(log.clinicalFilter.mode, 'deterministic_fallback'); assert.equal(log.clinicalFilter.fallbackReason, 'AI_CLASSIFIER_TIMEOUT');
  assert.equal(log.commands[0].alias, 'siliconoma'); assert.equal(log.commands[0].replacement, 'Texto.');
  assert.equal(log.measurements[0].calculation.factor, .523); assert.equal(log.measurements[0].calculation.result, 118.7);
  assert.equal(log.measurements[1].calculation.calculated, false); assert.equal(log.measurements[1].calculation.reason, 'contexto, unidade ou dimensões não elegíveis');
});

test('HTTP: monitoring sem áudio, multipart e retorno de status compartilham diagnóstico e código', async t => {
  const { buildApp } = await import('../src/app.js');
  const store = createTranscriptionLogStore();
  const app = await buildApp({ logger: false, transcriptionLogStore: store, transcribeAudio: async () => { throw Object.assign(Error('private'), { code: 'TRANSCRIPTION_EMPTY' }); } });
  t.after(() => app.close());
  const { EdenVoice: EV } = await harness();
  const error = EV.createProcessingError('audio_validation', { code: 'AUDIO_SILENT' });
  const event = { eventId: 'recording:1:error', recordingId: 'recording', status: 'error', error, audio: { sizeBytes: 2000, blob: 'DO_NOT_STORE', diagnostics: { status: 'silent', signal: { rms: 0, peak: 0 }, track: { deviceId: 'DO_NOT_STORE' } } }, token: 'DO_NOT_STORE' };
  assert.equal((await app.inject({ method: 'POST', url: '/monitoring', payload: event })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: '/monitoring', payload: event })).statusCode, 200);
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].error.code, error.code); assert.equal(store.list()[0].error.stage, error.stage);
  assert.doesNotMatch(JSON.stringify(store.list()), /DO_NOT_STORE/);
  const form = new FormData(); form.append('audio', blob(), 'test.webm'); form.append('monitoring', JSON.stringify({ recordingId: 'speech', audio: { diagnostics: { status: 'ok', signal: { rms: .02, peak: .1 } } }, processing: { attemptCount: 2 } }));
  const request = new Request('http://localhost/transcribe', { method: 'POST', body: form });
  const response = await app.inject({ method: 'POST', url: '/transcribe', headers: { 'content-type': request.headers.get('content-type') }, payload: Buffer.from(await request.arrayBuffer()) });
  assert.equal(response.json().code, 'TRANSCRIPTION_EMPTY');
  const row = store.list()[0]; assert.equal(row.recordingId, 'speech'); assert.equal(row.audio.diagnostics.status, 'ok'); assert.equal(row.processing.attemptCount, 2);
  assert.equal(row.error.code, 'TRANSCRIPTION_EMPTY');
  const result = response.json();
  const callback = await app.inject({ method: 'POST', url: `/transcribe/${result.logId}/status`, payload: { status: 'error', completionToken: result.completionToken, error: result.errorDetail } });
  assert.equal(callback.statusCode, 200);
  assert.ok(callback.json().completionToken);
  assert.equal((await app.inject({ method: 'POST', url: `/transcribe/${result.logId}/status`, payload: { status: 'success', completionToken: callback.json().completionToken, pipeline: {
    originalText: 'Chammas três.', finalText: 'Texto expandido localmente.', commands: [{ id: 'chammas', alias: 'três', replacement: 'Texto expandido localmente.', token: 'DO_NOT_STORE' }],
    clinicalFilter: { mode: 'ai', token: 'DO_NOT_STORE' }, measurements: [{ structure: 'rim_direito', values: [11,4.3,4.8], unit: 'cm', volume: 118.7, token: 'DO_NOT_STORE' }], token: 'DO_NOT_STORE',
  } } })).statusCode, 200);
  assert.equal(store.list()[0].finalText, 'Texto expandido localmente.');
  assert.equal(store.list()[0].commands[0].alias, 'três');
  assert.equal(store.list()[0].measurements[0].calculation.result, 118.7);
  assert.equal(store.list()[0].clinicalFilter.mode, 'ai');
  assert.doesNotMatch(JSON.stringify(store.list()), /DO_NOT_STORE/);
});

const thyroidDictation = 'Lobo direito, 4,1 por 1,7. Por 1,6. Istmo. Lobo esquerdo. Chammas 2. Nódulo sólido-cístico TI-RADS 3.';
const thyroidSnapshot = { identity: { patientId: 'patient-1', accessionNumber: 'accession-1', studyId: 'study-1', studyInstanceUID: '1.2.840.1' }, examName: 'Tireoide ou escroto com Doppler' };

for (const [name, change, expected] of [
  ['descrição ambígua e ditado de tireoide', {}, null],
  ['outro paciente com o mesmo nome', { identity: { patientId: 'patient-2' } }, 'MISMATCH_PATIENT'],
  ['outro accession no mesmo paciente', { identity: { accessionNumber: 'accession-2' } }, 'MISMATCH_EXAM'],
  ['outro Study Instance UID no mesmo paciente', { identity: { studyInstanceUID: '1.2.840.2' } }, 'MISMATCH_EXAM'],
  ['outro estudo no mesmo paciente', { identity: { studyId: 'study-2' } }, 'MISMATCH_EXAM'],
  ['variante do nome de tireoide', { examName: 'US Tireoide com Doppler' }, null],
  ['procedimento estruturado de mama', { clinical: { bodyPart: 'BREAST' } }, 'EXAM_CONTEXT_CHANGED'],
  ['sem identificação original', { legacy: true }, 'ORIGINAL_IDENTITY_INSUFFICIENT'],
  ['troca durante o checkpoint anterior à escrita', { race: true }, 'MISMATCH_PATIENT'],
]) test(`inserção segura: ${name}`, async () => {
  const context = await harness(), EV = context.EdenVoice;
  for (const script of ['content/patientContext.js', 'services/commandProcessor.generated.js', 'services/recordingProcessor.js']) {
    vm.runInContext(await source(`extension/${script}`), context);
  }
  const initial = change.examName ? { ...thyroidSnapshot, examName: 'Tireoide' } : thyroidSnapshot;
  const current = { ...initial, ...change, identity: { ...initial.identity, ...change.identity } };
  const resolved = EV.resolveExamContext(initial.examName, initial.clinical, thyroidDictation);
  assert.equal(resolved.id, 'tireoide');
  const clinical = EV.prepareClinicalDictation(thyroidDictation, { resolvedExam: resolved }, { info() {}, warn() {} });
  const audio = blob();
  let row = { id: 'same-recording', status: 'pending', exam: { name: initial.examName, contextId: resolved.id },
    examSnapshot: change.legacy ? undefined : initial, audio: { blob: audio, diagnostics: { valid: true, status: 'ok' } }, pipelineVersion: 5,
    transcription: { originalText: thyroidDictation, processedText: clinical.text }, measurements: clinical.measurements, commands: [{ id: 'command' }] };
  let active = current, inserts = 0, attempts = 0;
  EV.CONFIG = { AUTO_SUBMIT: false };
  EV.AUDIO_RETENTION = { MAX_AUTO_RETRIES: 3 };
  EV.captureContext = () => ({});
  EV.contextIsCurrent = () => true;
  EV.getExamSnapshot = () => active;
  EV.captureExamSnapshot = async () => active;
  EV.AudioStore = {
    claim: async () => true, release: async () => {}, getRecording: async () => row,
    getRecentRecordings: async () => [], cleanupRecordings: async () => {},
    updateRecording: async (_, patch) => {
      row = { ...row, ...patch, processing: { ...row.processing, ...patch.processing } };
      if (change.race && !attempts && patch.status === 'inserting') active = { ...initial, identity: { ...initial.identity, patientId: 'patient-2' } };
      return row;
    },
  };
  EV.ApiClient = { request: async ({ path }) => { assert.equal(path, '/monitoring'); return { ok: true }; } };
  EV.insertTextIntoEden = async (text, _, validate) => {
    assert.ok(validate());
    assert.ok(row.processing.checkpoints.some(checkpoint => checkpoint.stage === 'context' && checkpoint.status === 'success'));
    assert.equal(text, clinical.text);
    inserts++;
  };
  const result = await EV.RecordingProcessor.processRecording(row.id);
  assert.equal(result.status, expected ? 'failed' : 'success');
  assert.equal(inserts, expected ? 0 : 1);
  assert.equal(result.processing.lastError?.technical.reason ?? null, expected);
  if (expected) {
    assert.equal(result.processing.lastError.stage, 'context');
    assert.equal(result.processing.lastError.code, expected === 'EXAM_CONTEXT_CHANGED' ? expected : change.legacy ? 'EXAM_IDENTITY_UNAVAILABLE' : 'CONTEXT_MISMATCH');
    assert.equal(result.audio.blob, audio);
    assert.equal(result.transcription.originalText, thyroidDictation);
    assert.equal(result.transcription.processedText, clinical.text);
    assert.equal(result.measurements, clinical.measurements);
    assert.equal(result.commands[0].id, 'command');
    if (!change.legacy) {
      attempts++;
      active = initial;
      assert.equal((await EV.RecordingProcessor.processRecording(result.id)).status, 'success');
      assert.equal(inserts, 1);
    }
  }
});

test('PACS confirma o vínculo entre paciente e UUID do estudo na sessão atual', async () => {
  const context = await harness();
  const studyId = '2b04d34e-e759-416f-9878-9a46d0db8cf2';
  const exam = { dataset: { studyId, accessionNumber: 'ACC-09', studyInstanceUid: '1.2.840.1', procedureCode: 'THYROID' },
    textContent: 'Tireoide ou escroto com Doppler', closest: () => null };
  context.location = { href: `https://pacs.evacenter.com/viewer/${studyId}` };
  context.document = { querySelector: selector => selector === '[data-testid="study-reason-trigger"]' ? exam : null };
  context.AbortSignal = AbortSignal;
  context.URL = URL;
  for (const script of ['content/patientContext.js']) {
    vm.runInContext(await source(`extension/${script}`), context);
  }
  const EV = context.EdenVoice;
  context.fetch = async (url, options) => {
    assert.equal(url, 'https://api.evacenter.com/graphql/');
    assert.equal(options.credentials, 'include');
    assert.equal(JSON.parse(options.body).variables.id, studyId);
    return { ok: true, json: async () => ({ data: { study: { id: studyId, patient: { id: 'patient-verified' }, dicomDescription: exam.textContent } } }) };
  };
  const initial = await EV.captureExamSnapshot({ enrich: true });
  assert.equal(initial.identity.patientId, 'patient-verified');
  assert.equal(initial.identity.studyId, studyId);
  assert.equal(initial.identity.accessionNumber, 'ACC-09');
  assert.equal(initial.identity.studyInstanceUID, '1.2.840.1');
  assert.equal(initial.clinical.procedureCode, 'THYROID');
  context.fetch = async () => { throw new Error('Sessão indisponível'); };
  const unavailable = await EV.captureExamSnapshot({ enrich: true });
  assert.equal(EV.compareExamIdentity(initial, unavailable).status, 'MATCH');
  assert.equal(unavailable.enrichmentStatus, 'PACS_STUDY_LOOKUP_UNAVAILABLE');
  assert.equal(unavailable.enrichmentReason, 'PACS_LOOKUP_FAILED');
  assert.equal(unavailable.source, 'viewer_route');
  // O header e os IDs opcionais podem desaparecer sem invalidar o vínculo PACS.
  context.document.querySelector = () => null;
  context.fetch = async () => ({ ok: true, json: async () => ({ data: { study: { id: studyId, patient: { id: 'patient-verified' } } } }) });
  const minimized = await EV.captureExamSnapshot();
  assert.equal(EV.compareExamIdentity(initial, minimized).status, 'MATCH');
  assert.equal(minimized.source, 'viewer_route');
  assert.equal(minimized.enrichmentStatus, 'not_requested');
});

test('monitoramento reúne tentativas e eventos sem deixar evento atrasado vencer', () => {
  const store = createTranscriptionLogStore();
  const doctor = { id: 'owner' }, recordingId = 'logical-recording';
  const attempt = (n, code) => ({ recordingId, eventId: `${n}:error`, status: 'error', error: { code, stage: 'transcription' },
    processing: { attemptCount: n, checkpoints: [{ attempt: n, stage: 'transcription', status: 'failed', code }] } });
  const older = store.begin({ doctor, recordingId, attemptCount: 1 });
  store.receive(attempt(2, 'TRANSCRIPTION_EMPTY'), doctor);
  store.fail(older.id, 'transcription', '', 50, { code: 'BACKEND_502' });
  store.checkpoint(older.id, 'transcription', 'failed', 'BACKEND_502');
  store.receive(attempt(1, 'BACKEND_502'), doctor);
  store.receive(attempt(2, 'TRANSCRIPTION_EMPTY'), doctor);
  store.receive(attempt(1, 'BACKEND_502'), { id: 'other-owner' });
  const list = store.list();
  assert.equal(list.length, 2);
  const result = list.find(log => log.doctorUserId === doctor.id);
  assert.equal(result.error.code, 'TRANSCRIPTION_EMPTY');
  assert.deepEqual(result.attempts.map(a => a.attempt), [1, 2]);
  assert.equal(result.processing.checkpoints.length, 2);
});

test('arquivamento reutiliza a persistência autenticada e não chama o transcritor', async t => {
  const [{ default: fastify }, { default: multipart }, { default: routes }, fs, os, path] = await Promise.all([
    import('fastify'), import('@fastify/multipart'), import('../src/routes/transcribe.js'),
    import('node:fs/promises'), import('node:os'), import('node:path'),
  ]);
  const app = fastify();
  const uploadsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'eden-archive-test-'));
  t.after(async () => { await app.close(); await fs.rm(uploadsDir, { recursive: true, force: true }); });
  await app.register(multipart);
  app.decorateRequest('user', null);
  app.addHook('onRequest', async req => { req.user = { id: 'owner' }; });
  const id = '1c740857-808c-47cf-b9a2-a54ef288a677';
  let persisted = 0, transcribed = 0;
  const row = { id, recordingId: id, status: 'STORED' };
  await app.register(routes, {
    uploadsDir, logStore: createTranscriptionLogStore(),
    recordings: { enabled: true, persist: async request => { assert.equal(request.recordingId, id); persisted++; return row; },
      startProcessing: async () => row, finishProcessing: async (_, __, failed) => { assert.equal(failed, true); return { ...row, status: 'FAILED' }; } },
    transcribeAudio: async () => { transcribed++; return 'texto'; },
  });
  const data = JSON.stringify({ audio: { diagnostics: { valid: false, code: 'AUDIO_SILENT' } } });
  const payload = `--b\r\nContent-Disposition: form-data; name="recordingId"\r\n\r\n${id}\r\n--b\r\nContent-Disposition: form-data; name="monitoring"\r\n\r\n${data}\r\n--b\r\nContent-Disposition: form-data; name="audio"; filename="x.webm"\r\nContent-Type: audio/webm\r\n\r\naudio\r\n--b--\r\n`;
  const response = await app.inject({ method: 'POST', url: '/recordings/archive', headers: { 'content-type': 'multipart/form-data; boundary=b' }, payload });
  assert.equal(response.statusCode, 422);
  assert.equal(response.json().code, 'AUDIO_SILENT');
  assert.equal(response.json().serverAudio.persisted, true);
  assert.equal(persisted, 1);
  assert.equal(transcribed, 0);
});

for (const scenario of ['transient', 'unavailable', 'navigation', 'composite']) {
  test(`identidade durante a transcrição e revalidação: ${scenario}`, async () => {
    const context = await harness(), EV = context.EdenVoice;
    for (const script of ['content/patientContext.js', 'services/commandProcessor.generated.js', 'services/recordingProcessor.js']) {
      vm.runInContext(await source(`extension/${script}`), context);
    }
    const composite = scenario === 'composite';
    const unavailable = scenario === 'unavailable' || composite;
    const original = { identity: { patientId: 'patient-1', studyId: 'study-1', accessionNumber: 'accession-1' },
      examName: composite ? 'Mamaria com axilas' : 'Abdome total', examContextId: composite ? 'mama' : 'abdome', source: 'structured_dom', capturedAt: '2026-12-15T10:00:00Z' };
    const same = { ...original, identity: { patientId: 'patient-1', studyId: 'study-1' }, examName: composite ? original.examName : 'US Abdome total' };
    const empty = { identity: {}, source: 'unavailable', captureReason: 'PACS_STUDY_LOOKUP_UNAVAILABLE' };
    const commands = [{ id: 'figado', executed: true }, { id: 'biliar', executed: true }];
    const processedText = 'Fígado em grau discreto. Vesícula biliar: Ausente.';
    let row = { id: 'd71f564c-6413-47ac-b8e9-c6604c96982c', status: 'pending', exam: { name: original.examName },
      patient: {}, recording: {}, identityAtStart: original, audio: { blob: blob(), diagnostics: { valid: true, status: 'ok' } }, transcription: {} };
    let uploads = 0, captures = 0, inserts = 0, restored = false, notifyGuard;
    const reports = [];
    EV.CONFIG = { AUTO_SUBMIT: false, REQUEST_TIMEOUT_MS: 5000 };
    EV.AUDIO_RETENTION = { MAX_AUTO_RETRIES: 3 };
    EV.captureContext = () => ({});
    EV.contextIsCurrent = () => true;
    EV.getExamSnapshot = () => same;
    EV.captureExamSnapshot = async () => {
      captures++;
      if (!restored && (unavailable || scenario === 'transient' && captures === 1)) return empty;
      return same;
    };
    EV.watchExamIdentity = (_, callback) => {
      notifyGuard = callback;
      return () => { notifyGuard = null; };
    };
    EV.PersonalCommands = { load: async () => assert.fail('Os comandos já preparados devem ser reaproveitados.') };
    EV.AudioStore = {
      claim: async () => true, release: async () => {}, getRecording: async () => row,
      getRecentRecordings: async () => [], cleanupRecordings: async () => {},
      updateRecording: async (_, patch) => {
        row = { ...row, ...patch, processing: { ...row.processing, ...patch.processing } };
        return row;
      },
    };
    EV.ApiClient = { request: async ({ path, json }) => {
      if (path === '/monitoring') { reports.push(json); return { ok: true }; }
      assert.equal(path, '/transcribe');
      assert.equal(++uploads, 1);
      if (scenario === 'navigation') {
        const other = { ...same, identity: { patientId: 'patient-1', studyId: 'study-2' } };
        notifyGuard(other, EV.observeExamIdentity(original, other));
        // O usuário voltou antes de a transcrição ficar pronta.
      }
      return { ok: true, data: { success: true, text: processedText, originalText: 'Fígado em grau discreto. Vesícula biliar não visualizada.',
        exam: composite ? { contextId: 'mama', contextIds: ['mama', 'axilas'] } : { contextId: 'abdome' }, pipelineVersion: 5, medicalCommands: commands } };
    } };
    EV.insertTextIntoEden = async (text, _, validate) => {
      assert.equal(text, processedText);
      assert.equal(validate(), true);
      inserts++;
    };

    const first = await EV.RecordingProcessor.processRecording(row.id);
    if (scenario === 'transient') {
      assert.equal(first.status, 'success');
      assert.equal(captures, 3);
      assert.ok(first.processing.identityEvents.some(e => e.code === 'EXAM_IDENTITY_MATCH' && e.attempts === 2));
    } else {
      assert.equal(first.status, 'failed');
      assert.equal(inserts, 0);
      assert.equal(first.transcription.processedText, processedText);
      assert.equal(first.commands, commands);
      assert.equal(first.processing.retryDecision, 'revalidate_exam');
      assert.equal(EV.canRevalidateRecording(first), true);
      if (unavailable) {
        assert.equal(captures, 3);
        assert.equal(first.processing.lastError.code, 'EXAM_IDENTITY_UNAVAILABLE');
        assert.equal(first.processing.identityResult.status, 'UNAVAILABLE');
      } else {
        assert.equal(first.processing.lastError.code, 'CONTEXT_MISMATCH');
        assert.equal(first.processing.identityResult.reason, 'MISMATCH_EXAM');
        assert.equal(first.examIdentityInvalidation.navigationReason, 'EXAM_CHANGED_DURING_PROCESSING');
      }
      restored = true;
      const result = await EV.RecordingProcessor.processRecording(row.id);
      assert.equal(result.status, 'success');
      assert.ok(result.processing.identityEvents.some(e => e.code === 'EXAM_IDENTITY_REVALIDATED'));
    }
    assert.equal(inserts, 1);
    assert.equal(uploads, 1);
    const metadata = sanitizeMonitoring(reports.at(-1));
    assert.equal(metadata.examSnapshot.identity.patientId, 'patient-1');
    assert.equal(metadata.processing.identityCurrent.identity.studyId, 'study-1');
    assert.equal(metadata.processing.identityResult.status, 'MATCH');
    assert.equal(metadata.processing.identityBeforeInsert.examName, same.examName);
    if (composite) {
      assert.equal(metadata.processing.contextTrace.status, 'RESOLVED');
      assert.equal(metadata.processing.contextTrace.compositeMatch, true);
      assert.deepEqual([...metadata.processing.contextTrace.resolvedContexts], ['mama', 'axilas']);
      assert.ok(metadata.processing.identityEvents.some(event => event.contextCheck === 'REVALIDATE_EXAM_IDENTITY' && event.status === 'MATCH'));
    }
  });
}

test('rota do viewer vincula A/A → A/B → B/C → A/A ao ID do registro do estudo', async () => {
  const context = await harness();
  context.URL = URL;
  context.document = { querySelector: () => null };
  context.fetch = async () => assert.fail('A captura da rota não precisa de consulta auxiliar.');
  vm.runInContext(await source('extension/content/patientContext.js'), context);
  const EV = context.EdenVoice;
  let label = 'Abdome total';
  EV.getPatientContext = () => ({ examName: label });
  const [a, b, c] = ['b457c52f-7ccd-4636-9f50-b90df9574337', 'b457c52f-7ccd-4636-9f50-b90df9574338', 'b457c52f-7ccd-4636-9f50-b90df9574339'];
  const visit = async (id, screen = 'viewer') => {
    context.location = { href: `https://pacs.evacenter.com/${screen}/${id}` };
    return EV.captureExamSnapshot();
  };
  const first = await visit(a);
  assert.equal(first.identity.patientId, null);
  assert.equal(first.fields.studyId.source, 'viewer_route');
  assert.equal(first.fields.studyId.stable, true);
  for (const id of [b, c]) {
    const result = EV.compareExamIdentity(first, await visit(id));
    assert.equal(result.reason, 'MISMATCH_EXAM');
    assert.equal(result.mismatchedBy.join(), 'studyId');
  }
  label = 'US Abdome total';
  const reopened = await visit(a, 'reportfullscreen');
  // Mesmo formato já persistido no IndexedDB pela versão anterior.
  const legacy = { identity: first.identity, routeStudyId: a, source: 'unavailable', captureReason: 'PACS_STUDY_LOOKUP_UNAVAILABLE' };
  for (const original of [first, legacy]) {
    const result = EV.compareExamIdentity(original, reopened);
    assert.equal(result.status, 'MATCH');
    assert.equal(result.matchedBy.join(), 'studyId');
  }
  assert.equal(EV.compareExamIdentity({ identity: {} }, { identity: {} }).status, 'UNAVAILABLE');
  const domOnly = { identity: { studyId: a }, examName: label };
  assert.equal(EV.compareExamIdentity(domOnly, domOnly).status, 'UNAVAILABLE');
  const otherPatient = { ...reopened, identity: { ...reopened.identity, patientId: 'patient-2' } };
  const originalPatient = { ...first, identity: { ...first.identity, patientId: 'patient-1' } };
  assert.equal(EV.compareExamIdentity(originalPatient, otherPatient).reason, 'MISMATCH_PATIENT');
  const dicomStart = { ...first, identity: { ...first.identity, studyInstanceUID: '1.2.840.1' } };
  const dicomNow = { ...reopened, identity: { ...reopened.identity, studyInstanceUID: '1.2.840.2' } };
  assert.equal(EV.compareExamIdentity(dicomStart, dicomNow).reason, 'MISMATCH_EXAM');
  context.document.querySelector = selector => selector === '[data-testid="study-reason-trigger"]'
    ? { dataset: { studyId: b }, closest: () => null } : null;
  const conflict = await visit(a);
  assert.equal(conflict.captureReason, 'CONFLICTING_IDENTITY_SOURCES');
  assert.equal(EV.compareExamIdentity(first, conflict).status, 'UNAVAILABLE');
});

test('resultado antigo de revalidação não substitui o resultado mais recente', () => {
  const store = createTranscriptionLogStore(), doctor = { id: 'owner' }, recordingId = 'identity-order';
  const { id, token } = store.begin({ doctor, recordingId, attemptCount: 1 });
  const metadata = (identityValidationCount, status) => ({ processing: { identityValidationCount, identityResult: { status } } });
  assert.equal(store.finish(id, token, { status: 'success', metadata: metadata(4, 'MATCH') }), true);
  const currentToken = store.rotateCompletionToken(id);
  assert.equal(store.finish(id, currentToken, { status: 'error', metadata: metadata(3, 'UNAVAILABLE') }), false);
  store.receive({ recordingId, status: 'error', eventId: 'late-identity', ...metadata(3, 'UNAVAILABLE') }, doctor);
  const [log] = store.list();
  assert.equal(log.status, 'success');
  assert.equal(log.processing.identityResult.status, 'MATCH');
  assert.equal(log.processing.attemptCount, 1);
  assert.equal(log.processing.identityValidationCount, 4);
});

test('três revalidações reutilizam áudio, filtro, medidas, comandos e texto preparados', async () => {
  const context = await harness(), EV = context.EdenVoice;
  for (const script of ['content/patientContext.js', 'services/commandProcessor.generated.js', 'services/recordingProcessor.js']) {
    vm.runInContext(await source(`extension/${script}`), context);
  }
  const studyId = 'b457c52f-7ccd-4636-9f50-b90df9574337';
  const original = { identity: { studyId }, routeStudyId: studyId, examName: 'Abdome total', source: 'unavailable',
    captureReason: 'PACS_STUDY_LOOKUP_UNAVAILABLE' };
  const current = { ...original, source: 'viewer_route', examName: 'US Abdome total' };
  const originalText = 'Rim direito 11 longitudinal, 4,3 AP, 4,8 transversal.';
  let row = { id: '55782e6c-6c5e-4f4b-a538-512391b26481', status: 'pending', exam: { name: original.examName },
    patient: {}, recording: {}, identityAtStart: original, audio: { blob: blob() }, transcription: {} };
  let reads = 0, available = false, transcriptions = 0, audio = 0, filters = 0, measures = 0, commands = 0, insertions = 0;
  EV.CONFIG = { AUTO_SUBMIT: false, REQUEST_TIMEOUT_MS: 5000 };
  EV.AUDIO_RETENTION = { MAX_AUTO_RETRIES: 3 };
  EV.captureContext = () => ({});
  EV.contextIsCurrent = () => true;
  EV.getExamSnapshot = () => available ? current : { identity: {} };
  EV.captureExamSnapshot = async () => { reads++; return EV.getExamSnapshot(); };
  EV.analyzeRecordedAudio = async () => { audio++; return { valid: true, status: 'ok' }; };
  const prepare = EV.prepareClinicalDictation, process = EV.processMedicalCommands;
  EV.prepareClinicalDictation = (...args) => {
    filters++;
    const result = prepare(...args);
    if (result.measurements.length) measures++;
    return result;
  };
  EV.processMedicalCommands = (...args) => { commands++; return process(...args); };
  EV.AudioStore = {
    claim: async () => true, release: async () => {}, getRecording: async () => row,
    getRecentRecordings: async () => [], cleanupRecordings: async () => {},
    updateRecording: async (_, patch) => {
      row = { ...row, ...patch, processing: { ...row.processing, ...patch.processing },
        transcription: { ...row.transcription, ...patch.transcription }, audio: { ...row.audio, ...patch.audio } };
      return row;
    },
  };
  EV.ApiClient = { request: async ({ path }) => {
    if (path === '/monitoring') return { ok: true };
    assert.equal(path, '/transcribe');
    transcriptions++;
    return { ok: true, data: { success: true, text: originalText } };
  } };
  EV.insertTextIntoEden = async (text, _, validate) => {
    assert.equal(text, row.transcription.processedText);
    assert.equal(validate(), true);
    insertions++;
  };
  await EV.RecordingProcessor.processRecording(row.id);
  const preparedText = row.transcription.processedText;
  const pipelineStages = stage => ['audio_validation', 'transcription', 'clinical_filter', 'measurements', 'commands'].includes(stage);
  const pipelineCheckpoints = row.processing.checkpoints.filter(checkpoint => pipelineStages(checkpoint.stage));
  assert.equal(row.processing.lastError.code, 'EXAM_IDENTITY_UNAVAILABLE');
  assert.equal(row.processing.identityPhase, 'awaiting_revalidation');
  for (let attempt = 1; attempt <= 3; attempt++) {
    available = attempt === 3;
    await EV.RecordingProcessor.processRecording(row.id);
    assert.equal(row.transcription.processedText, preparedText);
    assert.equal(row.identityAtStart, original);
    assert.equal(row.processing.identityValidationCount, attempt + 1);
  }
  assert.equal(row.status, 'success');
  assert.equal(row.processing.attemptCount, 1);
  assert.equal(row.processing.identityCaptureCount, 11);
  assert.equal(reads, 11);
  assert.deepEqual([transcriptions, audio, filters, measures, commands, insertions], [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(row.processing.checkpoints.filter(checkpoint => pipelineStages(checkpoint.stage)), pipelineCheckpoints);
  assert.equal(row.processing.identityRevalidations.length, 3);
  assert.equal(row.processing.identityResult.matchedBy.join(), 'studyId');
});

test('callback genérico preserva o domínio e a evidência da timeline da mesma tentativa', () => {
  const store = createTranscriptionLogStore();
  const { id, token } = store.begin({ doctor: { id: 'doctor' }, recordingId: 'same-audio', attemptCount: 1 });
  const error = { code: 'BACKEND_502', technical: { httpStatus: 502, upstreamCode: 'TRANSCRIPTION_EMPTY' } };
  store.checkpoint(id, 'transcription', 'failed', 'BACKEND_502');
  store.fail(id, 'transcription', '', 10, error);
  store.audioDigest(id, 'a'.repeat(64));
  assert.equal(store.finish(id, token, { status: 'error', error: { code: 'BACKEND_502' } }), true);
  const [row] = store.list();
  assert.equal(row.error.code, 'TRANSCRIPTION_EMPTY');
  assert.equal(row.attempts[0].checkpoints[0].code, 'TRANSCRIPTION_EMPTY');
  assert.equal(row.attempts[0].sha256, 'a'.repeat(64));
});

test('listagem preserva nomes anteriores e resolve snapshots sem patientId', () => {
  const store = createTranscriptionLogStore();
  const doctor = { id: 'doctor' };
  store.receive({ eventId: 'first', recordingId: 'recording-a', processing: { attemptCount: 1 },
    patient: { name: 'Maria da Silva' }, exam: { name: 'Abdome total' } }, doctor);
  store.receive({ eventId: 'second', recordingId: 'recording-a', processing: { attemptCount: 2 },
    patient: { name: null }, exam: { name: ' ' } }, doctor);
  store.receive({ eventId: 'snapshot', recordingId: 'recording-b',
    identityAtStart: { patientName: 'Paciente de teste', examName: 'Abdome total', identity: { patientId: null } },
    identityAtStop: { patientName: 'Nome posterior', clinical: { studyDescription: 'Descrição posterior' } } }, doctor);
  const rows = new Map(store.list().map(row => [row.recordingId, row]));
  assert.equal(rows.get('recording-a').processing.attemptCount, 2);
  assert.equal(rows.get('recording-a').patient.name, 'Maria da Silva');
  assert.equal(rows.get('recording-a').exam.name, 'Abdome total');
  assert.equal(rows.get('recording-b').patient.name, 'Paciente de teste');
  assert.equal(rows.get('recording-b').exam.name, 'Abdome total');
  const isolated = store.list([{ id: 'unrelated', doctorUserId: 'other', recordingId: 'recording-a', processing: { attemptCount: 3 } }]);
  assert.equal(isolated.find(row => row.doctorUserId === 'other').patient.name, undefined);
});

test('API administrativa recupera exame canônico de auditoria antiga e nomes preservados na auditoria nova', async t => {
  const { default: Fastify } = await import('fastify');
  const { default: routes } = await import('../src/routes/adminRecordings.js');
  const { createAudioRecordingService } = await import('../src/services/audioRecordingService.js');
  const id = 'f53efac3-ebeb-4f68-b3eb-472a433488b2';
  const owner = 'doctor';
  const event = { actorUserId: owner, createdAt: new Date(), metadata: {
    logId: 'attempt', attempt: 1, recording: { recordingId: id, exam: {}, createdAt: new Date().toISOString() },
    processing: { identityBeforeInsert: { examName: 'Nome do snapshot' } },
  } };
  let canonicalName = null;
  const database = {
    auditEvent: { findMany: async () => [event] },
    audioRecording: { findMany: async () => [{ recordingId: id, doctorUserId: owner, examName: 'Abdome total', patientName: canonicalName }] },
  };
  const app = Fastify();
  t.after(() => app.close());
  app.decorate('authenticateRequest', async request => { request.user = { role: 'ADMIN' }; });
  await app.register(routes, { store: createTranscriptionLogStore(), recordings: createAudioRecordingService(database, { config: { enabled: true } }) });
  const get = async () => {
    const response = await app.inject('/admin/transcription-logs');
    assert.equal(response.statusCode, 200);
    return response.json().data.logs[0];
  };
  const old = await get();
  assert.equal(old.exam.name, 'Abdome total');
  assert.equal(old.patient.name, undefined);
  event.metadata.examSnapshot = { patientName: 'Nome do snapshot' };
  assert.equal((await get()).patient.name, 'Nome do snapshot');
  event.metadata.patient = { name: 'Maria da Silva' };
  assert.equal((await get()).patient.name, 'Maria da Silva');
  canonicalName = 'Nome canônico';
  assert.equal((await get()).patient.name, 'Nome canônico');
});
