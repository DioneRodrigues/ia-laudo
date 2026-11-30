import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { bootstrapAdmin } from '../src/database/bootstrapAdmin.js';
import { buildApp } from '../src/app.js';
import { tokenHash } from '../src/services/authService.js';
import { verifyPassword } from '../src/services/passwordService.js';

if (!process.env.TEST_DATABASE_URL) throw new Error('Configure TEST_DATABASE_URL com PostgreSQL exclusivo para testes.');
const schema = `phase2_${randomUUID().replaceAll('-', '')}`;
const url = new URL(process.env.TEST_DATABASE_URL);
url.searchParams.set('schema', schema);
const database = new PrismaClient({ datasourceUrl: url.href, log: [], errorFormat: 'minimal' });
const password = 'Test-password-only-9834';

test('FASE 2: autenticação e gestão de usuários com PostgreSQL real', async t => {
  let app;
  let logs = '';
  let time = new Date();
  let ip = 1;
  t.after(async () => {
    try {
      await database.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await app?.close();
    } finally { await database.$disconnect(); }
  });
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, DATABASE_URL: url.href }, stdio: 'pipe',
  });
  app = await buildApp({ logger: { stream: { write(chunk) { logs += chunk; } } }, database, sessionOptions: { now: () => time, idleMinutes: 480, absoluteHours: 24 } });
  const request = async (method, path, token, payload, remoteAddress) => {
    const response = await app.inject({ method, url: path, payload,
      headers: token ? { authorization: `Bearer ${token}` } : {}, remoteAddress: remoteAddress ?? `10.0.0.${ip++}` });
    assert.doesNotMatch(response.body, /passwordHash|tokenHash|\$argon2|stack/);
    return response;
  };
  const login = (name, pass = password) => request('POST', '/auth/login', null, { login: name, password: pass });
  const loginToken = async name => {
    const response = await login(name);
    assert.equal(response.statusCode, 200, response.body);
    return response.json().data.token;
  };
  let admin, adminToken, doctor, doctorToken;
  await t.test('1. bootstrap cria ADMIN com Argon2id e auditoria, sem duplicar', async () => {
    admin = await bootstrapAdmin(database, { login: ' ADMIN ', name: 'Admin', password });
    assert.equal(admin.role, 'ADMIN');
    const stored = await database.user.findUnique({ where: { id: admin.id } });
    assert.equal(stored.active, true);
    assert.match(stored.passwordHash, /^\$argon2id\$/);
    assert.ok(await verifyPassword(stored.passwordHash, password));
    await assert.rejects(bootstrapAdmin(database, { login: 'admin', name: 'Other', password }), /BOOTSTRAP_LOGIN_EXISTS/);
    assert.equal(await database.auditEvent.count({ where: { entityId: admin.id, action: 'USER_CREATED' } }), 1);
  });
  await t.test('CLI explícito aceita ADMIN_* sem imprimir senha e rejeita duplicado', async () => {
    const env = { ...process.env, DATABASE_URL: url.href, ADMIN_LOGIN: 'cli-admin', ADMIN_NAME: 'CLI Admin', ADMIN_PASSWORD: password };
    const output = execFileSync(process.execPath, ['scripts/bootstrapAdmin.js'], { cwd: new URL('../', import.meta.url), env, encoding: 'utf8', stdio: 'pipe' });
    assert.match(output, /Administrador criado com sucesso/);
    assert.ok(!output.includes(password));
    assert.equal((await database.user.findUnique({ where: { login: 'cli-admin' } })).role, 'ADMIN');
    assert.throws(() => execFileSync(process.execPath, ['scripts/bootstrapAdmin.js'], { cwd: new URL('../', import.meta.url), env, stdio: 'pipe' }), error => {
      assert.match(error.stderr.toString(), /BOOTSTRAP_LOGIN_EXISTS/);
      assert.ok(!error.stderr.toString().includes(password));
      return true;
    });
  });
  await t.test('2. login válido armazena somente hash e atualiza lastLoginAt', async () => {
    adminToken = await loginToken(' ADMIN ');
    const session = await database.session.findUnique({ where: { tokenHash: tokenHash(adminToken) } });
    assert.equal(session.tokenHash.length, 64);
    assert.notEqual(session.tokenHash, adminToken);
    assert.equal(session.expiresAt - session.createdAt, 86400000);
    assert.ok((await database.user.findUnique({ where: { id: admin.id } })).lastLoginAt);
  });
  await t.test('3–5. senha errada, inexistente e inativo têm resposta genérica idêntica', async () => {
    const wrong = await login('admin', 'wrong');
    const absent = await login('absent');
    await database.user.create({ data: { login: 'inactive', name: 'Inactive', active: false,
      passwordHash: (await database.user.findUnique({ where: { id: admin.id } })).passwordHash } });
    const inactive = await login('inactive');
    assert.equal(wrong.statusCode, 401);
    assert.equal(absent.statusCode, 401);
    assert.equal(inactive.statusCode, 401);
    assert.deepEqual(wrong.json(), absent.json());
    assert.deepEqual(wrong.json(), inactive.json());
    assert.equal(wrong.json().error.code, 'AUTH_INVALID_CREDENTIALS');
    assert.equal(await database.auditEvent.count({ where: { action: 'AUTH_LOGIN_FAILED' } }), 3);
  });
  await t.test('6–8. /auth/me exige token válido', async () => {
    assert.equal((await request('GET', '/auth/me', adminToken)).json().data.user.id, admin.id);
    assert.equal((await request('GET', '/auth/me')).statusCode, 401);
    assert.equal((await request('GET', '/auth/me', 'x'.repeat(43))).statusCode, 401);
    assert.equal((await request('GET', '/auth/me', 'malformed')).statusCode, 401);
  });
  await t.test('9. expiração absoluta e idle timeout', async () => {
    for (const data of [{ expiresAt: new Date(time - 1) }, { lastSeenAt: new Date(time - 480 * 60000) }]) {
      const token = await loginToken('admin');
      await database.session.update({ where: { tokenHash: tokenHash(token) }, data });
      const response = await request('GET', '/auth/me', token);
      assert.equal(response.statusCode, 401);
      assert.equal(response.json().error.code, 'AUTH_SESSION_EXPIRED');
    }
  });
  await t.test('lastSeenAt evita updates repetidos e preserva expiresAt', async () => {
    const before = await database.session.findUnique({ where: { tokenHash: tokenHash(adminToken) } });
    time = new Date(time.getTime() + 60000);
    await request('GET', '/auth/me', adminToken);
    const same = await database.session.findUnique({ where: { id: before.id } });
    assert.deepEqual(same.lastSeenAt, before.lastSeenAt);
    time = new Date(time.getTime() + 5 * 60000);
    await request('GET', '/auth/me', adminToken);
    const touched = await database.session.findUnique({ where: { id: before.id } });
    assert.deepEqual(touched.lastSeenAt, time);
    assert.deepEqual(touched.expiresAt, before.expiresAt);
  });
  await t.test('10–11. logout revoga apenas sessão atual e audita', async () => {
    const second = await loginToken('admin');
    assert.equal((await request('POST', '/auth/logout', second)).statusCode, 200);
    const rejected = await request('GET', '/auth/me', second);
    assert.equal(rejected.statusCode, 401);
    assert.equal(rejected.json().error.code, 'AUTH_SESSION_REVOKED');
    assert.equal((await request('GET', '/auth/me', adminToken)).statusCode, 200);
    assert.equal(await database.auditEvent.count({ where: { action: 'AUTH_LOGOUT' } }), 1);
  });
  await t.test('12,14. ADMIN lista e cria DOCTOR com perfil e auditoria', async () => {
    assert.equal((await request('GET', '/admin/users', adminToken)).statusCode, 200);
    const response = await request('POST', '/admin/users', adminToken,
      { login: 'dra.maria', name: 'Dra. Maria', role: 'DOCTOR', password, active: true });
    assert.equal(response.statusCode, 201, response.body);
    doctor = response.json().data.user;
    assert.ok(await database.doctorProfile.findUnique({ where: { userId: doctor.id } }));
    assert.equal(await database.auditEvent.count({ where: { entityId: doctor.id, action: 'USER_CREATED' } }), 1);
    doctorToken = await loginToken('dra.maria');
  });
  await t.test('13. DOCTOR recebe 403 em todas as rotas administrativas', async () => {
    for (const [method, path, body] of [['GET', '/admin/users'], ['GET', `/admin/users/${admin.id}`],
      ['POST', '/admin/users', {}], ['PATCH', `/admin/users/${admin.id}`, { active: false }],
      ['POST', `/admin/users/${admin.id}/reset-password`, { password }], ['POST', `/admin/users/${admin.id}/revoke-sessions`]]) {
      const response = await request(method, path, doctorToken, body);
      assert.equal(response.statusCode, 403);
      assert.equal(response.json().error.code, 'AUTH_FORBIDDEN');
    }
  });
  await t.test('15. login duplicado bloqueado e PATCH não aceita senha', async () => {
    const response = await request('POST', '/admin/users', adminToken, { login: ' DRA.MARIA ', name: 'Duplicate', role: 'DOCTOR', password });
    assert.equal(response.statusCode, 409);
    assert.equal(response.json().error.code, 'USER_LOGIN_ALREADY_EXISTS');
    assert.equal((await request('PATCH', `/admin/users/${doctor.id}`, adminToken, { password })).statusCode, 400);
    assert.equal((await request('GET', `/admin/users/${randomUUID()}`, adminToken)).json().error.code, 'USER_NOT_FOUND');
  });
  await t.test('16. reset password invalida sessões e senha anterior', async () => {
    const response = await request('POST', `/admin/users/${doctor.id}/reset-password`, adminToken, { password: password + '-new' });
    assert.equal(response.statusCode, 200);
    assert.equal((await request('GET', '/auth/me', doctorToken)).statusCode, 401);
    assert.equal((await login('dra.maria')).statusCode, 401);
    const signed = await login('dra.maria', password + '-new');
    assert.equal(signed.statusCode, 200);
    doctorToken = signed.json().data.token;
  });
  await t.test('17. disable revoga sessões e bloqueia login', async () => {
    assert.equal((await request('PATCH', `/admin/users/${doctor.id}`, adminToken, { active: false })).statusCode, 200);
    assert.equal((await request('GET', '/auth/me', doctorToken)).statusCode, 401);
    assert.equal((await login('dra.maria', password + '-new')).statusCode, 401);
    assert.equal(await database.session.count({ where: { userId: doctor.id, revokedAt: null } }), 0);
    await request('PATCH', `/admin/users/${doctor.id}`, adminToken, { active: true });
    assert.equal((await request('GET', '/auth/me', doctorToken)).statusCode, 401);
  });
  await t.test('18. revoke-sessions revoga todas as sessões do alvo', async () => {
    const tokens = [];
    for (let i = 0; i < 2; i++) tokens.push((await login('dra.maria', password + '-new')).json().data.token);
    const response = await request('POST', `/admin/users/${doctor.id}/revoke-sessions`, adminToken);
    assert.equal(response.json().data.revokedSessions, 2);
    for (const token of tokens) assert.equal((await request('GET', '/auth/me', token)).statusCode, 401);
    assert.equal((await request('GET', '/auth/me', adminToken)).statusCode, 200);
  });
  await t.test('login concorrente com reset não preserva sessão com senha antiga', async () => {
    const [signed, reset] = await Promise.all([
      login('dra.maria', password + '-new'),
      request('POST', `/admin/users/${doctor.id}/reset-password`, adminToken, { password: password + '-newer' }),
    ]);
    assert.equal(reset.statusCode, 200);
    assert.ok([200, 401].includes(signed.statusCode), signed.body);
    if (signed.statusCode === 200) assert.equal((await request('GET', '/auth/me', signed.json().data.token)).statusCode, 401);
  });
  await t.test('usuário desativado externamente não acessa sessão ainda não revogada', async () => {
    const token = (await login('dra.maria', password + '-newer')).json().data.token;
    await database.user.update({ where: { id: doctor.id }, data: { active: false } });
    const response = await request('GET', '/auth/me', token);
    assert.equal(response.statusCode, 401);
    assert.equal(response.json().error.code, 'AUTH_USER_DISABLED');
  });
  await t.test('19–20. respostas e auditoria não expõem hashes ou senhas', async () => {
    for (const path of ['/auth/me', '/admin/users', `/admin/users/${doctor.id}`]) {
      const response = await request('GET', path, adminToken);
      assert.equal(response.statusCode, 200);
      assert.ok(!response.body.includes(password));
    }
    const events = await database.auditEvent.findMany();
    const serialized = JSON.stringify(events);
    assert.doesNotMatch(serialized, /passwordHash|tokenHash|Authorization|\$argon2/);
    assert.ok(!serialized.includes(password));
    for (const action of ['AUTH_LOGIN_SUCCESS', 'AUTH_LOGIN_FAILED', 'AUTH_LOGOUT', 'USER_CREATED', 'USER_UPDATED', 'PASSWORD_RESET', 'USER_SESSIONS_REVOKED']) {
      assert.ok(events.some(event => event.action === action), action);
    }
  });
  await t.test('rate limit: 5 tentativas por IP, sem limitar /auth/me ou /transcribe', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await request('POST', '/auth/login', null, { login: 'missing', password }, '192.0.2.10')).statusCode, 401);
    const blocked = await request('POST', '/auth/login', null, { login: 'missing', password }, '192.0.2.10');
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.json().error.code, 'AUTH_RATE_LIMITED');
    assert.ok(blocked.headers['retry-after']);
    assert.equal((await request('GET', '/auth/me', adminToken, undefined, '192.0.2.10')).statusCode, 200);
    assert.notEqual((await request('POST', '/transcribe', null, undefined, '192.0.2.10')).statusCode, 429);
  });
  await t.test('logs omitem senha, Bearer, hashes e URL do banco', async () => {
    assert.ok(logs.includes('auth_request_failed'));
    for (const secret of [password, adminToken, doctorToken, tokenHash(adminToken), url.href]) assert.ok(!logs.includes(secret));
    assert.doesNotMatch(logs, /authorization|Bearer|passwordHash|tokenHash|\$argon2/i);
  });
  await t.test('transação reverte criação quando auditoria falha', async () => {
    const { createUserService } = await import('../src/services/userService.js');
    await assert.rejects(createUserService(database).create({ login: 'rollback', name: 'Rollback', role: 'DOCTOR', password }, randomUUID()));
    assert.equal(await database.user.count({ where: { login: 'rollback' } }), 0);
  });
});
