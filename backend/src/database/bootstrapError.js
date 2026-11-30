// Return only fixed messages: raw Prisma errors may contain connection secrets.
export function formatBootstrapError(error) {
  const validationMessages = {
    login: 'Informe um login com 1 a 200 caracteres em ADMIN_LOGIN (ou BOOTSTRAP_ADMIN_LOGIN).',
    name: 'Informe um nome com 1 a 200 caracteres em ADMIN_NAME (ou BOOTSTRAP_ADMIN_NAME).',
    password: 'Informe uma senha com 12 a 1024 caracteres em ADMIN_PASSWORD (ou BOOTSTRAP_ADMIN_PASSWORD). A leitura no terminal não exibe os caracteres digitados.',
  };
  if (error.message === 'BOOTSTRAP_INVALID_INPUT') {
    return `BOOTSTRAP_INVALID_INPUT: ${Object.hasOwn(validationMessages, error.field) ? validationMessages[error.field] : 'Verifique login, nome e senha.'}`;
  }
  if (error.message === 'BOOTSTRAP_LOGIN_EXISTS' || error.code === 'P2002') return 'BOOTSTRAP_LOGIN_EXISTS: Login já cadastrado.';
  if (error.message === 'DATABASE_NOT_CONFIGURED') return 'DATABASE_NOT_CONFIGURED: Configure DATABASE_URL em backend/.env.';
  if (error.message === 'DATABASE_URL_INVALID' || error.code === 'ERR_INVALID_URL') return 'DATABASE_URL_INVALID: Verifique o formato de DATABASE_URL.';
  const code = error.code ?? error.errorCode;
  const databaseMessages = {
    P1000: 'Credenciais do PostgreSQL recusadas. Verifique DATABASE_URL.',
    P1001: 'Não foi possível conectar ao PostgreSQL. Verifique o serviço, a rede e DATABASE_URL.',
    P1002: 'O PostgreSQL não respondeu no prazo esperado.',
    P1003: 'O banco configurado não existe. Verifique DATABASE_URL.',
    P1010: 'O usuário do PostgreSQL não tem acesso ao banco configurado.',
    P2021: 'Tabela necessária ausente. Verifique se DATABASE_URL aponta para o banco e schema da FASE 1. Se este for o destino correto, aplique as migrations existentes com npm run db:migrate.',
    P2022: 'Coluna necessária ausente. Verifique o banco e schema da FASE 1 e suas migrations.',
    P2024: 'Tempo esgotado ao obter conexão com o PostgreSQL.',
    P2028: 'A transação não pôde ser concluída. Verifique a disponibilidade do PostgreSQL.',
  };
  if (Object.hasOwn(databaseMessages, code)) return `BOOTSTRAP_FAILED (${code}): ${databaseMessages[code]}`;
  if (error.name === 'PrismaClientInitializationError') return 'BOOTSTRAP_FAILED: Não foi possível inicializar a conexão Prisma. Verifique DATABASE_URL, disponibilidade do PostgreSQL e npm run db:generate.';
  return 'BOOTSTRAP_FAILED: Não foi possível criar o administrador.';
}
