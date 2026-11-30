(() => {
  const invalidCodes = new Set(['AUTH_REQUIRED', 'AUTH_SESSION_EXPIRED', 'AUTH_SESSION_REVOKED', 'AUTH_USER_DISABLED', 'AUTH_INVALID_TOKEN']);
  globalThis.EdenAuthenticatedFetch = {
    create({ apiBaseUrl, store, fetchImpl = fetch, onRequired = () => {} }) {
      const base = new URL(apiBaseUrl);
      return async (url, options = {}) => {
        const target = new URL(url, base.origin);
        if (target.origin !== base.origin || !['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('API_TARGET_INVALID');
        const session = await store.getSession();
        if (!session) {
          await onRequired('AUTH_REQUIRED');
          return new Response(JSON.stringify({ success: false, error: { code: 'AUTH_REQUIRED' } }), { status: 401 });
        }
        if (options.expectedUserId && options.expectedUserId !== session.user.id) return new Response(JSON.stringify({ error: { code: 'AUTH_FORBIDDEN' } }), { status: 403 });
        const { expectedUserId, ...requestOptions } = options;
        const headers = new Headers(options.headers);
        headers.set('Authorization', `Bearer ${session.sessionToken}`);
        const response = await fetchImpl(target.href, { ...requestOptions, headers, credentials: 'omit', redirect: 'error', cache: 'no-store' });
        if (response.status === 401) {
          const body = await response.clone().json().catch(() => null);
          const code = body?.error?.code;
          // Provider 401s are not necessarily session failures. Only our auth contract invalidates.
          if (invalidCodes.has(code)) {
            if (await store.clearSession(session.sessionToken)) await onRequired(code);
          }
        }
        return response;
      };
    },
  };
})();
