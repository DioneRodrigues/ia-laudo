import { requireRole } from '../plugins/auth.js';
import { fail } from '../services/authService.js';
import { loadOperationalBi } from '../services/operationalBi.js';

export default async function platformData(app, { database, store }) {
  app.addHook('preHandler', app.authenticateRequest);
  const result = data => ({ success: true, data });
  const admin = { preHandler: requireRole('ADMIN') };
  const db = () => {
    if (!database) fail('DATABASE_NOT_CONFIGURED', 'Configure o banco de dados.', 503);
    return database;
  };
  app.get('/me/transcription-logs', { preHandler: requireRole('DOCTOR') }, async request =>
    result({ logs: store.list().filter(log => log.doctorUserId === request.user.id) }));
  app.get('/admin/audit', admin, async request => {
    const { page = '1', action, entity, user, date } = request.query;
    const number = Number(page);
    if (!Number.isInteger(number) || number < 1 || number > 10000 ||
      [action, entity, user].some(value => value !== undefined && (typeof value !== 'string' || value.length > 200))) {
      fail('VALIDATION_ERROR', 'Filtros inválidos.', 400);
    }
    const start = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date) : null;
    if (date && (!start || !Number.isFinite(+start))) fail('VALIDATION_ERROR', 'Data inválida.', 400);
    const events = await db().auditEvent.findMany({
      where: {
        ...(action && { action: { contains: action, mode: 'insensitive' } }),
        ...(entity && { entityType: { contains: entity, mode: 'insensitive' } }),
        ...(user && { actor: { login: { contains: user, mode: 'insensitive' } } }),
        ...(start && { createdAt: { gte: start, lt: new Date(+start + 86400000) } }),
      },
      include: { actor: { select: { login: true, name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (number - 1) * 50, take: 51,
    });
    return result({ events: events.slice(0, 50), more: events.length > 50 });
  });
  app.get('/admin/dashboard', admin, async () => {
    const [users, doctors, storage] = await Promise.all([
      db().user.count({ where: { active: true } }),
      db().user.count({ where: { active: true, role: 'DOCTOR' } }),
      db().audioRecording.aggregate({ where: { status: { in: ['STORED', 'PROCESSING', 'PROCESSED', 'FAILED'] }, deletedAt: null }, _count: true, _sum: { sizeBytes: true } }),
    ]);
    const today = new Date().toDateString();
    const logs = store.list().filter(log => new Date(log.timestamp).toDateString() === today);
    return result({ users, doctors, transcriptions: logs.length, errors: logs.filter(log => log.status === 'error').length, recordings: storage._count, bytes: storage._sum.sizeBytes || 0 });
  });
  app.get('/admin/bi', admin, async (request, reply) => {
    const { days = '7', doctor, exam } = request.query;
    if (!['1', '7', '14', '30'].includes(days) ||
      [doctor, exam].some(value => value !== undefined && (typeof value !== 'string' || value.length > 100))) {
      fail('VALIDATION_ERROR', 'Filtros inválidos.', 400);
    }
    reply.header('Cache-Control', 'no-store');
    return result(await loadOperationalBi(db(), store, { days: Number(days), doctor, exam }));
  });
}
