import { requireRole } from '../plugins/auth.js';
import { audit } from '../services/authService.js';
import { publicRecording } from '../services/audioRecordingService.js';
import { audioError } from '../services/audioStorageService.js';
export function parseAudioRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || !match[1] && !match[2]) return false;
  let start, end;
  if (!match[1]) { const suffix = Number(match[2]); if (!Number.isSafeInteger(suffix) || suffix <= 0) return false; start = Math.max(0, size-suffix); end = size-1; }
  else { start = Number(match[1]); end = match[2] ? Number(match[2]) : size-1; }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return false;
  return { start, end: Math.min(end, size-1) };
}
export default async function adminRecordingRoutes(app, { database, recordings, store }) {
  app.addHook('preHandler', app.authenticateRequest); app.addHook('preHandler', requireRole('ADMIN'));
  app.get('/admin/recordings', async r => ({ success: true, data: { recordings: (await recordings.list(r.query)).map(publicRecording) } }));
  app.get('/admin/recordings/:id', async r => ({ success: true, data: { recording: publicRecording(await recordings.get(r.params.id)) } }));
  // Same monitoring data, accessible with the existing opaque ADMIN session.
  app.get('/admin/transcription-logs', async () => ({ success: true, data: { logs: store.list(await recordings.readAttemptHistory?.().catch(() => []) || []) } }));
  app.get('/admin/recordings/:id/audio', async (r, reply) => {
    if (!recordings.enabled) audioError('AUDIO_STORAGE_DISABLED');
    const row = await recordings.get(r.params.id);
    if (row.deletedAt || ['DELETING','DELETED'].includes(row.status)) audioError('RECORDING_AUDIO_DELETED',410);
    const info = await recordings.storage.getMetadata(row.storageKey);
    if (!info || info.sizeBytes !== row.sizeBytes) audioError('AUDIO_STORAGE_READ_FAILED');
    reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').header('Accept-Ranges','bytes').type(row.mimeType);
    const range = parseAudioRange(r.headers.range, info.sizeBytes);
    if (range === false) return reply.code(416).header('Content-Range',`bytes */${info.sizeBytes}`).send();
    const stream = await recordings.storage.getStream(row.storageKey, range || {});
    try { await audit(database, r.user.id, 'ADMIN_AUDIO_ACCESSED', 'AudioRecording', row.id, { recordingId: row.recordingId, audioRecordingId: row.id }); }
    catch (e) { stream.destroy(); throw e; }
    if (range) reply.code(206).header('Content-Range',`bytes ${range.start}-${range.end}/${info.sizeBytes}`).header('Content-Length',range.end-range.start+1);
    else reply.header('Content-Length',info.sizeBytes);
    return reply.send(stream);
  });
}
