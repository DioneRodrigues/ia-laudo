import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createAudioStorageService, audioConfig, hashFile } from '../src/services/audioStorageService.js';
import { parseAudioRange } from '../src/routes/adminRecordings.js';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'eden-audio-storage-')); t.after(() => rm(root,{recursive:true,force:true}));
  const storage = createAudioStorageService({ ...audioConfig(), enabled:true, root }); await storage.initialize();
  const source = join(root,'source'); await writeFile(source,'test-audio');
  const key = `2026/12/${randomUUID()}/${randomUUID()}.webm`; return { root, source, key, storage };
}
test('1,5,6,7 arquivo atômico, hash, repetição e stream Range',async t => {
  const f = await fixture(t), sha = await hashFile(f.source);
  assert.equal(sha,createHash('sha256').update('test-audio').digest('hex'));
  await f.storage.save(f.key,f.source,sha); await f.storage.save(f.key,f.source,sha);
  assert.deepEqual(await f.storage.getMetadata(f.key,true), { sizeBytes:10,sha256:sha });
  assert.equal(await readFile(join(f.root,f.key),'utf8'),'test-audio');
  let content=''; for await (const chunk of await f.storage.getStream(f.key,{start:2,end:5})) content+=chunk.toString(); assert.equal(content,'st-a');
  assert.equal((await readdir(join(f.root,f.key.split('/').slice(0,-1).join('/')))).length,1);
});
test('27 erro de escrita limpa temporário e não publica arquivo incompleto',async t => {
  const f = await fixture(t);
  await assert.rejects(f.storage.save(f.key,f.source,'wrong-hash'), {code:'AUDIO_STORAGE_WRITE_FAILED'});
  assert.equal(await f.storage.exists(f.key),false);
  assert.deepEqual(await readdir(join(f.root,f.key.split('/').slice(0,-1).join('/'))),[]);
});
test('28–29 traversal, caminho absoluto e symlinks são recusados',async t => {
  const f=await fixture(t);
  for(const key of ['../../outside','/etc/passwd','2026/12/../../data.webm',f.key.replace('.webm','.html')]) await assert.rejects(f.storage.save(key,f.source,await hashFile(f.source)));
  const other=await mkdtemp(join(tmpdir(),'eden-audio-outside-'));t.after(()=>rm(other,{recursive:true,force:true}));
  await symlink(other,join(f.root,'2026'));
  await assert.rejects(f.storage.save(f.key,f.source,await hashFile(f.source)),{code:'AUDIO_STORAGE_WRITE_FAILED'});
  assert.deepEqual(await readdir(other),[]);
});
test('12 startup falha cedo; health sem arquivos por request; storage desligado',async t => {
  const f=await fixture(t); const before=await readdir(f.root);
  assert.equal((await f.storage.health()).status,'ok');assert.deepEqual(await readdir(f.root),before);
  await assert.rejects(createAudioStorageService({...audioConfig(),enabled:true,root:f.source}).initialize(),{code:'AUDIO_STORAGE_UNAVAILABLE'});
  const disabled=createAudioStorageService({...audioConfig(),enabled:false,root:join(f.root,'no-create')});await disabled.initialize();
  assert.equal((await disabled.health()).status,'disabled');await assert.rejects(disabled.getStream(f.key),{code:'AUDIO_STORAGE_DISABLED'});
});
test('Range correto para fechado, aberto, sufixo, inválido e múltiplo',()=>{
  assert.deepEqual(parseAudioRange('bytes=2-5',10),{start:2,end:5});assert.deepEqual(parseAudioRange('bytes=7-',10),{start:7,end:9});
  assert.deepEqual(parseAudioRange('bytes=-3',10),{start:7,end:9});assert.deepEqual(parseAudioRange('bytes=0-999',10),{start:0,end:9});
  for(const r of ['bytes=10-','bytes=-0','bytes=5-3','bytes=0-1,3-4','x=1-2','bytes=-'])assert.equal(parseAudioRange(r,10),false,r);
});
test('configuração: limites válidos e flag sem fallback silencioso',()=>{
  assert.equal(audioConfig({}).enabled,false); assert.equal(audioConfig({AUDIO_RETENTION_DAYS:'0'}).retentionDays,0);
  for(const env of [{AUDIO_STORAGE_DRIVER:'s3'},{SERVER_AUDIO_STORAGE_ENABLED:'yes'},{AUDIO_RETENTION_DAYS:'-1'},{AUDIO_MAX_FILE_SIZE_MB:'0'},{AUDIO_STORAGE_PATH:'relative'}])assert.throws(()=>audioConfig(env));
});

test('AudioRecording persiste nome sem patientId e preserva o nome em uploads posteriores', async t => {
  const { createAudioRecordingService, publicRecording } = await import('../src/services/audioRecordingService.js');
  const { source, storage } = await fixture(t);
  let row;
  const database = {
    $transaction: async operation => operation(database),
    $queryRaw: async () => [],
    auditEvent: { create: async () => {} },
    audioRecording: {
      findUnique: async () => row,
      create: async ({ data }) => (row = { ...data, status: 'RECEIVED' }),
      update: async ({ data }) => (row = { ...row, ...data }),
    },
  };
  const recordings = createAudioRecordingService(database, storage);
  const input = { recordingId: randomUUID(), user: { id: randomUUID() }, filePath: source,
    mimeType: 'audio/webm', sizeBytes: 10, durationMs: 1000, exam: { name: 'Abdome total' } };
  assert.equal((await recordings.persist({ ...input, patientName: ' Maria da Silva ' })).patientName, 'Maria da Silva');
  for (const patientName of [null, undefined, '', 'Outro nome']) {
    const saved = await recordings.persist({ ...input, patientName });
    assert.equal(publicRecording(saved).patient.name, 'Maria da Silva');
  }
  await assert.rejects(recordings.persist({ ...input, user: { id: randomUUID() }, patientName: 'Outro nome' }),
    error => error.code === 'RECORDING_OWNERSHIP_CONFLICT');
});
