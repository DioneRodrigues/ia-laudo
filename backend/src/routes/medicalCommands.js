export default async function medicalCommandRoutes(app, { commandRuntime }) {
  app.get('/medical-commands', async request => {
    const commands = await commandRuntime.load(request);
    return { success: true, commands, data: { commands, source: commandRuntime.source, doctorUserId: request.user?.id || null } };
  });
}
