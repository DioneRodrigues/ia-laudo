import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import argon2 from 'argon2';
import { bootstrapAdmin } from '../src/database/bootstrapAdmin.js';
import { buildApp } from '../src/app.js';

// Explicit opt-in; never fall back to DATABASE_URL or an application's .env.
if (!process.env.TEST_DATABASE_URL) throw new Error('Configure TEST_DATABASE_URL com um PostgreSQL exclusivo para testes.');
const schema = `phase1_${randomUUID().replaceAll('-', '')}`;
const url = new URL(process.env.TEST_DATABASE_URL);
url.searchParams.set('schema', schema);
const database = new PrismaClient({ datasourceUrl: url.href, log: [], errorFormat: 'minimal' });

test('PostgreSQL: migration, constraints, relations, bootstrap and health', async t => {
  t.after(async () => {
    try { await database.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
    finally { await database.$disconnect(); }
  });
  const migrate = () => execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, DATABASE_URL: url.href }, stdio: 'pipe',
  });
  migrate();
  migrate(); // Reapplying deploy must be a no-op.
  assert.equal((await database.$queryRaw`SELECT 1 AS value`)[0].value, 1);
  const migration = await database.$queryRawUnsafe(`SELECT migration_name, finished_at FROM "${schema}"."_prisma_migrations"`);
  assert.equal(migration.length, 1);
  assert.ok(migration[0].finished_at);

  const password = randomBytes(24).toString('base64url');
  const admin = await bootstrapAdmin(database, { login: ' ADMIN-TEST ', name: 'Admin Test', password });
  const stored = await database.user.findUnique({ where: { id: admin.id } });
  assert.equal(stored.login, 'admin-test');
  assert.match(stored.passwordHash, /^\$argon2id\$/);
  assert.ok(await argon2.verify(stored.passwordHash, password));
  assert.equal(stored.mustChangePassword, true);
  assert.equal(admin.passwordHash, undefined);
  await assert.rejects(bootstrapAdmin(database, { login: 'admin-test', name: 'Changed', password }), /BOOTSTRAP_LOGIN_EXISTS/);
  assert.equal(await database.auditEvent.count(), 1);
  await assert.rejects(database.user.create({ data: { login: 'admin-test', name: 'Duplicate', passwordHash: stored.passwordHash } }), { code: 'P2002' });

  const doctor = await database.user.create({ data: { login: 'doctor-test', name: 'Doctor Test', passwordHash: stored.passwordHash,
    doctorProfile: { create: { displayName: 'Dr. Test', updatedBy: admin.id } } }, include: { doctorProfile: true } });
  assert.equal(doctor.role, 'DOCTOR');
  assert.equal(doctor.doctorProfile.userId, doctor.id);
  assert.deepEqual(doctor.doctorProfile.customVocabulary, []);
  await assert.rejects(database.doctorProfile.create({ data: { userId: doctor.id, displayName: 'Duplicate' } }), { code: 'P2002' });

  const tokenHash = createHash('sha256').update(randomBytes(32)).digest('hex');
  const session = await database.session.create({ data: { userId: doctor.id, tokenHash,
    expiresAt: new Date(Date.now() + 86400000) }, include: { user: true } });
  assert.equal(session.user.id, doctor.id);
  assert.equal(session.revokedAt, null);
  await assert.rejects(database.session.create({ data: { userId: doctor.id, tokenHash, expiresAt: new Date() } }), { code: 'P2002' });
  await assert.rejects(database.session.create({ data: { userId: randomUUID(), tokenHash: 'a'.repeat(64), expiresAt: new Date() } }), { code: 'P2003' });
  await assert.rejects(database.user.delete({ where: { id: doctor.id } }), { code: 'P2003' });

  const audit = await database.auditEvent.findFirst({ include: { actor: true } });
  assert.equal(audit.actor.id, admin.id);
  assert.deepEqual(audit.metadata, { source: 'admin_bootstrap' });
  assert.doesNotMatch(JSON.stringify(audit.metadata), /password|token|Authorization|key/);
  await assert.rejects(database.$transaction(async tx => {
    await tx.auditEvent.create({ data: { action: 'ROLLBACK_TEST', entityType: 'User' } });
    throw new Error('rollback');
  }), /rollback/);
  assert.equal(await database.auditEvent.count({ where: { action: 'ROLLBACK_TEST' } }), 0);
  const app = await buildApp({ logger: false, databaseUrl: url.href });
  try {
    const response = await app.inject('/health/database');
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { success: true, data: { database: 'up' } });
  } finally { await app.close(); }
});
