(() => {
  const publicUser = user => user && ({ id: user.id, login: user.login, name: user.name, role: user.role });
  globalThis.EdenAuthService = {
    create({ store, apiBaseUrl, fetchImpl = fetch, broadcast = () => {} }) {
      let validation, mutation = Promise.resolve(), generation = 0;
      let snapshot = { state: 'initializing', user: null };
      const publish = value => { snapshot = value; broadcast(value); return value; };
      const authenticatedFetch = EdenAuthenticatedFetch.create({ store, apiBaseUrl, fetchImpl,
        onRequired: code => { generation++; publish({ state: 'unauthenticated', user: null, code }); } });
      const target = path => new URL(path, new URL(apiBaseUrl).origin).href;
      const serialize = action => { const result = mutation.then(action, action); mutation = result.catch(() => {}); return result; };
      async function validateSession() {
        if (validation) return validation;
        const version = generation;
        validation = (async () => {
          const saved = await store.getSession();
          if (!saved) return publish({ state: 'unauthenticated', user: null });
          try {
            const response = await authenticatedFetch(target('/auth/me'), { signal: AbortSignal.timeout(15000) });
            const body = await response.json();
            if (version !== generation) return snapshot;
            if (!response.ok) return publish({ state: 'error', user: null, code: 'SERVICE_UNAVAILABLE' });
            const user = publicUser(body?.data?.user);
            if (!user?.id || !['ADMIN', 'DOCTOR'].includes(user.role)) return publish({ state: 'error', user: null, code: 'AUTH_FORBIDDEN' });
            await store.saveSession({ ...saved, user });
            return publish({ state: 'authenticated', user });
          } catch {
            if (version !== generation) return snapshot;
            return publish({ state: 'offline', user: publicUser(saved.user), code: 'NETWORK_ERROR' });
          }
        })().finally(() => { validation = null; });
        return validation;
      }
      async function login(login, password) {
        return serialize(async () => {
          generation++;
          if (validation) await validation;
          try {
            const response = await fetchImpl(target('/auth/login'), { method: 'POST', signal: AbortSignal.timeout(15000), credentials: 'omit', redirect: 'error', cache: 'no-store',
              headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login, password }) });
            password = undefined;
            const body = await response.json();
            if (!response.ok) {
              const code = ['AUTH_INVALID_CREDENTIALS', 'AUTH_USER_DISABLED', 'AUTH_RATE_LIMITED'].includes(body?.error?.code) ? body.error.code : 'AUTH_INVALID_CREDENTIALS';
              return { state: 'unauthenticated', user: null, code };
            }
            if (typeof body?.data?.token !== 'string' || !body.data.user?.id) return { state: 'error', user: null, code: 'SERVICE_UNAVAILABLE' };
            await store.saveSession({ sessionToken: body.data.token, user: publicUser(body.data.user), expiresAt: body.data.session?.expiresAt });
            return await validateSession();
          } catch { return { state: 'error', user: null, code: 'NETWORK_ERROR' }; }
          finally { password = undefined; }
        });
      }
      async function logout() {
        return serialize(async () => {
          generation++;
          if (validation) await validation;
          try {
            const response = await authenticatedFetch(target('/auth/logout'), { method: 'POST', signal: AbortSignal.timeout(5000) });
            if (!response.ok) console.warn('[Eden Voice] Logout remoto não confirmado; encerrando sessão local.');
          } catch { console.warn('[Eden Voice] Logout remoto indisponível; encerrando sessão local.'); }
          finally { await store.clearSession(); }
          return publish({ state: 'unauthenticated', user: null });
        });
      }
      return { login, logout, validateSession, authenticatedFetch,
        getCurrentUser: async () => publicUser((await store.getSession())?.user) };
    },
  };
})();
