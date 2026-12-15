# Identidade de estudo no Eva PACS

## Evidência da aplicação

Inspeção dos arquivos estáticos publicados pelo PACS, sem sessão autenticada nem acesso a prontuários.

- O [bundle principal do PACS](https://pacs.evacenter.com/static/js/main.5a208e47.js) declara as rotas protegidas `/viewer/:id` e `/reportfullscreen/:id`. A consulta `getStudyWorkList` obtém `StudyWorklistType.id` e `getStudyOverlayData($id: UUID)` consulta `study(id: $id) { id … }`. A posição do estudo na lista também é consultada com IDs de estudo, incluindo `nextId` e `prevId`.
- O [módulo da lista de trabalho](https://pacs.evacenter.com/static/js/4977.4b8f870f.chunk.js) constrói o link do viewer usando o `id` da linha de estudo. O [módulo do viewer](https://pacs.evacenter.com/static/js/5385.74252b25.chunk.js) lê o parâmetro de rota `id`, usa IDs para selecionar estudos ativos e consulta o recurso de estudo por ID. O [módulo do laudo](https://pacs.evacenter.com/static/js/3545.7f0904ae.chunk.js) usa o parâmetro `id` na consulta e nas assinaturas do estudo.
- O UUID dessas rotas é a chave do registro de estudo no Eva PACS. A URL é derivada do registro persistido da lista. Reabrir o mesmo registro gera a mesma chave, enquanto selecionar outro registro no mesmo paciente ou em outro paciente gera outra chave. A extensão não cria esse UUID. O identificador tem o escopo da origem do PACS e não é tratado como um DICOM Study Instance UID. Os arquivos públicos não mostram a restrição de unicidade do banco nem permitem verificar unicidade entre instalações.
- A sequência A/A → A/B → B/C → A/A foi reproduzida em teste unitário com o formato de rota publicado. Uma confirmação operacional com registros de teste no ambiente autenticado exige acesso à lista de trabalho. A transcrição fornecida mostra o mesmo ID em três capturas da própria gravação.

## Comparação

Um UUID extraído de uma rota de estudo da origem exata `https://pacs.evacenter.com` e registrado junto ao `studyId` no snapshot original é evidência forte. A regra também funciona com snapshots anteriores que preservaram localmente `routeStudyId`. Um `data-study-id` sem esse vínculo mantém a regra anterior de comparação estruturada com `patientId`. Accession, Study Instance UID e exam ID permanecem disponíveis nessa comparação, sem promoção individual baseada em atributos DOM cuja procedência não foi verificada. Nomes, descrições e códigos de procedimento são contexto.

Uma divergência explícita de paciente ou de identificador comparável do estudo bloqueia a operação. Conflitos entre a rota e dados estruturados tornam aquela captura indisponível. Igualdade de rótulos ou ausência de identificadores não produz correspondência.

## Enriquecimento

A consulta auxiliar é `POST https://api.evacenter.com/graphql/`, operação `getStudyOverlayData`. O frontend nativo acrescenta cabeçalhos de autorização e organização. A extensão já fazia a consulta com credenciais do navegador e sem esses cabeçalhos. O código anterior condensava rejeição HTTP, erros GraphQL, problemas de rede, limite de tempo e ausência de dados do paciente em `PACS_STUDY_LOOKUP_UNAVAILABLE`. A causa exata de uma execução anterior exige o resultado daquela requisição.

A extensão usa a consulta apenas como enriquecimento no início. Ausência de resposta, autorização ou metadados opcionais não invalida um UUID obtido da rota comprovada. Os relatórios distinguem a fonte do campo do resultado do enriquecimento, sem armazenar credenciais nem o conteúdo de respostas de erro.
