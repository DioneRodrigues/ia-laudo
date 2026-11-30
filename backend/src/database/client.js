// One pool per application. No connection and no dependency on the database in legacy mode.
export async function createDatabase(databaseUrl = process.env.DATABASE_URL) {
  if (!databaseUrl?.trim()) return null;
  const url = new URL(databaseUrl);
  if (!['postgresql:', 'postgres:'].includes(url.protocol)) throw new Error('DATABASE_URL_INVALID');
  if (!url.searchParams.has('connect_timeout')) url.searchParams.set('connect_timeout', '3');
  if (!url.searchParams.has('pool_timeout')) url.searchParams.set('pool_timeout', '2');
  const { PrismaClient } = await import('@prisma/client');
  return new PrismaClient({ datasourceUrl: url.href, log: [], errorFormat: 'minimal' });
}
