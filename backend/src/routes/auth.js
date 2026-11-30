export default async function authRoutes(app, { auth }) {
  app.post('/auth/login', { bodyLimit: 8192, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async request => ({ success: true, data: await auth.login(request.body) }));
  app.get('/auth/me', { preHandler: app.authenticateRequest }, async request => ({ success: true, data: { user: request.user } }));
  app.post('/auth/logout', { preHandler: app.authenticateRequest }, async request => {
    await auth.logout(request);
    return { success: true, data: {} };
  });
}
