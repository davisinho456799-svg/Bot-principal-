# Diagnóstico público da Toomics no GitHub Actions

O objetivo inicial é medir o que uma requisição HTTP anônima no runner recebe. O workflow não envia ao Discord, não transmite para a Discloud e não lê banco de dados. O acesso real continua sem validação. Não há autorização implícita para consultar um site que não permita automação. Mantenha o teste desativado até confirmar permissão para a consulta e ausência de pausa vigente.

## Auditoria do bot

- Em `services/monitor-service.ts`, `runMonitorRound` seleciona obras ativas, aplica as pausas e usa `fetchListingWithTrace`. A listagem tenta o navegador e admite leitura HTML independente em erros elegíveis. Recusa HTTP e interrupção de autenticação da Toomics impedem essa segunda consulta.
- `services/browser-chapter-capture.ts` abre o contexto da Toomics separado do contexto de Lezhin e Toptoon. `findRenderedChapters` extrai cards. `captureGroups` captura os grupos. `toomics-auth.ts` valida as origens e evidências de sessão. O diagnóstico externo não usa credenciais, cookies ou sessão persistida.
- `monitor-listing.ts` e `toomics-pause.ts` tratam exclusão local e prazos, inclusive Retry-After. Esses arquivos de pausa e o estado do banco não são visíveis no GitHub. Não mantenha dois monitores ativos para a mesma obra. Uma pausa ou recusa na Discloud não autoriza a execução por outra rede.
- A lógica atual compara chaves, números, datas e histórico, mantém entregas pendentes, publica e confirma grupos. `postStrip`, `buildStrip` e `addReleaseBanner` reutilizam a captura ou Sharp. Toptoon tem pares e reservas próprios. Nada disso é alterado aqui.

## Primeiro teste, somente após aprovação

1. Confirmar acesso automatizado autorizado, ausência de pausa nas duas origens e situação do monitor local. O alvo fixo é a obra 1, Someone Stop Her!, código 7189. A referência é a URL fornecida e presente nas fixtures do projeto. Não se consultou o cadastro atual. Se houver mudança de link, revisar o alvo antes de autorizar.
2. Execute manualmente o workflow na branch `dev/toomics-actions`. A branch padrão `bot` precisa manter o registro do workflow. A publicação por push não dispara a consulta.
3. O agendamento está desligado. Não inclua credenciais no repositório, em variáveis públicas ou no chat.
4. A ação precisa de leitura de conteúdo e de Actions pelo token efêmero. Para detectar revogação durante a preparação, a etapa final exige também o segredo de Actions `TOOMICS_POLICY_READER`, restrito a este repositório com permissão **Variables: Read-only** para consultar as variáveis atuais pela API. Nenhuma permissão de escrita é necessária nesse token. Sem acesso de leitura, a consulta externa não ocorre. Use variáveis de repositório, sem sobreposição de organização ou ambiente. A consulta de metadados rejeita respostas paginadas incompletas.
5. A autorização exige uma revisão e janela válidas. Antes da requisição, o programa verifica novamente o ID, tentativa, número, repositório, workflow, SHA, evento, histórico, variáveis e prazos. Uma alteração de política durante o preparo cancela a consulta. Nem a reexecução de um job nem a repetição do workflow com o mesmo ID estão autorizadas. Ações simultâneas compartilham o grupo de concorrência.
6. Examinar o job `toomics-listing` e seu resumo. Job pulado, testes offline e HTTP 200 isolado não comprovam acesso aos cards. Retirar a autorização depois do teste.

| Variável | Política |
|---|---|
| TOOMICS_APPROVED_SHA | SHA completo da revisão aprovada, incluindo o workflow. Sem correspondência, nenhuma consulta. |
| TOOMICS_CLEAR_UNTIL | Fim da janela autorizada em UTC ISO 8601. Sem data futura, nenhuma consulta. |
| TOOMICS_PAUSE_UNTIL | Pausa administrativa em UTC ISO 8601. Enquanto estiver vigente ou for inválida, nenhuma consulta. |
| TOOMICS_LAST_CHAPTER | Referência numérica opcional ou chave histórica completa da obra, com ponto para frações. Sem referência, candidates é nulo. |
| TOOMICS_INTERVAL_HOURS | Inteiro de 3 a 72. Padrão de 3 horas mínimas desde a consulta anterior. |
| TOOMICS_PERIODIC | Reservada para uma possível etapa futura. Não existe cron nesta revisão. |
| TOOMICS_REVIEWED_RUN | Após falha, ID da execução que foi revisada. Só uma nova execução manual pode retomar após todos os prazos, com autorização válida. |

## Persistência e falhas

Cada consulta gera um artefato imutável `toomics-state-<run_id>` com o arquivo `state.json`, inclusive após recusa. Ele guarda a versão, obra, SHA, execução, horário da consulta, intervalo, próximo horário permitido, Retry-After absoluto, recusa, exigência de revisão e última execução revisada. Os tempos são milissegundos UTC desde a época Unix. Não contém URLs das imagens ou dados de sessão. A retenção solicitada é 90 dias e depende da política do repositório.

A próxima execução identifica a consulta anterior pelas primeiras tentativas e baixa o artefato pelo ID. Execuções puladas e interrupções comprovadamente anteriores ao envio não apagam a pausa. São aplicados o maior prazo persistido e o intervalo atual. Revisão humana e redução de intervalo não antecipam o prazo gravado. Um Retry-After inválido bloqueia indefinidamente até investigação. Se a consulta pode ter iniciado e o artefato faltar, expirar ou for inválido, o monitor para. A busca percorre páginas de 100 execuções consecutivas até encontrar a última consulta possível. Lacunas, páginas indisponíveis, limite da API ou timeout impedem a consulta. Não excluir o workflow ou registros para desbloquear. Eventual recuperação exige auditoria e decisão separadas. A retenção não equivale a armazenamento permanente. Mantenha os nomes das etapas de consulta e de confirmação de não envio estáveis.

Os artefatos controlam apenas o diagnóstico externo. Não há sincronização de pausas com o processo da Discloud. Verifique os prazos locais antes de qualquer autorização.

## Interpretação

O Node 24 usa um único GET sem seguir redirecionamentos. O Chromium do runner analisa apenas o HTML recebido, em contexto offline, com scripts do site desligados. Não é uma medição de navegação interativa ou login. Uma interface que exija JavaScript pode produzir resultado inconclusivo. Cada card precisa de um link HTTPS da mesma origem com rota de detalhe aceita, obra 7189 e capítulo igual ao rótulo normalizado. Links controlados por onclick, destinos duvidosos e recomendações identificáveis são descartados. Formulários explicitamente ocultos em HTML podem coexistir com cards públicos. Estilos carregados externamente não são avaliados. Se o site só fornecer JavaScript ou outros formatos, o diagnóstico pode ser inconclusivo. O parser existente é reaproveitado. A ordem das miniaturas numeradas vem dos atributos 1, 2 e 3. URLs de outros hosts, com credenciais, consultas, fragmentos ou formatos não admitidos são descartadas. Não são coletadas páginas internas dos capítulos.

- `listing` significa que pelo menos um capítulo e um endereço de miniatura foram reconhecidos. `cards` conta cards inspecionados. `ignored` indica perdas. `latest` é o maior número lido. `candidates` compara apenas com a referência fornecida, sem confirmar publicação ou novidade no histórico real.
- `refused`, `restricted`, `redirect`, `ambiguous` e `inconclusive` interrompem o diagnóstico. Falhas de transporte, formato e inspeção também encerram sem tentativa alternativa. O resumo não expõe HTML, URLs de imagens, cabeçalhos ou segredos. O objeto de capítulos existe somente na memória.
- Testar localmente em diretório temporário com `RUNNER_TEMP` definido, executar `bash scripts/toomics-actions/prepare.sh`, entrar em `$RUNNER_TEMP/toomics-probe` e executar `NODE_ENV=production CHROME_PATH=/caminho/do/chromium node --import tsx --test scripts/toomics-actions/probe.test.mjs`. As respostas são fictícias. A instalação usa npm ci com versões travadas.

## Recuperação e retenção

Antes do download, a API deve confirmar um único artefato não vazio, vigente e vinculado à execução esperada. O monitor nunca recua para um estado mais antigo quando o último falta. Imediatamente antes do envio, são conferidos também os horários da etapa na primeira tentativa pelo histórico do GitHub. O instante registrado precisa estar dentro dessa etapa com tolerância de 60 segundos. A hora de conclusão do servidor impõe um segundo intervalo mínimo, inclusive se o runner tiver relógio adiantado ou atrasado. Esse limite pode prolongar a espera pelo tempo da etapa. Não permite deduzir o Retry-After.

O resumo da execução inclui uma segunda cópia do JSON de controle, sem dados de sessão. Antes do vencimento, arquive o JSON conferido em local administrativo com acesso restrito. A retenção de resumos também depende do GitHub. Para manter uma referência independente dos artefatos, um administrador pode salvar a cópia conferida na variável de repositório TOOMICS_STATE_BACKUP. A variável é opcional, lida pela permissão já existente e nunca atualizada pelo runner. Um registro da mesma execução deve concordar com os prazos e a recusa. Um registro mais antigo não pode impor uma pausa que a consulta posterior tenha violado. Divergências bloqueiam. A cópia nunca substitui o artefato nem concede autorização.

Se faltar o estado, suspenda a autorização, preserve os registros e confira execução, SHA, horários, recusa e Retry-After contra a cópia arquivada. Uma falha temporária de API permite nova avaliação em uma nova execução autorizada após restabelecimento. Expiração definitiva exige decisão separada para restaurar a cadeia de confiança. Não existe desbloqueio automático por decurso de prazo ou por edição da variável. O monitor não possui armazenamento permanente autônomo com as permissões atuais.

## Identidade e histórico

Dentro da obra 7189, o número canônico e o código de episódio precisam concordar nos dois sentidos em cada listagem. Conflitos entre link, rótulo, atributos de obra, episódio ou número nos ancestrais interrompem a listagem com resultado inconclusivo e motivo operacional. Atributos desconhecidos e novos formatos precisam de revisão. Identificadores de outra obra não participam da deduplicação. Não há reconciliação entre listagens distintas de códigos de episódio.

A referência aceita o número ou a chave exata produzida por buildChapterKey para a plataforma e o título cadastrados. Apenas o componente numérico é normalizado. Por exemplo, 135.50 equivale a 135.5 e 123.0 equivale a 123. Não adivinhe títulos alternativos nem use chaves de homônimos. Confirme a obra antes de fornecer a referência. Uma chave incompatível interrompe o processamento antes da consulta. O diagnóstico compara com uma referência, sem editar ou importar o histórico do banco.

Formulários ocultos explicitamente e templates inativos podem coexistir com a listagem. Uma senha potencialmente visível na presença de folhas de estilo gera resultado inconclusivo com motivo login_visibility. Não se baixam folhas de estilo. Desafios explícitos continuam prioritários.

## Resultado assinado opcional

A exportação exige `TOOMICS_EXPORT_RESULTS=true`, linha de base válida e entre 1 e 10 candidatos. Só habilite após verificar autorização para divulgar os endereços públicos das miniaturas. O repositório é público. A assinatura comprova autoria e integridade, sem oferecer confidencialidade. A etapa de assinatura usa exclusivamente o segredo Ed25519 `TOOMICS_SIGNING_PRIVATE_KEY`. O arquivo `result.json` fica no artefato `toomics-result-<run_id>` por sete dias, separado do estado de pausas. Sem candidatos, o diagnóstico válido pode terminar sem esse artefato.

O consumidor na Discloud deve validar repositório, branch, workflow, SHA, execução, tentativa, prazo de 24 horas, assinatura e cadastro da obra. A entrega permanece desligada até validar o acesso sem sessão, as reservas, a reconciliação e a ausência de outro monitor ativo. Não há endpoint público.

### Referência do último capítulo

O passo de consulta lê TOOMICS_LAST_CHAPTER de Variables e de Secrets do repositório.
Se ambos estiverem preenchidos, devem identificar o mesmo capítulo da obra 7189.
Qualquer valor inválido ou conflito interrompe o processamento antes da requisição.
A exportação exige ao menos uma referência válida. Sem exportação ainda é possível
diagnosticar uma listagem sem referência, sem classificar o acervo como novo.
O diagnóstico de política em bot verifica somente a variável numérica. Um resultado
baselinePresent=false não determina se existe segredo ou chave histórica utilizável.
O segredo não autoriza a consulta e não substitui o histórico PostgreSQL.
