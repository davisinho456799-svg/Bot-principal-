# Toomics em desenvolvimento

As pausas usam TOOMICS_PAUSE_DIR ou .local/toomics-pauses no diretório de trabalho do processo. Use um caminho estável, exclusivo do usuário do processo, sem links simbólicos, modo 0700, em volume Linux que permita hard links. Os arquivos são privados. A sondagem verifica a escrita e a publicação por link antes da consulta. Arquivos temporários reconhecidos com mais de 24 horas são removidos. Prevalece o maior prazo válido.

Se a sondagem falhar, a consulta é ignorada. Se a gravação falhar após um 403, a pausa fica em memória e o erro de persistência é registrado separadamente. Uma reinicialização pode perder essa pausa. A recuperação histórica independe do volume.

A Discloud não foi testada. Uma troca de contêiner pode perder todo o diretório. Antes de habilitar consultas, validar a retenção com um arquivo fictício após reinício e substituição do contêiner. Se não houver garantia, manter o monitor Toomics desligado. Usar uma única instância, pois a exclusão mútua é local ao processo.

Para /monitor teste, o usuário precisa gerenciar o servidor e visualizar o canal. O bot precisa visualizar o canal e anexar arquivos para a prévia ao vivo. Usar origem:privado para evitar publicações. Para origem:historico, informar a obra e garantir que ambos possam visualizar o canal de origem e ler o histórico. A consulta histórica não acessa o site.

Para reverter antes de publicar, manter a árvore de desenvolvimento separada e voltar à árvore anterior. Não remover os arquivos de pausa. Não há migração.
