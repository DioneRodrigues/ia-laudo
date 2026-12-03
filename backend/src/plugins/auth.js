import platformData from '../routes/platformData.js';
import adminRecordingRoutes from '../routes/adminRecordings.js';
import adminAiRoutes from '../routes/adminAi.js';
import personalMedicalCommandRoutes from '../routes/personalMedicalCommands.js';
import rateLimit from '@fastify/rate-limit';
import { createAuthService, fail } from '../services/authService.js';
import authRoutes from '../routes/auth.js';
import adminUserRoutes from '../routes/adminUsers.js';

export function requireRole(role) {
  return async request => {
    if (!request.user) fail('AUTH_REQUIRED', 'Autenticação necessária.', 401);
    if (request.user.role !== role) fail('AUTH_FORBIDDEN', 'Acesso não autorizado.', 403);
  };
}

export default async function authPlugin(app, { database, sessionOptions, recordings, store }) {
  const auth = createAuthService(database, sessionOptions);
  app.decorateRequest('user', null);
  app.decorateRequest('session', null);
  app.decorate('authenticateRequest', async request => auth.authenticate(request));
  app.setErrorHandler((error, request, reply) => {
    const status = error.publicError ? error.statusCode : (error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500);
    const code = error.publicError ? error.code : status === 429 ? 'AUTH_RATE_LIMITED' : status < 500 ? 'VALIDATION_ERROR' : 'INTERNAL_ERROR';
    const message = error.publicError ? error.message : status === 429 ? 'Muitas tentativas. Tente novamente mais tarde.' : status < 500 ? 'Dados inválidos.' : 'Falha interna.';
    // No raw errors, bodies, headers or database URLs in logs.
    app.log.warn({ event: 'auth_request_failed', statusCode: status, code });
    reply.code(status).send({ success: false, error: { code, message } });
  });
  await app.register(rateLimit, { global: false, max: 5, timeWindow: '1 minute' });
  await app.register(authRoutes, { auth });
  await app.register(adminUserRoutes, { database });
  await app.register(personalMedicalCommandRoutes, { database });
  await app.register(adminAiRoutes, { database });
  if (store) await app.register(platformData, { database, store });
  if (recordings) await app.register(adminRecordingRoutes, { database, recordings, store });
}
