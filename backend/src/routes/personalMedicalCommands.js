import { requireRole } from '../plugins/auth.js';
import { createMedicalCommandService } from '../services/medicalCommandService.js';
import { invalid } from '../services/authService.js';
export default async function personalMedicalCommandRoutes(app, { database }) {
  const service = createMedicalCommandService(database);
  const result = data => ({ success: true, data });
  app.addHook('preHandler', app.authenticateRequest);
  await app.register(async doctor => {
    doctor.addHook('preHandler', requireRole('DOCTOR'));
    doctor.get('/me/medical-commands', async r => {
      if (r.query.includeInactive !== undefined && !['true', 'false'].includes(r.query.includeInactive)) invalid();
      return result({ commands: await service.list(r.user.id, r.query.includeInactive === 'true') });
    });
    doctor.post('/me/medical-commands', async (r, reply) => reply.code(201).send(result({ command: await service.save({ doctorUserId: r.user.id, body: r.body, actorUserId: r.user.id }) })));
    doctor.get('/me/medical-commands/:id', async r => result({ command: await service.get(r.params.id, r.user.id) }));
    doctor.patch('/me/medical-commands/:id', async r => result({ command: await service.save({ id: r.params.id, doctorUserId: r.user.id, body: r.body, actorUserId: r.user.id }) }));
  });
  await app.register(async admin => {
    admin.addHook('preHandler', requireRole('ADMIN'));
    admin.get('/admin/users/:doctorId/medical-commands', async r => result({ commands: await service.list(r.params.doctorId, true) }));
    admin.post('/admin/users/:doctorId/medical-commands', async (r, reply) => reply.code(201).send(result({ command: await service.save({ doctorUserId: r.params.doctorId, body: r.body, actorUserId: r.user.id }) })));
    admin.get('/admin/medical-commands/:id', async r => result({ command: await service.get(r.params.id) }));
    admin.patch('/admin/medical-commands/:id', async r => result({ command: await service.save({ id: r.params.id, body: r.body, actorUserId: r.user.id }) }));
    admin.delete('/admin/medical-commands/:id', async r => {
      await service.remove(r.params.id, r.user.id);
      return result({ deleted: true });
    });
    admin.get('/admin/medical-commands/:id/audit', async r => result({ events: await service.history(r.params.id) }));
  });
}
