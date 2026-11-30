import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const files = await Promise.all(['authStore', 'authenticatedFetch', 'authService'].map(name => readFile(new URL(`../../extension/background/${name}.js`, import.meta.url), 'utf8')));
const user = { id: 'doctor-1', login: 'maria', name: 'Dra. Maria', role: 'DOCTOR' };
const token = 'never-log-this-session-token';
async function fixture(fetchImpl) {
  const values = {}, logs = [], events = [];
  const context = vm.createContext({ URL, Headers, Response, AbortSignal, console: { warn: (...args) => logs.push(args), info: (...args) => logs.push(args) } });
  for (const code of files) vm.runInContext(code, context);
  let access;
  const storage = { setAccessLevel: async input => { access = input.accessLevel; }, get: async key => ({ [key]: values[key] }), set: async data => Object.assign(values, data), remove: async key => { delete values[key]; } };
  const store = context.EdenAuthStore.create(storage);
  const auth = context.EdenAuthService.create({ store, apiBaseUrl: 'https://backend.example', fetchImpl, broadcast: state => events.push(state) });
  const save = () => store.saveSession({ sessionToken: token, user, expiresAt: '2030-01-01T00:00:00Z', password: 'must-not-persist' });
  return { auth, store, values, logs, events, save, access: () => access };
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('sem token → unauthenticated; storage restrito', async () => {
  const f = await fixture(() => { throw new Error('must not fetch'); });
  assert.equal((await f.auth.validateSession()).state, 'unauthenticated');
  assert.equal(f.access(), 'TRUSTED_CONTEXTS');
});
test('token válido restaura usuário e deduplica /auth/me simultâneos', async () => {
  let calls = 0;
  const f = await fixture(async (url, options) => { calls++; assert.equal(new Headers(options.headers).get('authorization'), `Bearer ${token}`); return json({ data: { user } }); });
  await f.save();
  const states = await Promise.all([f.auth.validateSession(), f.auth.validateSession(), f.auth.validateSession()]);
  assert.ok(states.every(state => state.state === 'authenticated'));
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(states).includes(token));
});
for (const code of ['AUTH_REQUIRED', 'AUTH_SESSION_EXPIRED', 'AUTH_SESSION_REVOKED']) test(`${code}: limpa sessão e solicita login`, async () => {
  const f = await fixture(async () => json({ error: { code } }, 401));
  await f.save();
  assert.equal((await f.auth.validateSession()).state, 'unauthenticated');
  assert.equal(await f.store.getSession(), null);
});
test('network failure não remove token e mantém usuário offline', async () => {
  const f = await fixture(async () => { throw new Error(`network ${token}`); });
  await f.save();
  assert.equal((await f.auth.validateSession()).state, 'offline');
  assert.equal((await f.store.getSession()).sessionToken, token);
  assert.ok(!JSON.stringify(f.logs).includes(token));
});
test('login persiste apenas token/usuário/expiração e normaliza com /auth/me', async () => {
  const f = await fixture(async url => url.endsWith('/login') ? json({ data: { token, user, session: { expiresAt: '2030-01-01' } } }) : json({ data: { user } }));
  assert.equal((await f.auth.login('maria', 'password-never-saved')).state, 'authenticated');
  assert.equal((await f.store.getSession()).sessionToken, token);
  assert.ok(!JSON.stringify(f.values).includes('password'));
  assert.ok(!JSON.stringify(f.events).includes(token));
});
test('login errado não persiste token', async () => {
  const f = await fixture(async () => json({ error: { code: 'AUTH_INVALID_CREDENTIALS', message: token } }, 401));
  assert.equal((await f.auth.login('maria', 'wrong')).code, 'AUTH_INVALID_CREDENTIALS');
  assert.equal(await f.store.getSession(), null);
});
for (const offline of [false, true]) test(`logout limpa storage mesmo offline=${offline}; logs sem segredo`, async () => {
  const f = await fixture(async () => { if (offline) throw new Error(token); return json({ success: true }); });
  await f.save();
  assert.equal((await f.auth.logout()).state, 'unauthenticated');
  assert.equal(await f.store.getSession(), null);
  assert.ok(!JSON.stringify(f.logs).includes(token));
});
test('authenticatedFetch bloqueia PACS e redirects; 401 do provedor não desloga', async () => {
  const f = await fixture(async (url, options) => {
    assert.equal(options.redirect, 'error');
    return json({ error: 'Provider failed', errorDetail: { technical: { upstreamStatus: 401 } } }, 401);
  });
  await f.save();
  await assert.rejects(f.auth.authenticatedFetch('https://pacs.evacenter.com/auth/me'), /API_TARGET_INVALID/);
  await f.auth.authenticatedFetch('/transcribe');
  assert.ok(await f.store.getSession());
});
test('logger omite campos sensíveis e Authorization', async () => {
  const logs = [];
  const context = vm.createContext({ console: { info: (...args) => logs.push(args) }, Intl, Date });
  vm.runInContext(await readFile(new URL('../../extension/utils/logger.js', import.meta.url), 'utf8'), context);
  context.EdenVoice.Logger.info('request', { headers: { Authorization: token }, sessionToken: token, password: 'hidden', tokenHash: token });
  context.EdenVoice.Logger.info(`Bearer ${token}`);
  assert.ok(!JSON.stringify(logs).includes(token));
  assert.ok(!JSON.stringify(logs).includes('hidden'));
});
