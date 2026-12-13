import { createHash, randomBytes } from 'node:crypto';
import { hashPassword, verifyPassword } from './passwordService.js';

export const userSelect = { id: true, login: true, name: true, role: true, active: true,
  createdAt: true, updatedAt: true, lastLoginAt: true };
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
export function fail(code, message, statusCode = 400) {
  const error = new Error(message);
  Object.assign(error, { code, statusCode, publicError: true });
  throw error;
}
export function validateBody(body, fields, required = fields) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => !fields.includes(key))
    || required.some(key => body[key] === undefined)) invalid();
}
export function invalid() { fail('VALIDATION_ERROR', 'Dados inválidos.'); }
export function textField(value, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) invalid();
  return value.trim();
}
export function passwordField(value, min = 6) {
  if (typeof value !== 'string' || value.length < min || value.length > 1024) invalid();
  return value;
}
export function audit(tx, actorUserId, action, entityType, entityId, metadata = {}) {
  return tx.auditEvent.create({ data: { actorUserId, action, entityType, entityId, metadata } });
}
// Serialize credential/session mutations, including concurrent login and revocation.
export async function transaction(database, operation, { timeout } = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return await database.$transaction(operation, { isolationLevel: 'Serializable', timeout }); }
    catch (error) { if (error.code !== 'P2034' || attempt >= 3) throw error; }
  }
}
function positiveNumber(value, fallback) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number) || number <= 0 || number > 525600) throw new Error('SESSION_CONFIG_INVALID');
  return number;
}
export function createAuthService(database, options = {}) {
  const idleMs = positiveNumber(options.idleMinutes ?? process.env.SESSION_IDLE_MINUTES, 480) * 60000;
  const absoluteMs = positiveNumber(options.absoluteHours ?? process.env.SESSION_ABSOLUTE_HOURS, 24) * 3600000;
  const touchMs = Math.min(5 * 60000, idleMs / 4);
  const now = options.now ?? (() => new Date());
  let dummyHash;
  const available = () => { if (!database) fail('DATABASE_NOT_CONFIGURED', 'Banco de dados indisponível.', 503); };
  return {
    async login(body) {
      validateBody(body, ['login', 'password']);
      const login = textField(body.login).toLowerCase();
      const password = passwordField(body.password, 1);
      available();
      dummyHash ??= hashPassword(randomBytes(32).toString('hex'));
      const fallbackHash = await dummyHash;
      const result = await transaction(database, async tx => {
        const user = await tx.user.findUnique({ where: { login } });
        const valid = await verifyPassword(user?.passwordHash ?? fallbackHash, password);
        if (!user || !valid || !user.active) {
          await audit(tx, null, 'AUTH_LOGIN_FAILED', 'User', null, { login, reason: 'INVALID_CREDENTIALS' });
          return null;
        }
        const time = now();
        const token = randomBytes(32).toString('base64url');
        const session = await tx.session.create({ data: { userId: user.id, tokenHash: tokenHash(token),
          createdAt: time, lastSeenAt: time, expiresAt: new Date(time.getTime() + absoluteMs) } });
        await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: time } });
        await audit(tx, user.id, 'AUTH_LOGIN_SUCCESS', 'Session', session.id);
        return { token, user: { id: user.id, login: user.login, name: user.name, role: user.role },
          session: { expiresAt: session.expiresAt } };
      });
      if (!result) fail('AUTH_INVALID_CREDENTIALS', 'Login ou senha inválidos.', 401);
      return result;
    },
    async authenticate(request) {
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? '');
      if (!match) fail('AUTH_REQUIRED', 'Autenticação necessária.', 401);
      available();
      const session = await database.session.findUnique({ where: { tokenHash: tokenHash(match[1]) }, include: { user: true } });
      if (!session) fail('AUTH_REQUIRED', 'Autenticação necessária.', 401);
      if (session.revokedAt) fail('AUTH_SESSION_REVOKED', 'Sessão revogada.', 401);
      const time = now();
      if (session.expiresAt <= time || time - session.lastSeenAt >= idleMs) fail('AUTH_SESSION_EXPIRED', 'Sessão expirada.', 401);
      if (!session.user.active) fail('AUTH_USER_DISABLED', 'Usuário desativado.', 401);
      if (time - session.lastSeenAt >= touchMs) {
        // Compare-and-set prevents duplicate writes from parallel requests.
        const touched = await database.session.updateMany({ where: { id: session.id, revokedAt: null,
          lastSeenAt: session.lastSeenAt, expiresAt: { gt: time } }, data: { lastSeenAt: time } });
        if (!touched.count) {
          const current = await database.session.findUnique({ where: { id: session.id } });
          if (!current || current.revokedAt) fail('AUTH_SESSION_REVOKED', 'Sessão revogada.', 401);
        }
      }
      const { id, login, name, role, active } = session.user;
      request.user = { id, login, name, role, active };
      request.session = { id: session.id, expiresAt: session.expiresAt };
    },
    async logout(request) {
      await transaction(database, async tx => {
        await tx.session.update({ where: { id: request.session.id }, data: { revokedAt: now() } });
        await audit(tx, request.user.id, 'AUTH_LOGOUT', 'Session', request.session.id);
      });
    },
  };
}
