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
  { name: '502 real', amplitude: .02, code: 'BACKEND_502', status: 502 },
  { name: 'offline', amplitude: .02, code: 'NETWORK_OFFLINE', offline: true, local: true },
]) test(`pipeline: ${scenario.name}; áudio e causa preservados no admin`, async () => {
  const context = await harness(), EV = context.EdenVoice;
  let row = { id: 'test-id', createdAt: new Date().toISOString(), status: 'pending', patient: { name: 'Teste' }, exam: { name: 'Abdome' },
    audio: { blob: blob(), durationSeconds: scenario.duration || 1, track: scenario.track }, recording: {}, processing: {}, transcription: {}, insertion: {} };
  const originalBlob = row.audio.blob;
  // Use the same metadata-only acknowledgement as the extension broker.
  EV.AudioStore = { claim: async () => true, release: async () => {}, getRecording: async () => row, getRecentRecordings: async () => [], cleanupRecordings: async () => {},
    updateRecording: async (_id, patch) => { const previous = row; row = { ...row, ...patch }; for (const k of ['audio','processing','transcription','insertion']) if (patch[k]) row[k] = { ...previous[k], ...patch[k] }; return { ...row, audio: { ...row.audio, blob: undefined } }; } };
  // Broker omits blob, it does not explicitly overwrite with undefined.
  const update = EV.AudioStore.updateRecording;
  EV.AudioStore.updateRecording = async (...args) => { const result = await update(...args); delete result.audio.blob; return result; };
  const analyze = EV.analyzeRecordedAudio;
  EV.analyzeRecordedAudio = options => analyze({ ...options, decodeAudio: async () => decoded(scenario.amplitude) });
  EV.CONFIG = { REQUEST_TIMEOUT_MS: 1000, AUTO_SUBMIT: false }; EV.AUDIO_RETENTION = { MAX_AUTO_RETRIES: 3 };
  EV.captureContext = () => ({}); EV.editorContextFailure = () => null; EV.getPatientContext = () => ({ patientName: 'Teste', examName: 'Abdome' });
  EV.insertTextIntoEden = async () => {}; EV.LogStore = { saveLog: async () => {} };
  let calls = 0, event;
  EV.ApiClient = { request: async args => { if (args.path === '/monitoring') { event = args.json; return { ok: true }; }
    calls++;
    if (scenario.status) return { ok: false, status: scenario.status, data: scenario.code === 'TRANSCRIPTION_EMPTY' ? { code: scenario.code } : {} };
    return { ok: true, data: { success: true, text: 'Laudo.', pipelineVersion: 5, clinicalFilter: { mode: 'ai' } } };
  } };
  context.navigator.onLine = !scenario.offline;
  vm.runInContext(await source('extension/services/recordingProcessor.js'), context);
  const result = await EV.RecordingProcessor.processRecording(row.id);
  assert.equal(calls, scenario.local ? 0 : 1);
  assert.equal(row.audio.blob, originalBlob);
  if (scenario.code) {
    assert.equal(result.processing.lastError.code, scenario.code);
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
    assert.deepEqual(Array.from(result.processing.checkpoints, c => c.stage), ['audio_validation','transcription','clinical_filter','measurements','commands','insertion']);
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
  assert.equal(log.measurements[1].calculation.calculated, false); assert.equal(log.measurements[1].calculation.reason, 'regra não habilitada');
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
