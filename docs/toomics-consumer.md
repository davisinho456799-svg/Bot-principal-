# Consumidor experimental da obra 7189

O padrão é desligado. Não há endpoint, agendamento ou instalação automática de tabela.
O modo preview lê uma execução fixada e compara o histórico sem baixar imagens.
O modo deliver exige autorização do esquema proposto, backup restaurável, aprovação de acesso,
validação de pausas nas duas plataformas e exclusividade para a obra 1 em todas as instâncias.
A proposta usa ON DELETE RESTRICT. Decidir como arquivar entregas antes de permitir excluir uma obra.
Não aplicar este SQL em produção sem revisão. Validar as Fases 1–5 no ambiente de destino antes do deploy.

O consumidor usa GITHUB_ARTIFACT_TOKEN apenas com Actions read, TOOMICS_SIGNING_PUBLIC_KEY
Ed25519 PEM, TOOMICS_RESULT_WORKFLOW 462898346, TOOMICS_RESULT_RUN e TOOMICS_RESULT_SHA.
TOOMICS_ARTIFACT_MODE=deliver também requer TOOMICS_HANDOFF=exclusive-v1 e
TOOMICS_DELIVERY_CHANNEL igual ao canal cadastrado. Esse modo suspende a consulta agendada local
da obra 1 e pode enviar uma notificação real. Não usar para testes públicos.
Por padrão processa uma execução por inicialização. Lê apenas miniaturas permitidas, sem autenticação.
Uma falha gravada da obra exige revisão antes da entrega. A entrega usa a trava e as pausas locais das Fases 1–5. Verificar se
o diretório das pausas sobrevive à substituição do contêiner.

SENDING antigo ou UNCERTAIN exige conciliar pelo autor, canal e arquivo entre as últimas 100 mensagens.
Sem prova unívoca, revisar manualmente. Nunca limpar reservas para forçar reenvio.
Para reverter, interromper o consumidor, reconciliar pendências e restaurar a versão e variáveis
anteriores antes de reativar o monitor local. Preservar reservas e histórico.

Testes locais com Node 24, pg, sharp, tsx e Python 3
- node --test scripts/toomics-actions/preview.test.mjs
- node --import tsx scripts/toomics-actions/delivery.lab.mjs /tmp/receiver-pg.XXXXXXXX

O segundo exige cluster descartável vazio de PostgreSQL em socket Unix privado, utilizador lab,
sem TCP e com diretório data dentro da pasta do socket. Cria tabelas de teste apenas nesse ambiente.

## Acompanhamento opcional de resultados

TOOMICS_FOLLOW_SIGNED=true em modo deliver verifica o GitHub a cada 15 minutos após a
conclusão da rodada anterior. Não inicia workflows. TOOMICS_RESULT_RUN passa a ser o menor
ID permitido. O SHA continua fixo. A prévia sempre exige ID exato. Não habilitar até
aprovar a origem dos dados, conferir backups e validar o acesso às imagens.

O consumidor considera apenas a execução mais recente. Falha, alteração de versão,
nova tentativa, artefato inválido ou entrega incerta interrompem o acompanhamento.
Execuções em espera ou sem resultado não geram publicação. Conferir lacunas de histórico
antes de retomar após indisponibilidade, pois não há reprodução automática de lotes antigos.
Para desligar, definir TOOMICS_ARTIFACT_MODE=off e reiniciar após conciliar entregas
pendentes e verificar que o agendador local respeitará as pausas da obra.
