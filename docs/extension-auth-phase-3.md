# Eden Voice Fase 3

A extensão exige login real para acessar o ditado e o histórico. A autenticação do backend da FASE 2 foi reutilizada. O rollout da autorização das rotas clínicas é controlado por `AUTH_REQUIRED`.

## Ativação

1. Atualize backend e extensão juntos.
2. Configure `AUTH_REQUIRED=true` no ambiente do backend e reinicie o serviço. O valor ausente ou `false` mantém temporariamente o modo legado. Tokens enviados são validados mesmo nesse modo; um token inválido nunca é convertido em acesso anônimo.
3. Recarregue a extensão em `chrome://extensions` e recarregue a página do PACS.
4. Use uma conta DOCTOR ativa, criada com os endpoints administrativos existentes. ADMIN também pode usar o ditado para homologação.

Não há migration nem nova dependência nesta fase. A `API_BASE_URL` existente é a única origem usada para login e transcrição. A configuração atual de desenvolvimento (`http://0.0.0.0:3009`) foi preservada e recebeu a permissão de host correspondente. Para produção, configure a URL HTTPS do backend e sua permissão específica no manifest antes de distribuir a extensão.

## Arquitetura

A UI envia login, logout e validação com `chrome.runtime.sendMessage`. O service worker controla a sessão e faz as chamadas ao backend. `authStore` guarda somente token, usuário público e expiração em `chrome.storage.local`, com acesso `TRUSTED_CONTEXTS`; o content script não pode ler esse armazenamento.

`authenticatedFetch` é o único ponto que monta o header Bearer. Ele restringe a origem ao backend configurado, omite cookies, rejeita redirects e remove a sessão apenas diante de respostas explícitas de autenticação inválida. Um 401 do provedor de transcrição não é confundido com sessão expirada.

O Blob permanece no IndexedDB da extensão. O broker existente conserva o canal binário privado; a chamada HTTP passa pelo service worker, que lê o Blob salvo pelo ID. O broker, o player e o envio verificam a conta proprietária. Logs locais também passam pelo worker, pois o content script perdeu acesso direto ao storage.

As gravações anteriores sem `ownerUserId` são preservadas, mas não são automaticamente atribuídas a quem fizer login. Não há migração de propriedade nesta fase.

## Fluxos

- **Startup:** loading → leitura de sessão → `/auth/me` → aplicativo ou login. Uma promise compartilhada evita validações simultâneas. A observação do DOM não reinicia a autenticação.
- **Login:** botão desabilitado com “Entrando...” → `/auth/login` → armazenamento → `/auth/me` → nome e aplicativo. O campo senha é apagado antes de aguardar a resposta.
- **Restauração offline:** o token não é apagado. Uma conta previamente armazenada pode capturar áudio offline, mas o processamento aguarda conexão e validação do backend.
- **Logout:** finaliza a captura em andamento para salvá-la, tenta `/auth/logout` e limpa a sessão local mesmo se o serviço não responder. O warning é fixo, sem credenciais.
- **Sessão expirada ou revogada:** a gravação já salva recebe `auth_required`; o erro tem stage `authentication`. A UI mostra login e informa que o áudio foi preservado.
- **Novo login:** a mesma conta encontra a gravação no Histórico e usa “Processar gravação pendente”. O ID, Blob, paciente e exame são reutilizados. Não há retry automático de `auth_required`.
- **Sem internet:** a gravação fica `pending`. Ao voltar online, a sessão é validada antes de retomar o processamento. Se estiver inválida, a gravação aguarda login.
- **Reload/contexto invalidado:** o IndexedDB conserva os registros. Após login, pendências reaparecem; operações interrompidas mantêm o mecanismo existente de recuperação. Inserção continua condicionada ao paciente/exame correto.

## Rotas clínicas protegidas

Com `AUTH_REQUIRED=true`:

| Método | Rota |
| --- | --- |
| POST | `/transcribe` |
| POST | `/classify-clinical-segments` |
| POST | `/monitoring` |
| POST | `/transcribe/:logId/status` |
| GET | `/medical-commands` |

A identidade `doctorUserId`, `doctorName` e `doctorLogin` vem de `request.user`. Campos enviados pelo cliente não a sobrescrevem. O callback de status também verifica a propriedade do registro, além do token de conclusão já existente.

O admin de transcrições mostra Médico e Login. Registros antigos mostram “Não identificado”. O monitoramento existente registra a interação clínica com a identidade autenticada; não foi criado um segundo evento de auditoria para duplicar esse registro. A auditoria de autenticação da FASE 2 continua intacta.

## Arquivos criados

- `extension/background/authStore.js`
- `extension/background/authenticatedFetch.js`
- `extension/background/authService.js`
- `extension/content/authService.js`
- `backend/test/extensionAuth.test.js`
- `backend/test/clinicalAuth.test.js`
- `backend/test/extensionAuth.browser.test.js`
- `docs/extension-auth-phase-3.md`

## Arquivos alterados nesta fase

- `extension/background/serviceWorker.js` e `apiBridge.js`
- `extension/content/apiClient.js`, `content.js`, `ui.js` e `monitoring.js`
- `extension/services/recordingProcessor.js`
- `extension/storage/broker.js`, `broker.html`, `logStore.js` e `player.js`
- `extension/utils/logger.js` e `errorMessages.js`
- `extension/styles/content.css`
- `extension/manifest.json`: módulo de autenticação no content script e host `http://0.0.0.0/*`; sem `<all_urls>` e sem nova permissão geral.
- `backend/src/app.js`
- `backend/src/routes/transcribe.js`
- `backend/src/services/transcriptionLogStore.js`
- `backend/public/admin.js` e `errorMessages.js`
- `backend/.env.example`
- `backend/package.json`
- `backend/test/audioRecovery.test.js`, `extensionStorage.test.js` e `browser.test.js`: fixtures atualizadas para o novo contrato de autenticação e status offline.

As alterações que já estavam no workspace antes desta fase foram preservadas.

## Testes

Em `backend/`:

```sh
npm test
npm run test:phase3
npm run test:phase3:browser
npm run test:audio
npm run test:browser
TEST_DATABASE_URL='URL_DE_UM_POSTGRESQL_EXCLUSIVO_PARA_TESTES' npm run test:auth
```

Resultados executados: `npm test` com 267 testes passando (253 anteriores + 14 novos); `test:phase3` com 14; `test:phase3:browser` com 9; regressão de ditado no Chrome com 44; recuperação de áudio e extensão instalada com 30; autenticação da FASE 2 com 21. Todos esses testes passaram. `git diff --check` também passou. O PostgreSQL temporário foi encerrado após os testes.

Os testes novos cobrem ausência/invalidação de token, login, logout offline, deduplicação de `/auth/me`, proteção de rotas, identidade do médico, redaction de logs, loading/login/ditado, restauração após reload, senha não persistida, IndexedDB real, 401 após captura, retomada explícita sem duplicação, offline e isolamento entre contas.

Os testes de navegador usam extensão instalada e backend simulado; a suíte existente de ditado usa microfone simulado e editor TipTap. A suíte de autenticação usa PostgreSQL temporário. A homologação no PACS real deve seguir os cenários abaixo.

## Validação manual

Pré-condições: backend com `AUTH_REQUIRED=true`, extensão atualizada, conta DOCTOR ativa e conta ADMIN para revogação. Mantenha o mesmo paciente/exame aberto ao reprocessar. Para revogar, use o endpoint existente `POST /admin/users/:id/revoke-sessions` com token ADMIN.

### Cenário A

1. Abra Eden sem sessão salva, ou clique em Sair.
2. Confirme que só aparecem marca, loading/login, sem Ditado, Máscaras ou Histórico.
3. Entre como DOCTOR.
4. Confirme o nome no painel.
5. Inicie e finalize uma gravação.
6. Transcreva e confira a inserção no Eden e a identificação do médico no monitoramento administrativo.

### Cenário B

1. Com a conta conectada, recarregue a página do Eden.
2. Confirme o loading antes de abrir o aplicativo.
3. Confirme que a sessão foi restaurada sem solicitar senha.

### Cenário C

1. Pelo backend/admin, revogue todas as sessões do DOCTOR.
2. Volte à extensão e faça a próxima chamada autenticada, por exemplo abrir Máscaras.
3. Confirme o retorno ao login.

### Cenário D

1. Inicie uma gravação como DOCTOR.
2. Em outro terminal, revogue as sessões desse usuário.
3. Finalize e tente transcrever.
4. Confirme login e a mensagem de áudio preservado.
5. Entre novamente com a mesma conta.
6. Abra Histórico e clique em “Processar gravação pendente”.
7. Confirme que há uma única gravação, com o mesmo ID e contexto, e confira o texto inserido.

### Cenário E

1. Com a sessão restaurada, desconecte a rede do computador. O modo offline do DevTools da página pode não afetar o service worker.
2. Grave, finalize e tente transcrever.
3. Confirme que o áudio aparece como pendente e continua reproduzível localmente.
4. Restaure a rede.
5. Confirme validação da sessão e processamento sem nova captura. Se a sessão tiver expirado, faça login e use a ação explícita do Histórico.

## Revisão de segurança

Busca executada:

```sh
rg -n 'localStorage|sessionStorage|Authorization|Bearer|sessionToken|tokenHash|password' extension --glob '*.js'
```

- Sem ocorrências de uso de `localStorage` ou `sessionStorage` na extensão para autenticação.
- Header Bearer montado exclusivamente em `background/authenticatedFetch.js`.
- `sessionToken` restrito aos módulos de background; nunca é devolvido à UI, inserido em DOM/dataset ou encaminhado ao PACS.
- Senha aparece apenas no input temporário, mensagem privada de login e corpo enviado ao backend. Não é persistida; o campo é limpo após envio e em mudanças de autenticação.
- Login e chamadas clínicas usam a mesma `API_BASE_URL`. Redirects e envio de credenciais para outra origem são bloqueados.
- Storage de sessão restrito a contextos confiáveis; o teste instalado confirma que o content script não consegue lê-lo.
- Logger sanitiza Authorization, tokens e senhas. Mensagens de erro de autenticação usam textos fixos. Testes verificam ausência do token e da senha nos logs e no DOM.
- O token de conclusão do monitoramento e a capacidade temporária do canal de áudio já existentes têm finalidades distintas do token de sessão.

## Rollback

1. Para compatibilidade temporária com extensão antiga, configure `AUTH_REQUIRED=false` e reinicie o backend. Isso reabre as rotas clínicas a chamadas sem sessão; use apenas durante rollback controlado.
2. Reimplante os artefatos anteriores do backend/extensão se necessário. O frontend novo continua exigindo login mesmo com o modo legado do backend.
3. Preserve o armazenamento da extensão; não desinstale a extensão nem limpe IndexedDB enquanto houver gravações pendentes.
4. Não há migration de banco para reverter. Não use `git reset` global neste workspace, que contém alterações anteriores.

## Pendências para Fase 4

Medical Commands por médico, CRUD Meus comandos, perfil de IA, customVocabulary, PromptTemplate, armazenamento permanente de áudio, novas políticas de retenção e migração do catálogo legado permanecem fora desta entrega.
