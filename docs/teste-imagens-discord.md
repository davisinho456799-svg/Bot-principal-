# Testar a montagem de imagens

A primeira execução apenas simula a entrega e salva os três originais e a prévia no artefato imagens-teste. O teste usa capítulos fictícios 41 a 43. Não consulta a Toomics, o banco nem o canal de produção.

## Preparar um canal privado

1. No Discord, abra Configurações de usuário → Avançado → Modo desenvolvedor. Crie um canal de texto privado e conceda ao bot Ver canal, Ler histórico, Enviar mensagens e Anexar arquivos.
2. No menu do canal, copie o ID do canal. No perfil do bot, copie o ID do usuário do bot.
3. No computador, abra Editar canal → Integrações → Webhooks → Novo webhook. Se a opção faltar, peça a alguém com a permissão Gerenciar webhooks. Escolha o canal privado e copie a URL. O ID do webhook é o número logo depois de /webhooks/ na URL. A parte seguinte é secreta. Nunca publique a URL ou um print dela.

## Conectar

- Em Settings → Secrets and variables → Actions → Secrets, crie DISCORD_TEST_WEBHOOK com a URL completa.
- O workflow já tem o canal de teste e o bot definidos. Deixe DISCORD_TEST_SEND desativada por enquanto.
- A instância de teste na Discloud precisa executar o código desta branch com DISCORD_TEST_CHANNEL_ID=1584241230945198101 e DISCORD_TEST_WEBHOOK_ID definido com o número do novo webhook no ambiente e Sharp instalado. Instalar a branch no GitHub não atualiza o bot da Discloud. Evite executar dois bots com o mesmo token. O bot recebe eventos GuildMessages e o webhook menciona o bot para entregar os anexos.
- Depois que o receptor estiver online, defina DISCORD_TEST_SEND como true. Em Actions → Montagem de teste no Discord, abra a execução revisada e escolha Re-run all jobs. Desative DISCORD_TEST_SEND após o teste.

O webhook envia os três originais. O bot deve responder no mesmo canal com montagem.png. A confirmação do GitHub cobre apenas a entrega dos originais. Se a resposta faltar, confira os IDs, a menção, as permissões e os logs da Discloud. Remover os dois IDs da Discloud e reiniciar desativa o receptor.
