# Consumidor experimental da obra 7189

O padrão é desligado. Não há endpoint, agendamento ou instalação automática de tabela.
O modo preview lê uma execução fixada e compara o histórico sem baixar imagens.
O modo deliver exige autorização do esquema proposto, backup restaurável, aprovação de acesso,
validação de pausas nas duas plataformas e exclusividade para a obra 1 em todas as instâncias.
A proposta usa ON DELETE RESTRICT. Decidir como arquivar entregas antes de permitir excluir uma obra.
Não aplicar este SQL em produção sem revisão. Integrar também as Fases 1–5 antes do deploy.

O consumidor usa GITHUB_ARTIFACT_TOKEN apenas com Actions read, TOOMICS_SIGNING_PUBLIC_KEY
Ed25519 PEM, TOOMICS_RESULT_WORKFLOW 462898346, TOOMICS_RESULT_RUN e TOOMICS_RESULT_SHA.
TOOMICS_ARTIFACT_MODE=deliver também requer TOOMICS_HANDOFF=exclusive-v1 e
TOOMICS_DELIVERY_CHANNEL igual ao canal cadastrado. Esse modo suspende a consulta agendada local
da obra 1 e pode enviar uma notificação real. Não usar para testes públicos.
Processa uma execução por inicialização. Lê apenas miniaturas permitidas, sem autenticação.
Uma falha gravada da obra exige revisão antes da entrega. Não liberar a entrega enquanto
o controle de pausas locais das Fases 1–5 não estiver integrado.

SENDING antigo ou UNCERTAIN exige conciliar pelo autor, canal e arquivo entre as últimas 100 mensagens.
Sem prova unívoca, revisar manualmente. Nunca limpar reservas para forçar reenvio.
Para reverter, interromper o consumidor, reconciliar pendências e restaurar a versão e variáveis
anteriores antes de reativar o monitor local. Preservar reservas e histórico.

Testes locais com Node 24, pg, sharp, tsx e Python 3
- node --test scripts/toomics-actions/preview.test.mjs
- node --import tsx scripts/toomics-actions/delivery.lab.mjs /tmp/receiver-pg.XXXXXXXX

O segundo exige cluster descartável vazio de PostgreSQL em socket Unix privado, utilizador lab,
sem TCP e com diretório data dentro da pasta do socket. Cria tabelas de teste apenas nesse ambiente.
