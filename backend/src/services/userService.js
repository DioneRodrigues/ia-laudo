import { hashPassword } from './passwordService.js';
import { audit, fail, invalid, passwordField, textField, transaction, userSelect, validateBody } from './authService.js';

function userId(id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) invalid();
  return id;
}
function attributes(body) {
  const data = {};
  if (body.name !== undefined) data.name = textField(body.name);
  if (body.role !== undefined) {
    if (!['ADMIN', 'DOCTOR'].includes(body.role)) invalid();
    data.role = body.role;
  }
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') invalid();
    data.active = body.active;
  }
  return data;
}
async function findUser(tx, id) {
  const user = await tx.user.findUnique({ where: { id: userId(id) }, select: userSelect });
  if (!user) fail('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
  return user;
}
const revoke = (tx, id) => tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
export function createUserService(database) {
  return {
    async list(query) {
      const page = Number(query.page ?? 1);
      const limit = Number(query.limit ?? 50);
      if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 || !Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
      const users = await database.user.findMany({ select: { ...userSelect, _count: { select: { medicalCommands: true, vocabularyTerms: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit });
      return { users, page, limit };
    },
    async get(id) { return { user: await findUser(database, id) }; },
    async create(body, actor) {
      validateBody(body, ['login', 'name', 'role', 'password', 'active'], ['login', 'name', 'role', 'password']);
      const login = textField(body.login).toLowerCase();
      const data = attributes(body);
      const passwordHash = await hashPassword(passwordField(body.password));
      try {
        return await transaction(database, async tx => {
          const user = await tx.user.create({ data: { ...data, login, passwordHash, active: body.active ?? true,
            ...(data.role === 'DOCTOR' ? { doctorProfile: { create: { displayName: data.name, active: body.active ?? true, updatedBy: actor } } } : {}) }, select: userSelect });
          await audit(tx, actor, 'USER_CREATED', 'User', user.id);
          return { user };
        });
      } catch (error) {
        if (error.code === 'P2002') fail('USER_LOGIN_ALREADY_EXISTS', 'Login já cadastrado.', 409);
        throw error;
      }
    },
    async update(id, body, actor) {
      validateBody(body, ['name', 'role', 'active'], []);
      if (!Object.keys(body).length) invalid();
      const data = attributes(body);
      return transaction(database, async tx => {
        await findUser(tx, id);
        const user = await tx.user.update({ where: { id }, data, select: userSelect });
        if (user.role === 'DOCTOR') await tx.doctorProfile.upsert({ where: { userId: id },
          create: { userId: id, displayName: user.name, active: user.active, updatedBy: actor },
          update: { displayName: user.name, active: user.active, updatedBy: actor } });
        if (!user.active) await revoke(tx, id);
        await audit(tx, actor, 'USER_UPDATED', 'User', id, { fields: Object.keys(data) });
        return { user };
      });
    },
    async resetPassword(id, body, actor) {
      validateBody(body, ['password']);
      userId(id);
      const passwordHash = await hashPassword(passwordField(body.password));
      return transaction(database, async tx => {
        await findUser(tx, id);
        await tx.user.update({ where: { id }, data: { passwordHash, mustChangePassword: true } });
        await revoke(tx, id);
        await audit(tx, actor, 'PASSWORD_RESET', 'User', id);
        return {};
      });
    },
    async revokeSessions(id, actor) {
      return transaction(database, async tx => {
        await findUser(tx, id);
        const result = await revoke(tx, id);
        await audit(tx, actor, 'USER_SESSIONS_REVOKED', 'User', id, { count: result.count });
        return { revokedSessions: result.count };
      });
    },
  };
}
