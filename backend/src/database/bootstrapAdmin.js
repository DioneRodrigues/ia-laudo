import { hashPassword } from '../services/passwordService.js';

// Explicit bootstrap only. Reruns never reset a password or promote an existing user.
export async function bootstrapAdmin(database, { login, name, password }) {
  login = typeof login === 'string' ? login.trim().toLowerCase() : '';
  name = typeof name === 'string' ? name.trim() : '';
  const field = !login || login.length > 200 ? 'login'
    : !name || name.length > 200 ? 'name'
      : typeof password !== 'string' || password.length < 12 || password.length > 1024 ? 'password' : null;
  if (field) {
    const error = new Error('BOOTSTRAP_INVALID_INPUT');
    error.field = field;
    throw error;
  }
  const passwordHash = await hashPassword(password);
  return database.$transaction(async tx => {
    if (await tx.user.findUnique({ where: { login }, select: { id: true } })) {
      throw new Error('BOOTSTRAP_LOGIN_EXISTS');
    }
    const user = await tx.user.create({ data: { login, name, passwordHash, role: 'ADMIN', active: true },
      select: { id: true, login: true, role: true } });
    await tx.auditEvent.create({ data: { actorUserId: user.id, action: 'USER_CREATED',
      entityType: 'User', entityId: user.id, metadata: { source: 'admin_bootstrap' } } });
    return user;
  });
}
