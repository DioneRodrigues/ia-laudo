import { audioConfig, createAudioStorageService } from './services/audioStorageService.js';
import { createAudioRecordingService } from './services/audioRecordingService.js';
import { createProcessingContextService } from './services/processingContext.js';
import { createCommandRuntime } from './services/medicalCommandService.js';
import { createAuthService } from './services/authService.js';
import authPlugin from './plugins/auth.js';
import { createDatabase } from './database/client.js';
import databaseHealthRoutes from './routes/databaseHealth.js';
import classifyClinicalSegmentsRoutes from './routes/classifyClinicalSegments.js';
import { classifyClinicalSegments } from './services/clinicalSegmentClassifier.js';
import { clinicalFilterConfig } from './config/clinicalFilter.js';
import Fastify, { LogController } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import transcribeRoutes from './routes/transcribe.js';
import { transcribeAudio } from './services/transcriptionService.js';
import { processMedicalCommands } from './services/commandProcessor.js';
import { createTranscriptionLogStore } from './services/transcriptionLogStore.js';
import adminRoutes from './routes/admin.js';
import medicalCommandRoutes from './routes/medicalCommands.js';

export async function buildApp(options = {}) {
  const storageConfig = options.audioStorageConfig || audioConfig();
  const uploadLimit = storageConfig.enabled ? storageConfig.maxBytes : 20 * 1024 * 1024;
  const app = Fastify({ logger: options.logger === false ? false : { ...(typeof options.logger === 'object' ? options.logger : {}), redact: ['req.headers.authorization', 'headers.authorization', 'req.body', 'body.password', 'password', 'passwordHash', 'token', 'sessionToken', 'tokenHash', 'DATABASE_URL'] }, logController: new LogController({ disableRequestLogging: true }), requestTimeout: 180000, bodyLimit: uploadLimit + 1024 * 1024 });
  const origins = (options.corsOrigin ?? process.env.CORS_ORIGIN ?? 'https://pacs.evacenter.com')
    .split(',').map((value) => value.trim()).filter(Boolean);
  if (!origins.length || origins.includes('*') || origins.includes('null')) throw new Error('CORS_ORIGIN deve conter origens explícitas.');
  const isExtensionOrigin = (origin) => /^chrome-extension:\/\/[a-p]{32}$/u.test(origin || '');
  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    let sameOrigin = false;
    if (origin) {
      try { sameOrigin = new URL(origin).host === request.headers.host; } catch { sameOrigin = false; }
    }
    if (origin && !origins.includes(origin) && !sameOrigin && !isExtensionOrigin(origin)) return reply.code(403).send({ success: false, error: 'Origem não autorizada pelo CORS_ORIGIN.' });
    reply.header('Cache-Control', 'no-store');
    // Compatibilidade com versões do Chrome que usam preflight de rede privada.
    if (origin && (origins.includes(origin) || isExtensionOrigin(origin)) && request.headers['access-control-request-private-network'] === 'true') {
      reply.header('Access-Control-Allow-Private-Network', 'true');
    }
  });
  await app.register(cors, { origin: (origin, callback) => callback(null, origins.includes(origin) || isExtensionOrigin(origin)), methods: ['POST', 'GET', 'PATCH', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization'], credentials: false });
  await app.register(multipart, { limits: { fileSize: uploadLimit, files: 1, fields: 6, parts: 7 } });
  const uploadsDir = options.uploadsDir || fileURLToPath(new URL('../uploads/', import.meta.url));
  await mkdir(uploadsDir, { recursive: true, mode: 0o700 });
  app.get('/health', async () => ({ success: true }));
  const database = options.database !== undefined ? options.database : await createDatabase(options.databaseUrl ?? process.env.DATABASE_URL);
  if (database) app.addHook('onClose', async () => { await database.$disconnect(); });
  await app.register(databaseHealthRoutes, { database });
  const storage = options.audioStorage || createAudioStorageService(storageConfig);
  if (storageConfig.enabled && !database) throw new Error('AUDIO_STORAGE_REQUIRES_DATABASE');
  await storage.initialize();
  if (storageConfig.enabled) {
    try { await database.audioRecording.count(); } catch { throw new Error('AUDIO_STORAGE_DATABASE_UNAVAILABLE_OR_MIGRATION_MISSING'); }
  }
  const recordings = createAudioRecordingService(database, storage);
  app.get('/health/audio-storage', async (_r, reply) => { const status = await storage.health(); return reply.code(status.status === 'unavailable' ? 503 : 200).send({ success: status.status !== 'unavailable', audioStorage: status }); });
  const transcriptionLogStore = options.transcriptionLogStore || createTranscriptionLogStore();
  await app.register(authPlugin, { database, sessionOptions: options.sessionOptions, recordings, store: transcriptionLogStore });
  const commandRuntime = createCommandRuntime(database, options.medicalCommandSource);
  const processingContexts = createProcessingContextService(database, commandRuntime, { source: options.promptSource, profileEnabled: options.doctorAiProfileEnabled });
  const classifierOptions = { processingContexts, commandRuntime, classifyClinicalSegments: options.classifyClinicalSegments || classifyClinicalSegments, clinicalFilterConfig: options.clinicalFilterConfig || clinicalFilterConfig() };
  const authRequired = String(options.authRequired ?? process.env.AUTH_REQUIRED ?? 'false');
  if (!['true', 'false'].includes(authRequired)) throw new Error('AUTH_REQUIRED_INVALID');
  await app.register(async clinical => {
    const auth = createAuthService(database, options.sessionOptions);
    clinical.decorateRequest('user', null);
    clinical.decorateRequest('session', null);
    clinical.addHook('onRequest', async request => {
      // Authenticate supplied credentials even during legacy rollout; never downgrade invalid tokens.
      if (storageConfig.enabled || commandRuntime.source === 'database' || authRequired === 'true' || request.headers.authorization) await auth.authenticate(request);
    });
    clinical.setErrorHandler((error, request, reply) => {
      if (error.publicError) return reply.code(error.statusCode).send({ success: false, error: { code: error.code, message: error.message } });
      throw error;
    });
  await clinical.register(classifyClinicalSegmentsRoutes, classifierOptions);
  await clinical.register(medicalCommandRoutes, { commandRuntime });
  await clinical.register(transcribeRoutes, { recordings, uploadsDir, transcribeAudio: options.transcribeAudio || transcribeAudio,
    ...classifierOptions,
    processMedicalCommands: options.processMedicalCommands || processMedicalCommands, logStore: transcriptionLogStore });
  });
  await app.register(adminRoutes, {
    store: transcriptionLogStore,
    password: options.adminPassword ?? process.env.ADMIN_PASSWORD,
    sessionSecret: options.adminSessionSecret ?? process.env.ADMIN_SESSION_SECRET,
    cookieSecure: options.adminCookieSecure ?? process.env.ADMIN_COOKIE_SECURE ?? true,
  });
  app.setErrorHandler((error, request, reply) => {
    const statusCode = error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
    app.log.warn({ event: 'request_failed', statusCode });
    reply.code(statusCode).send({ success: false, error: statusCode === 413 ? 'O áudio excedeu o limite permitido.' : 'Requisição inválida ou falha interna.' });
  });
  return app;
}
