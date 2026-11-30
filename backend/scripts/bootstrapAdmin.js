import { formatBootstrapError } from '../src/database/bootstrapError.js';
import { createDatabase } from '../src/database/client.js';
import { bootstrapAdmin } from '../src/database/bootstrapAdmin.js';
let database;
try {
  database = await createDatabase();
  if (!database) throw new Error('DATABASE_NOT_CONFIGURED');
  // Select one complete namespace; never mix legacy admin credentials with bootstrap.
  const explicitAdmin = Boolean(process.env.ADMIN_LOGIN?.trim());
  const input = explicitAdmin
    ? { login: process.env.ADMIN_LOGIN, name: process.env.ADMIN_NAME, password: process.env.ADMIN_PASSWORD }
    : { login: process.env.BOOTSTRAP_ADMIN_LOGIN, name: process.env.BOOTSTRAP_ADMIN_NAME,
      password: process.env.BOOTSTRAP_ADMIN_PASSWORD };
  delete process.env.BOOTSTRAP_ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
  await bootstrapAdmin(database, input);
  input.password = undefined;
  console.log('Administrador criado com sucesso.');
} catch (error) {
  console.error(formatBootstrapError(error));
  process.exitCode = 1;
} finally {
  await database?.$disconnect();
}
