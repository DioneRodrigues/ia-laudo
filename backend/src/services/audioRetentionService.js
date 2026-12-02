import { audit } from './authService.js';
import { lockedRecording } from './audioRecordingService.js';
import { audioError } from './audioStorageService.js';
export function createAudioRetentionService(database, storage, { now = () => new Date() } = {}) {
  const expired = () => ({ deletedAt: null, retentionUntil: { not: null, lte: now() }, OR: [{ processingUntil: null }, { processingUntil: { lte: now() } }] });
  const service = {
    async findExpiredRecordings({ cursor, take = 100 } = {}) {
      return database.audioRecording.findMany({ where: { ...expired(), ...(cursor ? { id: { gt: cursor } } : {}) }, orderBy: { id: 'asc' }, take });
    },
    async deleteExpiredRecording(id) {
      if (!storage.config.enabled) audioError('AUDIO_STORAGE_DISABLED');
      // Durable deletion intent: a crash or DB/audit failure after unlink is retried safely.
      const claimed = await database.$transaction(async tx => {
        const row = await lockedRecording(tx, id);
        if (!row || row.deletedAt || !row.retentionUntil || row.retentionUntil > now() || row.processingUntil > now()) return null;
        return tx.audioRecording.update({ where: { id }, data: { status: 'DELETING', deleteReason: 'RETENTION' } });
      });
      if (!claimed) return false;
      await storage.delete(claimed.storageKey);
      return database.$transaction(async tx => {
        const row = await lockedRecording(tx, id); if (row.deletedAt) return false;
        await tx.audioRecording.update({ where: { id }, data: { status: 'DELETED', deletedAt: now(), processingToken: null, processingUntil: null } });
        await audit(tx, null, 'RECORDING_DELETED_RETENTION', 'AudioRecording', id, { recordingId: row.recordingId, sizeBytes: row.sizeBytes, retentionUntil: row.retentionUntil.toISOString() });
        return true;
      });
    },
    async cleanupExpiredRecordings({ execute = false, report = () => {} } = {}) {
      let cursor, count = 0, sizeBytes = 0, deleted = 0, failed = 0;
      for (;;) {
        const rows = await service.findExpiredRecordings({ cursor }); if (!rows.length) break;
        for (const row of rows) {
          count++; sizeBytes += row.sizeBytes; report({ id: row.id, recordingId: row.recordingId, sizeBytes: row.sizeBytes });
          if (execute) { try { if (await service.deleteExpiredRecording(row.id)) deleted++; } catch (e) { failed++; report({ id: row.id, code: e.publicError ? e.code : 'AUDIO_STORAGE_DELETE_FAILED' }); } }
        }
        cursor = rows.at(-1).id;
      }
      return { dryRun: !execute, count, sizeBytes, deleted, failed };
    },
  }; return service;
}
