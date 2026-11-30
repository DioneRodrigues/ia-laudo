export default async function databaseHealthRoutes(app, { database }) {
  app.get('/health/database', async (_request, reply) => {
    if (!database) return reply.code(503).send({ success: false, error: {
      code: 'DATABASE_NOT_CONFIGURED', message: 'Banco de dados não configurado.',
    } });
    try {
      // Transaction timeout bounds the query, pool acquisition and connection attempt.
      await database.$transaction(async tx => {
        await tx.$queryRaw`SELECT 1`;
      }, { maxWait: 2000, timeout: 3000 });
      return { success: true, data: { database: 'up' } };
    } catch {
      // Never serialize Prisma errors: they can include hostnames, SQL or credentials.
      return reply.code(503).send({ success: false, error: {
        code: 'DATABASE_UNAVAILABLE', message: 'Banco de dados indisponível.',
      } });
    }
  });
}
