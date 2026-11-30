# FASE 1 — Fundação PostgreSQL

## Escopo e compatibilidade

Backend JavaScript ESM/Fastify preservado. Prisma e Prisma Client fixados em **6.19.3**, versão estável da linha 6 compatível com o gerador JavaScript atual. Argon2 fixado em **0.44.0** exclusivamente para bootstrap. Referências: [Prisma 6.19](https://www.prisma.io/blog/announcing-prisma-6-19-0), [datasource PostgreSQL](https://www.prisma.io/docs/orm/v6/prisma-schema/overview/data-sources).

O pool é criado por instância do backend e fechado com Fastify. A conexão é lazy: sem `DATABASE_URL`, o backend funciona normalmente. Banco indisponível também não impede o processamento clínico legado. `/health` mantém seu contrato; Docker continua usando esse endpoint. Nenhuma alteração no `/transcribe`, extensão, regras clínicas, comandos ou admin atual. O usuário ADMIN do banco ainda **não faz login**: autenticação e RBAC pertencem à FASE 2. Flags de autenticação/comandos/perfis/áudio ainda não são implementadas nesta fase.

## Modelos e migration

`prisma/migrations/20261112000100_database_foundation/migration.sql` cria:

- `User`: UUID, login único, hash de senha, role ADMIN/DOCTOR, active, mustChangePassword e timestamps.
- `DoctorProfile`: relação única com usuário, perfil complementar vazio por padrão, vocabulário e editor opcional.
- `Session`: tokenHash único, usuário, datas de atividade/expiração/revogação, IP e userAgent opcionais. Nenhuma sessão é emitida nesta fase.
- `AuditEvent`: ator opcional (permite eventos de sistema), ação, entidade, metadata JSONB e timestamp.

Índices: login; userId do perfil; updatedBy; tokenHash; userId e expiresAt da sessão; actorUserId e createdAt da auditoria. Relações usam DELETE RESTRICT para preservar histórico. IDs UUID são gerados pelo Prisma. Timestamps usam timestamptz. Login do bootstrap é normalizado para minúsculas; a constraint SQL UNIQUE é sensível a maiúsculas. Os futuros serviços de usuários/login devem aplicar a mesma normalização. O schema não implementa RBAC por si só.

Metadata é livre no schema; produtores devem usar listas explícitas de campos permitidos. O bootstrap salva somente `{ source: 'admin_bootstrap' }`. Nunca salvar senha, passwordHash, tokens, Authorization ou chaves em metadata/logs.

## Variáveis

- `DATABASE_URL`: conexão privada PostgreSQL, opcional no runtime legado; obrigatória para migrations/validação/bootstrap. Codificar caracteres especiais das credenciais na URL. Em conexões remotas, configurar TLS conforme o provedor.
- `BOOTSTRAP_ADMIN_LOGIN`, `BOOTSTRAP_ADMIN_NAME`, `BOOTSTRAP_ADMIN_PASSWORD`: somente no bootstrap manual. Sem senha padrão. Senha de 12 a 1024 caracteres. Remover as variáveis depois.
- `TEST_DATABASE_URL`: somente testes, banco descartável. Nunca apontar para produção.

Exemplo de formato (substituir todos os marcadores):

```text
postgresql://USUARIO:SENHA@HOST:5432/eden_voice?schema=public&connect_timeout=3&pool_timeout=2
```

O cliente aplica connect_timeout=3 e pool_timeout=2 quando ausentes. O health check usa transação com maxWait de 2 s e timeout de 3 s; esses limites não são um SLA global e podem ser ajustados pela configuração de conexão.

`backend/.env.example` contém somente as novas variáveis desta fase. Não substitua seu `.env` existente; acrescente os valores necessários. A extensão nunca recebe DATABASE_URL.

## Instalação e implantação

No diretório `backend`:

```sh
npm ci
npm run db:generate
npm run db:validate
npm run db:migrate
npm run db:status
```

Os comandos Prisma leem `.env` ou variáveis do ambiente. `db:migrate` executa `prisma migrate deploy`, aplicando apenas migrations versionadas; repetir é seguro. Não usar `db push`, `migrate reset` ou `migrate dev` em produção. A aplicação não aplica migrations automaticamente ao iniciar.

No EasyPanel, provisionar PostgreSQL separado com volume persistente, rede privada, credenciais próprias e backup. Manter a porta do banco fora da internet. Construir a imagem com Build Path `backend`. A imagem inclui schema, migrations, CLI Prisma, cliente gerado e o script de bootstrap. Antes de direcionar tráfego para ela, executar `npm run db:migrate` uma vez como etapa de release usando credencial de migração. Configurar DATABASE_URL no serviço backend; o usuário de runtime precisa de permissões para as operações da aplicação, sem necessidade de permissões DDL. O schema deve estar no search_path configurado pela URL.

O Docker instala OpenSSL e gera o cliente dentro da imagem Linux; não copia binários do macOS. Nenhuma migration é executada no build. O volume de PostgreSQL é separado de `/app/uploads`; os áudios continuam temporários no servidor nesta fase.

## Bootstrap opcional

Injetar as três variáveis BOOTSTRAP_ADMIN por mecanismo de segredos do ambiente (ou arquivo `.env` local com acesso restrito). Não passar a senha como argumento de linha de comando nem colocá-la em histórico de shell/Git.

```sh
npm run db:bootstrap-admin
```

Cria usuário ADMIN com `mustChangePassword=true`, senha Argon2id (64 MiB, 3 iterações, paralelismo 1) e evento USER_CREATED, atomicamente. Login já existente resulta em `BOOTSTRAP_LOGIN_EXISTS`: nunca redefine senha, promove usuário ou duplica auditoria. A transação também protege contra execução concorrente via índice único. Não cria DoctorProfile para ADMIN. O admin legado continua usando suas configurações anteriores.

## Endpoint novo

`GET /health/database` — público, sem detalhes de conexão, sem contagens, sem dados clínicos:

- 200: `{ "success": true, "data": { "database": "up" } }`
- 503 sem URL: `{ "success": false, "error": { "code": "DATABASE_NOT_CONFIGURED", "message": "Banco de dados não configurado." } }`
- 503 em falha: código `DATABASE_UNAVAILABLE`, mensagem genérica.

Verifica conectividade com SELECT 1, não substitui `db:status` para verificar migrations. Não expõe stack, SQL ou credenciais. Não trocar o healthcheck legado por esse endpoint até uma fase em que PostgreSQL seja dependência obrigatória.

## Testes e validação manual

```sh
npm test
npm run test:database
```

O segundo comando exige TEST_DATABASE_URL. Cria um schema aleatório `phase1_*`, aplica a migration duas vezes, valida conexão, bootstrap Argon2id, unicidade do login/perfil/tokenHash, relações e chaves estrangeiras, JSONB, rollback transacional e health real. Ao terminar, remove somente o schema aleatório. O usuário de teste precisa de CREATE SCHEMA; use um banco exclusivo descartável. Se o processo for interrompido, um schema `phase1_*` pode ficar para limpeza manual nesse banco de testes.

Validação manual:

1. Sem DATABASE_URL, iniciar o backend e conferir `/health` = 200, `/health/database` = 503. Confirmar ditado e monitoramento legados.
2. Configurar banco de homologação, executar migrate/status, conferir as quatro tabelas e índices.
3. Iniciar backend com URL válida: `/health/database` = 200.
4. Parar somente o banco de homologação: `/health/database` = 503 genérico, `/health` = 200 e fluxo legado não depende do banco.
5. Executar bootstrap opcional; consultar somente id/login/role/active/mustChangePassword e evento USER_CREATED (evitar exibir passwordHash).
6. Repetir bootstrap: deve falhar sem alterar usuário ou acrescentar evento.

## Backup e rollback

Configurar backups no serviço gerenciado/provedor ou ferramenta de operação externa, nunca em timer da aplicação. Definir com o responsável: frequência, retenção, criptografia, acesso mínimo, RPO/RTO e destino separado. Usar snapshots/PITR do provedor ou pg_dump em formato custom via job externo, com segredos fora de argumentos/logs; testar restauração com pg_restore em banco isolado e registrar o resultado. Fazer backup antes de migrations. Quando a FASE 6 existir, incluir storage de áudio e sua correspondência com metadata na política de backup; nesta fase não há storage persistente novo de áudio.

Rollback funcional: voltar para a imagem anterior e remover DATABASE_URL do serviço se necessário. As tabelas novas podem permanecer; são aditivas e não usadas pelo fluxo legado. Não apagar usuários/auditoria nem rodar reset para rollback. Uma reversão física exige backup validado e migration específica revisada; não existe down destrutivo automático.

## Limites desta entrega

Provisionamento de produção, credenciais, backups agendados e validação no EasyPanel são operacionais. Não houve migration em banco de produção. Não há login novo, emissão/validação de sessões, autorização, CRUD, alteração de prompts ou persistência de áudio. Expiração de sessões e política de senhas serão implementadas na FASE 2, não inferidas apenas pela existência das colunas.
