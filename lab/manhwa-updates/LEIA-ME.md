# Laboratório do Manhwa Updates Bot

Cópia de [Manhwa-Updates/ManhwaUpdatesBot](https://github.com/Manhwa-Updates/ManhwaUpdatesBot/tree/4a5ba6539ffd814c9b51ed8c67bb108e3ba631c2), sob [Apache 2.0](LICENSE).
Foram mantidos os fontes originais, testes, configuração de exemplo e dependências.
Os arquivos demo.py, exemplo.json e este guia foram adicionados para o ensaio.
O laboratório fica separado do BotPrincipal e não faz parte do processo de inicialização dele.

## Ensaio local

Na raiz da branch lab/manhwa-updates, com uv instalado, execute no terminal

```sh
cd lab/manhwa-updates
uv sync --python 3.14 --frozen --extra dev --no-install-project
uv run --no-sync python demo.py
uv run --no-sync python -m pytest -q
```

A demonstração monta os componentes reais do discord.py para três capítulos fictícios
e imprime o JSON sem abrir conexão com o Discord. Veja [a saída](exemplo.json).
Os botões não recebem cliques no terminal. A galeria usa uma capa de exemplo
com endereço reservado. Não há montagem de duas miniaturas por capítulo.

## Limites

A coleta real depende de um serviço separado de catálogo e notificações por WebSocket
e de uma chave de acesso. Esse serviço não faz parte desta cópia.
Para testes futuros use uma fonte autorizada e um aplicativo Discord de teste separado.
Não reutilize o token, banco ou variáveis do BotPrincipal. Não conecte a Toomics.
Não faça merge da branch de laboratório na produção.
