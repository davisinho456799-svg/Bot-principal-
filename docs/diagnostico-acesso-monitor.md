# Diagnóstico de acesso da Toomics

A Discloud executa main.js no Node 22. O monitor é escrito em TypeScript.
Os eventos aparecem no nível info, com event igual a monitor_access.
Agrupe por lookupId e confira workId. elapsedMs é o tempo acumulado da consulta.
A consulta manual de histórico do Discord não abre o navegador.

| Etapa | Leitura |
|---|---|
| chromium_start, chromium_start_failed | Tentativa de iniciar o Chromium e classe de falha, sem registrar o caminho local. Essa etapa não se repete se o navegador já estiver aberto. |
| context_ready, context_unavailable, page_creation_failed | Contexto compartilhado, versão efetiva e falhas anteriores à navegação. reusedContext indica que já havia uma promessa de contexto em memória. |
| listing_initial, login_document, listing_after_login | Status de cada documento principal, incluindo redirecionamentos. Um mesmo estágio pode aparecer várias vezes. |
| login_page_post | Resposta de POST assíncrono da mesma origem na página de login. Pode ser uma operação auxiliar. |
| cookies_initial, cookies_before_login, cookies_after_login | Quantidade de cookies aplicáveis à URL da obra. sessionCookies conta os sem vencimento persistente. null indica que não foi possível contar. |
| login_result, login_submit_failed, login_exception | Estado visual do formulário e falhas técnicas. O formulário desaparecer não comprova autenticação. |
| rendered_listing | Quantidade de capítulos e imagens, sinais da página e estado informado pelo login. |
| html_fetch, html_failure | Requisição independente do Node ou falha de transporte. O Node não importa os cookies do Playwright. |

O valor cloudflare_challenge corresponde ao cabeçalho cf-mitigated com valor challenge.
A presença de um Ray ID indica passagem pela infraestrutura da Cloudflare. Um título de bloqueio aumenta a evidência de uma página intermediária.
Um HTTP 403 isolado deixa a causa indeterminada. Para atribuir a recusa a uma regra de IP, é preciso confirmação do operador do site.
Um 401 indica exigência de autenticação naquele recurso. Cookies presentes não demonstram que a conta foi aceita.
Se o navegador abriu a página e o HTML retornou 403, examine os eventos separadamente.

A instrumentação não registra valores ou nomes de cookies, credenciais, URLs de requisições, cabeçalhos completos nem corpos das páginas. Não há novas tentativas de rede. Os contadores refletem um contexto compartilhado e podem variar com consultas simultâneas.
