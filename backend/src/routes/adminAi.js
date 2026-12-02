import { requireRole } from '../plugins/auth.js';
import { createDoctorAiProfileService } from '../services/doctorAiProfileService.js';
import { createPromptTemplateService } from '../services/promptTemplateService.js';
export default async function adminAiRoutes(app, { database }) {
  const profiles = createDoctorAiProfileService(database), prompts = createPromptTemplateService(database);
  app.addHook('preHandler', app.authenticateRequest); app.addHook('preHandler', requireRole('ADMIN'));
  const result = data => ({ success: true, data });
  app.get('/admin/users/:doctorId/ai-profile', async r => result({ profile: await profiles.get(r.params.doctorId) }));
  app.patch('/admin/users/:doctorId/ai-profile', async r => result({ profile: await profiles.update(r.params.doctorId, r.body, r.user.id) }));
  app.get('/admin/users/:doctorId/vocabulary', async r => result({ terms: await profiles.listVocabulary(r.params.doctorId) }));
  app.post('/admin/users/:doctorId/vocabulary', async (r, reply) => reply.code(201).send(result({ term: await profiles.saveVocabulary({ doctorUserId: r.params.doctorId, body: r.body, actor: r.user.id }) })));
  app.patch('/admin/vocabulary/:id', async r => result({ term: await profiles.saveVocabulary({ id: r.params.id, body: r.body, actor: r.user.id }) }));
  app.get('/admin/prompts', async () => result({ prompts: await prompts.list() }));
  app.get('/admin/prompts/:key', async r => result({ prompt: await prompts.get(r.params.key) }));
  app.get('/admin/prompts/:key/versions', async r => result({ versions: await prompts.versions(r.params.key) }));
  app.post('/admin/prompts/:key/versions', async (r, reply) => reply.code(201).send(result({ prompt: await prompts.create(r.params.key, r.body, r.user.id) })));
  app.post('/admin/prompts/:key/versions/:version/activate', async r => result({ prompt: await prompts.activate(r.params.key, r.params.version, r.user.id) }));
}
