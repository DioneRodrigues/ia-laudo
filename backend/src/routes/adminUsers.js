import { requireRole } from '../plugins/auth.js';
import { createUserService } from '../services/userService.js';

export default async function adminUserRoutes(app, { database }) {
  const users = createUserService(database);
  app.addHook('preHandler', app.authenticateRequest);
  app.addHook('preHandler', requireRole('ADMIN'));
  app.get('/admin/users', async request => ({ success: true, data: await users.list(request.query) }));
  app.get('/admin/users/:id', async request => ({ success: true, data: await users.get(request.params.id) }));
  app.post('/admin/users', async (request, reply) => reply.code(201).send({ success: true, data: await users.create(request.body, request.user.id) }));
  app.patch('/admin/users/:id', async request => ({ success: true, data: await users.update(request.params.id, request.body, request.user.id) }));
  app.post('/admin/users/:id/reset-password', async request => ({ success: true, data: await users.resetPassword(request.params.id, request.body, request.user.id) }));
  app.post('/admin/users/:id/revoke-sessions', async request => ({ success: true, data: await users.revokeSessions(request.params.id, request.user.id) }));
}
