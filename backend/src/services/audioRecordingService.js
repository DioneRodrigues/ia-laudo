import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { audit, transaction } from './authService.js';
import { AUDIO_FORMATS, audioError, hashFile } from './audioStorageService.js';
export function recordingId(value) { if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) audioError('RECORDING_ID_INVALID', 400); return value.toLowerCase(); }
export function publicRecording(row) { return { id: row.id, audioRecordingId: row.id, recordingId: row.recordingId, doctorUserId: row.doctorUserId, doctor: row.doctor ? { id: row.doctor.id, name: row.doctor.name } : undefined,
  persisted: !['RECEIVED','DELETING','DELETED'].includes(row.status), sizeBytes: row.sizeBytes, mimeType: row.mimeType, durationMs: row.durationMs, sha256: row.sha256,
  patient: { name: row.patientName ?? null }, status: row.status, createdAt: row.createdAt, retentionUntil: row.retentionUntil, deletedAt: row.deletedAt, deleteReason: row.deleteReason, exam: { name: row.examName, contextId: row.examContextId } }; }
export async function lockedRecording(tx, id) { await tx.$queryRaw`SELECT "id" FROM "AudioRecording" WHERE "id" = ${id}::uuid FOR UPDATE`; return tx.audioRecording.findUnique({ where: { id } }); }
export function createAudioRecordingService(database, storage, { now = () => new Date() } = {}) {
  const enabled = storage.config.enabled;
  const available = () => { if (!enabled) audioError('AUDIO_STORAGE_DISABLED'); if (!database) audioError('AUDIO_STORAGE_UNAVAILABLE'); };
  return {
    enabled, storage,
    async persist({ recordingId: supplied, user, filePath, mimeType, sizeBytes, durationMs, originalFilename, exam, patientName }) {
      available(); const id = recordingId(supplied);
      if (!user?.id) audioError('AUTH_REQUIRED', 401);
      mimeType = mimeType.split(';')[0].toLowerCase(); const extension = AUDIO_FORMATS.get(mimeType);
      if (!extension) audioError('AUDIO_MIME_NOT_ALLOWED', 415);
      if (sizeBytes > storage.config.maxBytes) audioError('AUDIO_FILE_TOO_LARGE', 413);
      const sha256 = await hashFile(filePath), createdAt = now();
      let row = await database.audioRecording.findUnique({ where: { recordingId: id } });
      if (!row) {
        const audioId = randomUUID();
        const data = { id: audioId, recordingId: id, doctorUserId: user.id, storageKey: `${createdAt.getUTCFullYear()}/${String(createdAt.getUTCMonth()+1).padStart(2,'0')}/${user.id}/${audioId}.${extension}`,
          originalFilename: originalFilename ? basename(originalFilename.replaceAll('\\', '/')).slice(0,255) : null, mimeType, sizeBytes, sha256,
          durationMs: Number.isFinite(durationMs) ? Math.max(0, Math.min(Math.round(durationMs), 36000000)) : null,
          patientName: typeof patientName === 'string' ? patientName.trim().slice(0, 500) || null : null,
          examName: typeof exam?.name === 'string' ? exam.name.slice(0,1000) : null, examContextId: exam?.contextId || null, createdAt,
          retentionUntil: storage.config.retentionDays === 0 ? null : new Date(createdAt.getTime() + storage.config.retentionDays * 86400000) };
        try { row = await transaction(database, async tx => { const r = await tx.audioRecording.create({ data }); await audit(tx, user.id, 'AUDIO_RECORDING_RECEIVED', 'AudioRecording', r.id, { recordingId: id, sizeBytes, mimeType }); return r; }); }
        catch (e) { if (e.code !== 'P2002') throw e; row = await database.audioRecording.findUnique({ where: { recordingId: id } }); }
      }
      if (row.doctorUserId !== user.id) {
        await audit(database, user.id, 'RECORDING_OWNERSHIP_CONFLICT', 'AudioRecording', null, { recordingId: id });
        audioError('RECORDING_OWNERSHIP_CONFLICT', 409);
      }
      if (row.sha256 !== sha256 || row.sizeBytes !== sizeBytes || row.mimeType !== mimeType) audioError('RECORDING_CONTENT_MISMATCH', 409);
      return database.$transaction(async tx => {
        const current = await lockedRecording(tx, row.id);
        if (current.deletedAt || ['DELETING','DELETED'].includes(current.status)) audioError('RECORDING_AUDIO_DELETED', 410);
        const stored = await storage.save(current.storageKey, filePath, sha256);
        if (!stored || stored.sha256 !== sha256 || stored.sizeBytes !== sizeBytes) audioError('AUDIO_STORAGE_WRITE_FAILED');
        const result = await tx.audioRecording.update({ where: { id: row.id }, data: ['RECEIVED','FAILED'].includes(current.status) ? { status: 'STORED' } : {} });
        if (current.status === 'RECEIVED') await audit(tx, user.id, 'AUDIO_RECORDING_STORED', 'AudioRecording', row.id, { recordingId: id, sizeBytes });
        return result;
      }, { timeout: 120000 });
    },
    async startProcessing(id, token) {
      return database.$transaction(async tx => {
        const row = await lockedRecording(tx, id);
        if (row.deletedAt || ['DELETED','DELETING'].includes(row.status)) audioError('RECORDING_AUDIO_DELETED', 410);
        if (row.processingUntil > now()) audioError('RECORDING_PROCESSING', 409);
        return tx.audioRecording.update({ where: { id }, data: { status: 'PROCESSING', processingToken: token, processingUntil: new Date(now().getTime() + 10 * 60000) } });
      });
    },
    async finishProcessing(id, token, failed, exam) {
      await database.audioRecording.updateMany({ where: { id, processingToken: token, status: 'PROCESSING', deletedAt: null }, data: { status: failed ? 'FAILED' : 'PROCESSED', processingUntil: null, ...(exam ? { examContextId: exam.contextId } : {}) } });
      return database.audioRecording.findUnique({ where: { id } });
    },
    async auditAttempt(row, { logId, attempt, error, diagnostics, status, processing, displayMetadata }) {
      // The status callback receives the public recording from the log store.
      const recording = row.audioRecordingId ? row : publicRecording(row);
      const metadata = JSON.parse(JSON.stringify({ logId, recording, attempt, error, diagnostics, status, processing, ...displayMetadata }));
      await audit(database, row.doctorUserId, 'AUDIO_PROCESSING_ATTEMPT', 'AudioRecording', row.id, metadata);
    },
    async readAttemptHistory() {
      if (!database?.auditEvent || !enabled) return [];
      const rows = await database.auditEvent.findMany({
        where: { action: 'AUDIO_PROCESSING_ATTEMPT', entityType: 'AudioRecording' },
        orderBy: { createdAt: 'desc' }, take: 500,
        select: { metadata: true, createdAt: true, actorUserId: true, actor: { select: { name: true, login: true } } },
      });
      const recordingIds = [...new Set(rows.map(row => row.metadata?.recording?.recordingId)
        .filter(id => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)))];
      const recordings = recordingIds.length ? await database.audioRecording.findMany({
        where: { recordingId: { in: recordingIds } },
        select: { recordingId: true, doctorUserId: true, examName: true, patientName: true },
      }) : [];
      const canonical = new Map(recordings.map(row => [`${row.doctorUserId}:${row.recordingId}`, row]));
      return rows.filter(row => row.actorUserId && row.metadata?.recording?.recordingId).map(row => {
        const { logId, recording, attempt, error, diagnostics, status, processing } = row.metadata;
        const stored = canonical.get(`${row.actorUserId}:${recording.recordingId}`);
        const serverAudio = { ...recording, patient: { name: stored?.patientName ?? recording.patient?.name },
          exam: { ...recording.exam, name: stored?.examName ?? recording.exam?.name } };
        return { id: logId, serverAudio, recordingId: recording.recordingId, doctorUserId: row.actorUserId,
          doctorName: row.actor?.name, doctorLogin: row.actor?.login, timestamp: recording.createdAt,
          audioSha256: recording.sha256, attemptTimestamp: row.createdAt.toISOString(),
          patient: row.metadata.patient, exam: { ...recording.exam, ...row.metadata.exam,
            name: stored?.examName?.trim() || row.metadata.exam?.name?.trim() || recording.exam?.name },
          examSnapshot: row.metadata.identityAtStart ?? row.metadata.examSnapshot,
          identityAtStop: row.metadata.identityAtStop, examIdentityInvalidation: row.metadata.examIdentityInvalidation,
          audio: { durationSeconds: recording.durationMs / 1000, sizeBytes: recording.sizeBytes, diagnostics },
          status: status || (error ? 'error' : 'processing'), error, eventId: logId,
          processing: { ...processing, attemptCount: attempt, checkpoints: processing?.checkpoints?.length ? processing.checkpoints : error ? [{ attempt, stage: error.stage, code: error.code,
            status: 'failed', timestamp: row.createdAt.toISOString() }] : [] } };
      });
    },
    async clientResult(id, userId, failed, token) { if (!enabled) return; await database.audioRecording.updateMany({ where: { id, doctorUserId: userId, processingToken: token, deletedAt: null, status: { in: ['PROCESSED','FAILED'] } }, data: { status: failed ? 'FAILED' : 'PROCESSED' } }); },
    async get(id) { if (!database) audioError('AUDIO_STORAGE_UNAVAILABLE'); const row = await database.audioRecording.findUnique({ where: { id: recordingId(id) }, include: { doctor: { select: { id: true, name: true } } } }); if (!row) audioError('RECORDING_NOT_FOUND',404); return row; },
    async list(query = {}) { if (!database) audioError('AUDIO_STORAGE_UNAVAILABLE'); const page = Number(query.page || 1); if (!Number.isSafeInteger(page) || page < 1 || page > 100000) audioError('VALIDATION_ERROR',400);
      return database.audioRecording.findMany({ where: query.recordingId ? { recordingId: recordingId(query.recordingId) } : {}, include: { doctor: { select: { id: true, name: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 50, skip: (page-1)*50 }); },
  };
}
