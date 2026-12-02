import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { createTranscriptionService } from '../src/services/transcriptionService.js';
import { createClinicalSegmentClassifier } from '../src/services/clinicalSegmentClassifier.js';
import { createPromptTemplateService } from '../src/services/promptTemplateService.js';
import { createDoctorAiProfileService } from '../src/services/doctorAiProfileService.js';
import { createMedicalCommandService } from '../src/services/medicalCommandService.js';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/services/passwordService.js';
import { createAudioStorageService, audioConfig, hashFile } from '../src/services/audioStorageService.js';
import { createAudioRecordingService } from '../src/services/audioRecordingService.js';
import { createAudioRetentionService } from '../src/services/audioRetentionService.js';
import { createTranscriptionLogStore } from '../src/services/transcriptionLogStore.js';
import { createTestAudioBlob } from './fixtures/audio.js';
if(!process.env.TEST_DATABASE_URL)throw new Error('Use TEST_DATABASE_URL exclusivo de teste.');
const schema=`phase6_${randomUUID().replaceAll('-','')}`, url=new URL(process.env.TEST_DATABASE_URL);url.searchParams.set('schema',schema);
const db=new PrismaClient({datasourceUrl:url.href});
const bytes=Buffer.from(await createTestAudioBlob().arrayBuffer());
function multipart(id, body=bytes, {mime='audio/wav',filename='../../secret.html',extra={}}={}){
  const chunks=[];for(const [name,value] of Object.entries({recordingId:id,patientContext:'{"examName":"tireoide"}',audioDurationSeconds:'1',...extra}))chunks.push(Buffer.from(`--test\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  chunks.push(Buffer.from(`--test\r\nContent-Disposition: form-data; name="audio"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`),body,Buffer.from('\r\n--test--\r\n'));return Buffer.concat(chunks);
}
test('Fase 6: persistência, retry, RBAC, retenção e admin integrado',async t=>{
  const root=await mkdtemp(join(tmpdir(),'eden-phase6-')),uploads=join(root,'uploads'),files=join(root,'storage');let app;
  t.after(async()=>{await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);await app?.close();await db.$disconnect();await rm(root,{recursive:true,force:true});});
  execFileSync(process.execPath,['node_modules/prisma/build/index.js','migrate','deploy'],{env:{...process.env,DATABASE_URL:url.href},stdio:'pipe'});
  const password='phase6-test-password',passwordHash=await hashPassword(password);
  const [a,b,admin]=await Promise.all(['a','b','admin'].map(login=>db.user.create({data:{login,name:login,passwordHash,role:login==='admin'?'ADMIN':'DOCTOR'}})));
  const config={...audioConfig(),enabled:true,root:files,maxBytes:100000,retentionDays:30};
  const storage=createAudioStorageService(config), logs=createTranscriptionLogStore();let behavior='ok',calls=0;
  await createPromptTemplateService(db).bootstrap();
  await createDoctorAiProfileService(db).update(a.id,{speechNotes:'Utiliza LD para lobo direito.'},admin.id);
  await createMedicalCommandService(db).save({doctorUserId:a.id,actorUserId:admin.id,body:{label:'Cisto pessoal',examContextId:'tireoide',aliases:['cisto simples'],replacement:'FRASE PESSOAL A'}});
  const provider=createTranscriptionService({env:{OPENAI_API_KEY:'fake-only'},logger:{info(){},warn(){}},createClient:()=>({audio:{transcriptions:{create:async()=>{
    if(behavior==='fail')throw new Error('provider failed');if(behavior==='empty')return {text:''};
    return {text:'Cisto simples. Calcular o volume. Lobo direito 4.5 por 3.2 por 1.0.'};
  }}}})});
  const transcribeAudio=async (path,options)=>{calls++;assert.equal((await readFile(path)).length>0,true);
    const persisted=await db.audioRecording.findFirst({where:{status:'PROCESSING'}});assert.ok(persisted);assert.equal(await storage.exists(persisted.storageKey),true);
    return provider(path,options);
  };
  const classifier=createClinicalSegmentClassifier({env:{OPENAI_API_KEY:'fake-only'},createClient:()=>({responses:{create:async request=>({status:'completed',output_text:JSON.stringify({segments:JSON.parse(request.input).segments.map(segment=>({id:segment.id,include:true,reason:'report'}))})})}})});
  app=await buildApp({logger:false,database:db,authRequired:true,audioStorageConfig:config,audioStorage:storage,uploadsDir:uploads,transcribeAudio,transcriptionLogStore:logs,
    medicalCommandSource:'database',promptSource:'database',doctorAiProfileEnabled:true,classifyClinicalSegments:classifier,clinicalFilterConfig:{ENABLE_AI_FILTER:true,TIMEOUT_MS:1000}});
  const request=(method,path,token,payload,headers={})=>app.inject({method,url:path,...(payload?{payload}:{}),headers:{...(token?{authorization:`Bearer ${token}`} : {}),...headers}});
  const login=async login=>{const r=await request('POST','/auth/login',null,{login,password});assert.equal(r.statusCode,200,r.body);return r.json().data.token;};
  const ta=await login('a'),tb=await login('b'),tm=await login('admin');
  const upload=(id,token=ta,body=bytes,options)=>request('POST','/transcribe',token,multipart(id,body,options),{'content-type':'multipart/form-data; boundary=test'});
  const id=randomUUID();let row,first;
  await t.test('1–6 persistir primeiro: metadata, identidade, hash, arquivo e monitoring',async()=>{
    first=await upload(id);assert.equal(first.statusCode,200,first.body);row=await db.audioRecording.findUnique({where:{recordingId:id}});
    assert.equal(row.doctorUserId,a.id);assert.equal(row.sizeBytes,bytes.length);assert.equal(row.durationMs,1000);
    assert.match(row.storageKey,/\.wav$/);assert.ok(!row.storageKey.includes('secret'));assert.equal(row.originalFilename,'secret.html');
    assert.equal(await hashFile(join(files,row.storageKey)),row.sha256);assert.deepEqual(await readFile(join(files,row.storageKey)),bytes);assert.equal(row.status,'PROCESSED');
    assert.equal(first.json().serverAudio.audioRecordingId,row.id);assert.equal(logs.list()[0].recordingId,id);
    assert.ok(!first.body.includes(files));assert.ok(!first.body.includes('storageKey'));
    assert.equal(row.retentionUntil-row.createdAt,30*86400000);
  });
  await t.test('7–9,26 retry idempotente, concorrência, mismatch e ownership',async()=>{
    const again=await upload(id);assert.equal(again.statusCode,200,again.body);assert.equal(again.json().serverAudio.audioRecordingId,row.id);
    assert.equal(await db.audioRecording.count({where:{recordingId:id}}),1);
    assert.equal((await upload(id,ta,Buffer.from('different'))).json().code,'RECORDING_CONTENT_MISMATCH');
    assert.equal((await upload(id,tb)).json().code,'RECORDING_OWNERSHIP_CONFLICT');
    assert.equal(await db.auditEvent.count({where:{action:'RECORDING_OWNERSHIP_CONFLICT'}}),1);
    const concurrent=randomUUID();const responses=await Promise.all([upload(concurrent),upload(concurrent)]);
    assert.ok(responses.every(r=>[200,409].includes(r.statusCode)),responses.map(r=>r.body).join('\n'));
    assert.equal(await db.audioRecording.count({where:{recordingId:concurrent}}),1);
  });
  await t.test('3–4,10–12,27–29 validação, limites, temporários e erro de storage bloqueiam IA',async()=>{
    let before=calls;
    assert.equal((await upload(randomUUID(),ta,bytes,{extra:{doctorUserId:b.id}})).statusCode,400);
    assert.equal((await upload('../../outside')).statusCode,400);
    assert.equal((await upload(randomUUID(),ta,bytes,{extra:{storageKey:'../outside'}})).statusCode,400);
    const large=await upload(randomUUID(),ta,Buffer.alloc(100001));assert.equal(large.statusCode,413);assert.equal(large.json().code,'AUDIO_FILE_TOO_LARGE');
    assert.equal((await upload(randomUUID(),ta,bytes,{mime:'text/html'})).json().code,'AUDIO_MIME_NOT_ALLOWED');
    assert.equal(calls,before);assert.deepEqual(await readdir(uploads),[]);
    const save=storage.save;storage.save=async()=>{throw new Error('private/path/io failure');};
    const failed=await upload(randomUUID());storage.save=save;
    assert.equal(failed.statusCode,503,failed.body);assert.equal(failed.json().code,'AUDIO_STORAGE_WRITE_FAILED');assert.equal(calls,before);assert.ok(!failed.body.includes('private/path'));
    assert.deepEqual(await readdir(uploads),[]);
  });
  await t.test('13–14 erros posteriores não apagam áudio',async()=>{
    for(const mode of ['fail','empty']){behavior=mode;const recordingId=randomUUID();const r=await upload(recordingId);assert.ok(r.statusCode>=400,r.body);
      const saved=await db.audioRecording.findUnique({where:{recordingId}});assert.equal(saved.status,'FAILED');assert.equal(await storage.exists(saved.storageKey),true);
      if(mode==='empty')assert.equal(r.json().code,'TRANSCRIPTION_EMPTY');
    }behavior='ok';
  });
  await t.test('15–19 stream/Ranges, acesso ADMIN, auditoria, paths privados e health',async()=>{
    const path=`/admin/recordings/${row.id}/audio`;
    assert.equal((await request('GET',path)).statusCode,401);assert.equal((await request('GET',path,ta)).statusCode,403);
    const result=await request('GET',path,tm);assert.equal(result.statusCode,200,result.body);assert.deepEqual(result.rawPayload,bytes);assert.equal(result.headers['cache-control'],'private, no-store');
    const ranged=await request('GET',path,tm,null,{range:'bytes=2-9'});assert.equal(ranged.statusCode,206);assert.deepEqual(ranged.rawPayload,bytes.subarray(2,10));assert.equal(ranged.headers['content-range'],`bytes 2-9/${bytes.length}`);
    const invalid=await request('GET',path,tm,null,{range:'bytes=999999-'});assert.equal(invalid.statusCode,416);
    assert.equal(await db.auditEvent.count({where:{action:'ADMIN_AUDIO_ACCESSED',entityId:row.id}}),2);
    const info=await request('GET',`/admin/recordings/${row.id}`,tm);assert.equal(info.json().data.recording.doctor.name,'a');assert.ok(!info.body.includes('storageKey'));
    assert.equal((await request('GET','/health/audio-storage')).json().audioStorage.status,'ok');
  });
  await t.test('integrado: admin abre monitoramento e reproduz o áudio original com Bearer',async()=>{
    const origin=await app.listen({port:0,host:'127.0.0.1'}),browser=await chromium.launch({channel:'chrome',headless:true});
    let browserRecordingId;
    try{
      const dictation=await browser.newPage();await dictation.goto(`${origin}/health`);
      await dictation.evaluate(()=>{document.body.replaceChildren();const editor=document.createElement('div');editor.id='editor';document.body.append(editor);});
      const editorBundle=await build({entryPoints:[fileURLToPath(new URL('./fixtures/editor.js',import.meta.url))],bundle:true,write:false,format:'iife'});
      await dictation.addScriptTag({content:editorBundle.outputFiles[0].text});
      for(const script of ['content/config.js','utils/errorMessages.js','storage/audioStore.js','background/apiBridge.js','content/apiClient.js','content/edenEditor.js','services/recordingProcessor.js'])await dictation.addScriptTag({path:fileURLToPath(new URL(`../../extension/${script}`,import.meta.url))});
      await dictation.addScriptTag({content:`window.createTestAudioBlob = ${createTestAudioBlob.toString()};`});
      const result=await dictation.evaluate(async ({origin,token,user})=>{
        const EV=EdenVoice;EV.CONFIG={...EV.CONFIG,API_BASE_URL:origin,AUTO_SUBMIT:false};
        EV.Auth={getCurrentUser:()=>user,canAccess:()=>true,getState:()=>({state:'authenticated',user}),validateSession:async()=>({state:'authenticated',user})};
        EV.LogStore={saveLog:async()=>{}};EV.getPatientContext=()=>({patientName:'Paciente teste',examName:'Tireoide'});
        const extensionId='abcdefghijklmnopabcdefghijklmnop';
        const bridge=EdenVoiceApiBridge.createHandler({apiBaseUrl:origin,extensionId,getRecording:EV.AudioStore.getRecording,fetchImpl:(url,options)=>fetch(url,{...options,headers:{...options.headers,Authorization:`Bearer ${token}`}})});
        EV.AudioBroker={call:(_type,message)=>bridge.handle(message,{id:extensionId})};
        const id=crypto.randomUUID(),now=new Date().toISOString();
        await EV.AudioStore.saveRecording({id,ownerUserId:user.id,createdAt:now,updatedAt:now,status:'pending',patient:{name:'Paciente teste'},exam:{name:'Tireoide'},recording:{startedAt:now,finishedAt:now},
          audio:{blob:createTestAudioBlob(),durationSeconds:1,diagnostics:{valid:true,status:'ok'}},processing:{},transcription:{},insertion:{}});
        const processed=await EV.RecordingProcessor.processRecording(id);
        return {id,status:processed.status,error:processed.processing.lastError,text:document.querySelector('.tiptap').textContent,blobSize:(await EV.AudioStore.getRecording(id)).audio.blob.size};
      },{origin,token:ta,user:{id:a.id,role:'DOCTOR',name:a.name}});
      assert.equal(result.status,'success',JSON.stringify(result));assert.ok(result.text.includes('FRASE PESSOAL A'));assert.equal(result.blobSize,bytes.length);browserRecordingId=result.id;
      const linked=logs.list().find(log=>log.recordingId===result.id);assert.ok(linked);assert.equal(linked.aiConfiguration.transcription.promptVersion,1);assert.equal(linked.aiConfiguration.clinicalFilter.promptVersion,1);
      assert.equal(linked.commands[0].doctorUserId,a.id);assert.ok(linked.measurements.some(m=>m.volume>0));assert.equal(linked.serverAudio.persisted,true);
      await dictation.close();
      const page=await browser.newPage();page.setDefaultTimeout(8000);await page.goto(`${origin}/admin`);await page.locator('#command-management > summary').click();
      await page.locator('#command-login input[name=login]').fill('admin');await page.locator('#command-login input[name=password]').fill(password);await page.locator('#command-login button').click();
      await page.locator('#dashboard').waitFor({state:'visible'});
      await page.getByText('Áudios recebidos no servidor',{exact:true}).click();await page.locator('#audio-library-refresh').click();
      const card=page.locator('#audio-library details').filter({hasText:browserRecordingId});await card.locator('summary').click();await card.getByRole('button',{name:'Reproduzir',exact:true}).click();
      await card.locator('audio').waitFor();await page.waitForFunction(()=>document.querySelector('#audio-library audio')?.readyState>=2);
      assert.equal(await card.locator('audio').evaluate(n=>n.duration),1);
      await page.locator('#command-logout').click();await page.locator('#command-login').waitFor({state:'visible'});assert.equal(await page.locator('#audio-library audio').count(),0);
    }finally{await browser.close();}
  });
  await t.test('20–24 retenção: dry-run, execute, tombstone, audit e áudio deletado',async()=>{
    const now=new Date(row.retentionUntil.getTime()+1000),retention=createAudioRetentionService(db,storage,{now:()=>now});
    const before=await db.audioRecording.count(),dry=await retention.cleanupExpiredRecordings();assert.ok(dry.count>0);assert.equal(dry.deleted,0);assert.equal(await storage.exists(row.storageKey),true);
    const done=await retention.cleanupExpiredRecordings({execute:true});assert.ok(done.deleted>0);assert.equal(done.failed,0);assert.equal(await storage.exists(row.storageKey),false);assert.equal(await db.audioRecording.count(),before);
    const tombstone=await db.audioRecording.findUnique({where:{id:row.id}});assert.equal(tombstone.status,'DELETED');assert.equal(tombstone.deleteReason,'RETENTION');assert.ok(tombstone.deletedAt);
    assert.equal(await db.auditEvent.count({where:{action:'RECORDING_DELETED_RETENTION',entityId:row.id}}),1);
    assert.equal((await request('GET',`/admin/recordings/${row.id}/audio`,tm)).statusCode,410);
    assert.equal((await upload(id)).json().code,'RECORDING_AUDIO_DELETED');
    assert.equal((await retention.cleanupExpiredRecordings({execute:true})).deleted,0);
  });
  await t.test('retention=0, proteção de PROCESSING e recuperação após crash entre file e DB',async()=>{
    const source=join(root,'source.wav');await writeFile(source,bytes);
    const noExpiryStorage=createAudioStorageService({...config,retentionDays:0});await noExpiryStorage.initialize();
    const service=createAudioRecordingService(db,noExpiryStorage);const rid=randomUUID();
    const saved=await service.persist({recordingId:rid,user:a,filePath:source,mimeType:'audio/wav',sizeBytes:bytes.length});assert.equal(saved.retentionUntil,null);
    const lease=await service.startProcessing(saved.id,randomUUID());await db.audioRecording.update({where:{id:saved.id},data:{retentionUntil:new Date(Date.now()-1000)}});
    assert.equal(await createAudioRetentionService(db,storage).deleteExpiredRecording(saved.id),false);
    await service.finishProcessing(saved.id,lease.processingToken,true);
    await db.audioRecording.update({where:{id:saved.id},data:{status:'RECEIVED'}}); // durable file survived a metadata rollback
    const retry=await service.persist({recordingId:rid,user:a,filePath:source,mimeType:'audio/wav',sizeBytes:bytes.length});assert.equal(retry.id,saved.id);assert.equal(retry.status,'STORED');
    assert.equal(await db.audioRecording.count({where:{recordingId:rid}}),1);
  });
  await t.test('consistência: falha DB depois de rename e depois de unlink recupera sem duplicar',async()=>{
    const source=join(root,'source.wav'),service=createAudioRecordingService(db,storage);
    const broken={audioRecording:db.audioRecording,$transaction:(fn,opts)=>db.$transaction(tx=>fn(new Proxy(tx,{get(target,key){return key==='auditEvent'?{create:async args=>{if(['AUDIO_RECORDING_STORED','RECORDING_DELETED_RETENTION'].includes(args.data.action))throw new Error('audit unavailable');return target.auditEvent.create(args);}}:target[key];}})),opts)};
    const rid=randomUUID(),input={recordingId:rid,user:a,filePath:source,mimeType:'audio/wav',sizeBytes:bytes.length};
    await assert.rejects(createAudioRecordingService(broken,storage).persist(input),/audit unavailable/);
    const reserved=await db.audioRecording.findUnique({where:{recordingId:rid}});assert.equal(reserved.status,'RECEIVED');assert.equal(await storage.exists(reserved.storageKey),true);
    const recovered=await service.persist(input);assert.equal(recovered.id,reserved.id);assert.equal(recovered.status,'STORED');
    await db.audioRecording.update({where:{id:reserved.id},data:{retentionUntil:new Date(Date.now()-1000)}});
    await assert.rejects(createAudioRetentionService(broken,storage).deleteExpiredRecording(reserved.id),/audit unavailable/);
    assert.equal((await db.audioRecording.findUnique({where:{id:reserved.id}})).status,'DELETING');assert.equal(await storage.exists(reserved.storageKey),false);
    assert.equal(await createAudioRetentionService(db,storage).deleteExpiredRecording(reserved.id),true);
    assert.equal(await db.auditEvent.count({where:{action:'RECORDING_DELETED_RETENTION',entityId:reserved.id}}),1);
  });
  await t.test('CLI exige modo explícito; dry-run lista sem excluir; execute remove somente expirados',async()=>{
    const env={...process.env,DATABASE_URL:url.href,SERVER_AUDIO_STORAGE_ENABLED:'true',AUDIO_STORAGE_PATH:files,AUDIO_RETENTION_DAYS:'30'};
    const run=args=>execFileSync(process.execPath,['scripts/cleanupAudio.js',...args],{env,encoding:'utf8',stdio:'pipe'});
    assert.throws(()=>run([]),e=>e.status===1);
    const dry=JSON.parse(run(['--dry-run']).trim().split('\n').at(-1));assert.equal(dry.dryRun,true);assert.ok(dry.count>0);
    const candidate=(await createAudioRetentionService(db,storage).findExpiredRecordings())[0];assert.ok(candidate);assert.equal(await storage.exists(candidate.storageKey),true);
    const result=JSON.parse(run(['--execute']).trim().split('\n').at(-1));assert.equal(result.failed,0);assert.ok(result.deleted>0);
    assert.ok((await db.audioRecording.findUnique({where:{id:candidate.id}})).deletedAt);assert.equal(await storage.exists(candidate.storageKey),false);
  });
  await t.test('25 registro antigo sem serverAudio continua legível',()=>{const {id}=logs.begin({});logs.addTranscript(id,{originalText:'antigo',finalText:'antigo'});assert.equal(logs.list().find(l=>l.id===id).serverAudio,undefined);});
});
