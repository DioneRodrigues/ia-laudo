import { createDatabase } from '../src/database/client.js';
import { createPromptTemplateService } from '../src/services/promptTemplateService.js';
const database = await createDatabase();
try {
  const created = await createPromptTemplateService(database).bootstrap();
  console.info(`Bootstrap concluído: ${created.length} templates criados. Templates existentes preservados.`);
} catch { console.error('Falha no bootstrap de prompts. Verifique banco e migrations.'); process.exitCode = 1; }
finally { await database?.$disconnect(); }
