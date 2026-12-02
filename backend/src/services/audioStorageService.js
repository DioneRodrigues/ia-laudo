import { constants, createReadStream } from 'node:fs';
import { access, mkdir, lstat, open, realpath, rename, unlink, copyFile, chmod } from 'node:fs/promises';
import { resolve, join, dirname, isAbsolute } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { fail } from './authService.js';
export const AUDIO_FORMATS = new Map([['audio/webm', 'webm'], ['audio/ogg', 'ogg'], ['audio/wav', 'wav'], ['audio/x-wav', 'wav'], ['audio/mp4', 'mp4'], ['audio/mpeg', 'mp3']]);
export function audioError(code, status = 503) { fail(code, { AUDIO_STORAGE_DISABLED: 'Armazenamento de áudio desabilitado.', AUDIO_STORAGE_UNAVAILABLE: 'Armazenamento de áudio indisponível.', AUDIO_STORAGE_WRITE_FAILED: 'Falha ao preservar áudio no servidor.', AUDIO_STORAGE_READ_FAILED: 'Falha ao ler áudio no servidor.', AUDIO_STORAGE_DELETE_FAILED: 'Falha ao remover áudio.', AUDIO_FILE_TOO_LARGE: 'O áudio excedeu o limite permitido.', AUDIO_MIME_NOT_ALLOWED: 'Formato de áudio não permitido.', RECORDING_OWNERSHIP_CONFLICT: 'Identificador de gravação indisponível para esta sessão.', RECORDING_CONTENT_MISMATCH: 'O conteúdo difere da gravação original.', RECORDING_NOT_FOUND: 'Gravação não encontrada.', RECORDING_AUDIO_DELETED: 'Áudio removido pela política de retenção.', RECORDING_PROCESSING: 'Esta gravação já está sendo processada.' }[code] || 'Dados da gravação inválidos.', status); }
export function audioConfig(env = process.env) {
  const flag = env.SERVER_AUDIO_STORAGE_ENABLED ?? 'false';
  if (!['true', 'false'].includes(String(flag))) throw new Error('SERVER_AUDIO_STORAGE_ENABLED_INVALID');
  const enabled = String(flag) === 'true', driver = env.AUDIO_STORAGE_DRIVER || 'filesystem';
  const retentionDays = Number(env.AUDIO_RETENTION_DAYS ?? 30), maxMB = Number(env.AUDIO_MAX_FILE_SIZE_MB ?? 50);
  if (driver !== 'filesystem' || !Number.isInteger(retentionDays) || retentionDays < 0 || retentionDays > 36500 || !Number.isFinite(maxMB) || maxMB <= 0 || maxMB > 1000) throw new Error('AUDIO_STORAGE_CONFIG_INVALID');
  const root = env.AUDIO_STORAGE_PATH || '/data/eden-voice/audio';
  if (!isAbsolute(root)) throw new Error('AUDIO_STORAGE_PATH_MUST_BE_ABSOLUTE');
  return { enabled, driver, root, retentionDays, maxBytes: Math.floor(maxMB * 1024 * 1024) };
}
export async function hashFile(path) { const hash = createHash('sha256'); for await (const chunk of createReadStream(path)) hash.update(chunk); return hash.digest('hex'); }
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const keyPattern = new RegExp(`^\\d{4}/\\d{2}/${uuid}/${uuid}\\.(webm|ogg|wav|mp4|mp3)$`, 'i');
export function createAudioStorageService(config) {
  let root = resolve(config.root);
  async function pathFor(key, create = false) {
    if (typeof key !== 'string' || !keyPattern.test(key)) audioError('AUDIO_STORAGE_UNAVAILABLE');
    const parts = key.split('/'); let current = root;
    const rootInfo = await lstat(root); if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) throw new Error('UNSAFE_STORAGE_ROOT');
    for (const part of parts.slice(0, -1)) {
      current = join(current, part);
      if (create) await mkdir(current, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
      const info = await lstat(current); if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('UNSAFE_STORAGE_DIRECTORY');
    }
    return join(current, parts.at(-1));
  }
  const requireEnabled = () => { if (!config.enabled) audioError('AUDIO_STORAGE_DISABLED'); };
  async function getMetadata(key, withHash = false) {
    requireEnabled(); let file;
    try {
      const path = await pathFor(key); file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      const info = await file.stat(); if (!info.isFile()) throw new Error('NOT_FILE');
      let sha256;
      if (withHash) { const hash = createHash('sha256'); for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk); sha256 = hash.digest('hex'); }
      return { sizeBytes: info.size, sha256 };
    } catch (e) { if (e.code === 'ENOENT') return null; audioError('AUDIO_STORAGE_READ_FAILED'); }
    finally { await file?.close(); }
  }
  return {
    config,
    async initialize() {
      if (!config.enabled) return;
      let probe;
      try { await mkdir(root, { recursive: true, mode: 0o700 }); root = await realpath(root);
        probe = join(root, `.health-${randomUUID()}`); const f = await open(probe, 'wx', 0o600);
        try { await f.writeFile('eden-voice'); await f.sync(); } finally { await f.close(); }
        const check = await open(probe, 'r'); try { if ((await check.readFile('utf8')) !== 'eden-voice') throw new Error('READ_FAILED'); } finally { await check.close(); }
      } catch { audioError('AUDIO_STORAGE_UNAVAILABLE'); }
      finally { if (probe) await unlink(probe).catch(() => {}); }
    },
    async health() { if (!config.enabled) return { enabled: false, status: 'disabled' }; try { await access(root, constants.R_OK | constants.W_OK | constants.X_OK); return { enabled: true, status: 'ok' }; } catch { return { enabled: true, status: 'unavailable' }; } },
    getMetadata,
    exists: async key => !!await getMetadata(key),
    async save(key, source, expectedHash) {
      requireEnabled(); let temp;
      try {
        const path = await pathFor(key, true), previous = await getMetadata(key, true);
        if (previous) { if (previous.sha256 !== expectedHash) audioError('RECORDING_CONTENT_MISMATCH', 409); return previous; }
        temp = join(dirname(path), `.tmp-${randomUUID()}`);
        await copyFile(source, temp, constants.COPYFILE_EXCL); await chmod(temp, 0o600);
        const f = await open(temp, 'r+'); try { await f.sync(); } finally { await f.close(); }
        if (await hashFile(temp) !== expectedHash) audioError('AUDIO_STORAGE_WRITE_FAILED');
        // Called under the PostgreSQL recording row lock: no concurrent writer can replace this key.
        await rename(temp, path); temp = null;
        return await getMetadata(key, true);
      } catch (e) { if (e.publicError) throw e; audioError('AUDIO_STORAGE_WRITE_FAILED'); }
      finally { if (temp) await unlink(temp).catch(() => {}); }
    },
    async getStream(key, range = {}) {
      requireEnabled(); let file;
      try { file = await open(await pathFor(key), constants.O_RDONLY | constants.O_NOFOLLOW); if (!(await file.stat()).isFile()) throw new Error('NOT_FILE'); return file.createReadStream({ ...range, autoClose: true }); }
      catch { await file?.close(); audioError('AUDIO_STORAGE_READ_FAILED'); }
    },
    async delete(key) { requireEnabled(); try { const path = await pathFor(key); const info = await lstat(path); if (!info.isFile() || info.isSymbolicLink()) throw new Error('UNSAFE_FILE'); await unlink(path); } catch (e) { if (e.code !== 'ENOENT') audioError('AUDIO_STORAGE_DELETE_FAILED'); } },
  };
}
