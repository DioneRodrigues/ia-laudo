import { createDatabase } from '../src/database/client.js';
import { audioConfig, createAudioStorageService } from '../src/services/audioStorageService.js';
import { createAudioRetentionService } from '../src/services/audioRetentionService.js';
const args = process.argv.slice(2);
if (args.length !== 1 || !['--dry-run','--execute'].includes(args[0])) {
  console.error('Uso: npm run audio:cleanup -- --dry-run | --execute'); process.exitCode = 1;
} else {
  let database;
  try {
    database = await createDatabase(); if (!database) throw new Error('DATABASE_NOT_CONFIGURED');
    const storage = createAudioStorageService(audioConfig());
    if (args[0] === '--execute') await storage.initialize();
    const result = await createAudioRetentionService(database, storage).cleanupExpiredRecordings({ execute: args[0] === '--execute', report: row => console.info(JSON.stringify(row)) });
    console.info(JSON.stringify(result)); if (result.failed) process.exitCode = 1;
  } catch (e) { console.error(e.publicError ? e.code : 'AUDIO_CLEANUP_FAILED'); process.exitCode = 1; }
  finally { await database?.$disconnect(); }
}
