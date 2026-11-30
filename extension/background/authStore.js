(() => {
  const KEY = 'edenVoiceSession';
  globalThis.EdenAuthStore = {
    create(storage) {
      const ready = storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
      let writes = Promise.resolve();
      const serialize = action => { const result = writes.then(action, action); writes = result.catch(() => {}); return result; };
      return {
        async getSession() { await ready; await writes; return (await storage.get(KEY))[KEY] || null; },
        async saveSession(session) {
          await ready;
          const { id, login, name, role } = session.user;
          await serialize(() => storage.set({ [KEY]: { sessionToken: session.sessionToken, user: { id, login, name, role }, expiresAt: session.expiresAt } }));
        },
        async clearSession(expectedToken) {
          await ready;
          return serialize(async () => {
            if (expectedToken && (await storage.get(KEY))[KEY]?.sessionToken !== expectedToken) return false;
            await storage.remove(KEY); return true;
          });
        },
      };
    },
  };
})();
