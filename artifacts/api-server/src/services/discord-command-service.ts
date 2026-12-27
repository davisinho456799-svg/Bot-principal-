import { safeText } from "../lib/sanitize";
import { AuthenticationStopped } from "./toomics-auth";
import { historyMatch, historyNumbers } from "./monitor-chapter-guard";
import { ListingHttpError, ListingPausedError } from "./monitor-listing";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ComponentType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  detectedChaptersTable,
  monitorConfigTable,
  monitorHistoryTable,
  monitoredWorksTable,
} from "@workspace/db/schema";
import { logger } from "../lib/logger";
import {
  buildMonitorLinkDeltaPendingStatus,
  runMonitor,
  runResendNotification,
  runResendGroupNotification,
  runTestNotification,
} from "./monitor-service.js";
import { getActiveNumberedMonitorWorks } from "./monitor-work-list.js";
import { resolveMonitorWorkNumber } from "./monitor-work-numbering.js";
import { runMonitorDiagnostic, formatMonitorDiagnostic } from "./monitor-diagnostic.js";
import { MonitorUnavailableError } from "./monitor-execution.js";
import { handleMonitorReportCommand } from "./monitor-report-service.js";
import { formatMonitorLinkWarning, getMonitorLinkRedirect } from "./monitor-link-warning.js";

export const monitorCommandDefinition = new SlashCommandBuilder()
    .setName("monitor")
    .setDescription("Gerencia os manhwas monitorados")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild.toString())
    .addSubcommand((command) =>
      command
        .setName("adicionar")
        .setDescription("Adiciona um manhwa à monitoração")
        .addStringOption((option) =>
          option
            .setName("link")
            .setDescription("URL pública da obra ou da lista de capítulos")
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("nome")
            .setDescription("Nome da obra; se omitido, será obtido do link")
            .setRequired(false),
        )
        .addStringOption((option) =>
          option
            .setName("plataforma")
            .setDescription("Informe apenas se o domínio não identificar a plataforma")
            .addChoices(
              { name: "Lezhin", value: "lezhin" },
              { name: "Toomics", value: "toomics" },
              { name: "Toptoon", value: "toptoon" },
            )
            .setRequired(false),
        ),
    )
    .addSubcommand((command) =>
      command.setName("listar").setDescription("Lista os manhwas ativos"),
    )
    .addSubcommand((command) =>
      command
        .setName("renomear")
        .setDescription("Altera o nome de uma obra monitorada")
        .addIntegerOption((option) =>
          option
            .setName("id")
            .setDescription("Número atual exibido pelo /monitor listar; exige confirmação")
            .setMinValue(1)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("nome")
            .setDescription("Novo nome da obra")
            .setMinLength(1)
            .setMaxLength(200)
            .setRequired(true),
        ),
    )
    .addSubcommand((command) =>
      command
        .setName("editar_link")
        .setDescription("Altera o link de uma obra monitorada")
        .addIntegerOption((option) =>
          option
            .setName("obra")
            .setDescription("Número atual exibido por /monitor listar; exige confirmação")
            .setMinValue(1)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("link")
            .setDescription("Novo link público da obra ou da lista de capítulos")
            .setMinLength(1)
            .setMaxLength(2000)
            .setRequired(true),
        ),
    )
    .addSubcommand((command) =>
      command
        .setName("historico")
        .setDescription("Lista os últimos capítulos enviados ao Discord"),
    )
    .addSubcommand((command) =>
      command
        .setName("reenviar")
        .setDescription("Reenvia um capítulo; Toptoon usa duplas com reserva da principal")
        .addIntegerOption((option) =>
          option
            .setName("obra")
            .setDescription("Número atual da obra exibido pelo /monitor listar")
            .setMinValue(1)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("capitulo")
            .setDescription("Número do capítulo a reenviar, por exemplo 12 ou 12.5")
            .setRequired(true),
        ),
    )
    .addSubcommand((command) =>
      command
        .setName("reenviar_grupo")
        .setDescription("Reenvia 2 a 10 capítulos no cartão normal do monitor")
        .addIntegerOption((option) =>
          option
            .setName("obra")
            .setDescription("Número atual da obra exibido pelo /monitor listar")
            .setMinValue(1)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("capitulos")
            .setDescription("Números separados por vírgula, por exemplo 28, 29, 30")
            .setMinLength(3)
            .setMaxLength(200)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("mensagem_id")
            .setDescription("ID da mensagem do bot a substituir; vazio envia um novo aviso")
            .setMinLength(17)
            .setMaxLength(20)
            .setRequired(false),
        ),
    )
    .addSubcommand((command) =>
      command
        .setName("canal")
        .setDescription("Escolhe o canal que receberá as notificações")
        .addChannelOption((option) =>
          option
            .setName("canal")
            .setDescription("Canal de texto para as notificações")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        ),
    )
    .addSubcommand((command) =>
      command.setName("verificar").setDescription("Executa uma verificação agora"),
    )
    .addSubcommand((command) =>
      command
        .setName("diagnostico")
        .setDescription("Compara tempos sem enviar notificações ou alterar o agendamento")
        .addIntegerOption((option) =>
          option.setName("obra").setDescription("Número da obra; omita para comparar todas")
            .setMinValue(1).setRequired(false),
        ),
    )
    .addSubcommand((command) =>
      command
        .setName("teste")
        .setDescription("Testa uma obra específica ou escolhe uma aleatória")
        .addIntegerOption((option) =>
          option
            .setName("obra")
            .setDescription("Número atual da obra exibido pelo /monitor listar")
            .setMinValue(1)
            .setRequired(false),
        )
        .addStringOption(option => option.setName("origem")
          .setDescription("Prévia privada ao vivo ou histórico salvo sem consulta ao site")
          .addChoices({ name: "Histórico do Discord", value: "historico" }, { name: "Prévia privada", value: "privado" }))
        .addBooleanOption((option) =>
          option.setName("duas_imagens")
            .setDescription("Teste Toptoon com imagens 2 e 3 e principal como reserva")
            .setRequired(false),
        ),
    )
    .addSubcommand((command) =>
      command
        .setName("remover")
        .setDescription("Remove uma obra da monitoração")
        .addIntegerOption((option) =>
          option
            .setName("id")
            .setDescription("Número atual exibido pelo /monitor listar; exige confirmação")
            .setMinValue(1)
            .setRequired(true),
        ),
    )
    .addSubcommand((command) =>
      command.setName("erros").setDescription("Mostra os erros atuais do monitor"),
    )
    .addSubcommand((command) =>
      command.setName("resumo").setDescription("Consulta envios, checagens e falhas de imagem e embed nas últimas 24h"),
    )
    .addSubcommand((command) =>
      command.setName("resumo_configurar").setDescription("Escolhe o canal ou pausa o resumo automático diário")
        .addChannelOption(option => option.setName("canal").setDescription("Canal de texto para o resumo diário")
          .addChannelTypes(ChannelType.GuildText))
        .addBooleanOption(option => option.setName("ativo").setDescription("Ativar ou pausar somente o resumo diário")),
    )
    .toJSON();

type Platform = "lezhin" | "toomics" | "toptoon";

export function parseResendGroupChapters(value: string): string[] {
  const chapters = value.split(/[,\s]+/).filter(Boolean);
  if (
    chapters.length < 2 ||
    chapters.length > 10 ||
    chapters.some(chapter => !/^\d+(?:\.\d+)?$/.test(chapter))
  ) {
    throw new Error("Informe de 2 a 10 números de capítulo separados por vírgula.");
  }
  const normalized = chapters.map(chapter => chapter.replace(/^0+(?=\d)/, ""));
  if (new Set(normalized).size !== normalized.length) {
    throw new Error("A lista contém capítulos repetidos.");
  }
  return normalized;
}

function detectPlatform(link: string): Platform | null {
  const hostname = new URL(link).hostname.toLowerCase();
  if (hostname.includes("lezhin")) return "lezhin";
  if (hostname.includes("toomics")) return "toomics";
  if (hostname.includes("toptoon")) return "toptoon";
  return null;
}
function titleFromUrl(link: string) {
  const url = new URL(link);
  const slug = decodeURIComponent(url.pathname)
    .split("/")
    .filter(Boolean)
    .pop()
    ?.replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
  return slug || url.hostname.replace(/^www\./, "");
}

function normalizeUrl(link: string) {
  const url = new URL(link);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("O link precisa começar com http:// ou https://.");
  }
  return url.toString();
}

async function replyError(interaction: ChatInputCommandInteraction, message: string) {
  message = safeText(message);
  if (interaction.replied || interaction.deferred) {
    await interaction.editReply({ content: `❌ ${message}`, components: [] });
  } else {
    await interaction.reply({ content: `❌ ${message}`, ephemeral: true });
  }
}

function formatTestFailure(progress: string[], error: string): string {
  const header = "❌ **Teste não enviado**\n🧭 **Caminho do teste**";
  const footer = `\n\n❌ ${safeText(error).slice(0, 500)}`;
  const steps = progress.map((step, index) => `${index + 1}. ${step}`);
  let omitted = false;
  while (steps.length && (header + "\n" + steps.join("\n") + footer).length > 1930) {
    steps.shift();
    omitted = true;
  }
  return [header, ...(omitted ? ["… etapas iniciais omitidas por limite de espaço."] : []), ...steps].join("\n") + footer;
}
async function handleAdd(interaction: ChatInputCommandInteraction) {
  const rawLink = interaction.options.getString("link", true).trim();
  const requestedTitle = interaction.options.getString("nome")?.trim();
  const requestedPlatform = interaction.options.getString("plataforma") as Platform | null;

  let listingUrl: string;
  try {
    listingUrl = normalizeUrl(rawLink);
  } catch (error) {
    await replyError(interaction, error instanceof Error ? safeText(error.message) : "Link inválido.");
    return;
  }

  const platform = requestedPlatform ?? detectPlatform(listingUrl);
  if (!platform) {
    await replyError(
      interaction,
      "Não consegui identificar a plataforma. Use `plataforma: Lezhin`, `Toomics` ou `Toptoon`.",
    );
    return;
  }

  const [existing] = await db
    .select()
    .from(monitoredWorksTable)
    .where(eq(monitoredWorksTable.listingUrl, listingUrl))
    .limit(1);
  if (existing) {
    await interaction.editReply({
      content: `ℹ️ **${existing.title}** já está cadastrado como ${existing.active ? "ativo" : "pausado"}.\n${existing.listingUrl}`,
    });
    return;
  }

  const title = requestedTitle || titleFromUrl(listingUrl);
  const linkWarning = formatMonitorLinkWarning(title, getMonitorLinkRedirect(listingUrl, platform));
  const [work] = await db
    .insert(monitoredWorksTable)
    .values({ title, platform, listingUrl, active: true })
    .returning();
  const works = await getActiveNumberedMonitorWorks();
  const numberedWork = works.find((candidate) => candidate.id === work.id);

  await interaction.editReply({
    content: [
      `✅ **${work.title}** agora está sendo monitorado.`,
      `Plataforma: ${platform}`,
      ...(linkWarning ? [linkWarning] : []),
      `A primeira verificação será feita na próxima rodada e criará a linha de base sem repostar o histórico.`,
      numberedWork
        ? `Número atual da obra: ${numberedWork.displayNumber}`
        : "Consulte /monitor listar para conferir a lista atual.",
    ].join("\n"),
  });
}

async function handleList(interaction: ChatInputCommandInteraction) {
  const works = await getActiveNumberedMonitorWorks();

  if (!works.length) {
    await interaction.editReply({
      content: "Ainda não há manhwas ativos. Use `/monitor adicionar` para cadastrar o primeiro.",
    });
    return;
  }

  const lines = works.map(
    (work) => `• **Nº ${work.displayNumber} — ${work.title}** · ${work.platform}\n  ${work.listingUrl}`,
  );
  await interaction.editReply({
    content: `📚 **Manhwas monitorados (${works.length})**\nOs números mudam ao remover ou reativar obras. Consulte esta lista antes de usar os comandos.\n${lines.join("\n")}`.slice(0, 1900),
  });
}

async function handleEditLink(interaction: ChatInputCommandInteraction) {
  const workNumber = interaction.options.getInteger("obra", true);
  const selected = resolveMonitorWorkNumber(await getActiveNumberedMonitorWorks(), workNumber);
  if (!selected) {
    await replyError(interaction, `Não encontrei a obra nº ${workNumber}. Use /monitor listar para conferir a numeração atual.`);
    return;
  }

  let listingUrl: string;
  try {
    listingUrl = normalizeUrl(interaction.options.getString("link", true).trim());
  } catch (error) {
    await replyError(interaction, error instanceof Error ? safeText(error.message) : "Link inválido.");
    return;
  }

  const linkPlatform = detectPlatform(listingUrl);
  if (linkPlatform && linkPlatform !== selected.platform) {
    await replyError(
      interaction,
      `Esse link parece ser de ${linkPlatform}, mas **${selected.title}** está configurada como ${selected.platform}. Este comando altera apenas o link.`,
    );
    return;
  }
  if (listingUrl === selected.listingUrl) {
    await interaction.editReply({ content: `ℹ️ **${selected.title}** já usa esse link.` });
    return;
  }
  const linkWarning = formatMonitorLinkWarning(
    selected.title,
    getMonitorLinkRedirect(listingUrl, selected.platform as Platform),
  );

  const [duplicate] = await db
    .select()
    .from(monitoredWorksTable)
    .where(eq(monitoredWorksTable.listingUrl, listingUrl))
    .limit(1);
  if (duplicate && duplicate.id !== selected.id) {
    await replyError(
      interaction,
      `Esse link já está cadastrado para **${duplicate.title}** (${duplicate.active ? "ativo" : "pausado"}).`,
    );
    return;
  }

  const confirmId = `monitor-edit-link:${interaction.id}:${selected.id}`;
  const cancelId = `monitor-cancel:${interaction.id}`;
  const message = await interaction.editReply({
    content: [
      `Alterar o link de **${selected.title}** (nº ${selected.displayNumber})?`,
      `Atual: ${selected.listingUrl}`,
      `Novo: ${listingUrl}`,
      ...(linkWarning ? [linkWarning] : []),
      "Confira o título; a numeração pode ter mudado. O nome, a plataforma e o histórico de capítulos serão preservados.",
    ].join("\n"),
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(confirmId).setLabel("Confirmar alteração").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(cancelId).setLabel("Cancelar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  });

  let button;
  try {
    button = await message.awaitMessageComponent({
      componentType: ComponentType.Button,
      time: 60_000,
      filter: (candidate) =>
        candidate.user.id === interaction.user.id &&
        [confirmId, cancelId].includes(candidate.customId),
    });
  } catch (error) {
    logger.warn({ err: error, workId: selected.id }, "Confirmação de alteração do link não concluída");
    await interaction.editReply({
      content: "Confirmação não concluída. Nenhuma obra foi alterada. Use /monitor listar antes de tentar novamente.",
      components: [],
    });
    return;
  }

  await button.deferUpdate();
  if (button.customId === cancelId) {
    await interaction.editReply({ content: "Operação cancelada. Nenhuma obra foi alterada.", components: [] });
    return;
  }

  const [changed] = await db
    .update(monitoredWorksTable)
    .set({
      listingUrl,
      lastStatus: buildMonitorLinkDeltaPendingStatus(selected.listingUrl),
      updatedAt: new Date(),
    })
    .where(and(eq(monitoredWorksTable.id, selected.id), eq(monitoredWorksTable.active, true)))
    .returning();

  if (!changed) {
    await interaction.editReply({
      content: "Essa obra já foi removida ou pausada. Nenhuma outra obra foi alterada. Consulte /monitor listar.",
      components: [],
    });
    return;
  }

  await interaction.editReply({
    content: [
      `✅ Link de **${changed.title}** atualizado.`,
      `Novo link: ${changed.listingUrl}`,
      ...(linkWarning ? [linkWarning] : []),
      "Na próxima checagem, serão enviados apenas capítulos ainda não registrados no histórico; depois o monitor continua normalmente.",
    ].join("\n"),
    components: [],
  });
}

async function handleSetChannel(interaction: ChatInputCommandInteraction) {
  const channel = interaction.options.getChannel("canal", true);
  if (
    !("isTextBased" in channel) ||
    typeof channel.isTextBased !== "function" ||
    !channel.isTextBased() ||
    !("name" in channel)
  ) {
    await replyError(interaction, "Escolha um canal de texto válido.");
    return;
  }

  const [existing] = await db
    .select({ id: monitorConfigTable.id })
    .from(monitorConfigTable)
    .limit(1);

  if (existing) {
    await db
      .update(monitorConfigTable)
      .set({
        discordChannelId: channel.id,
        discordChannelName: channel.name,
        updatedAt: new Date(),
      })
      .where(eq(monitorConfigTable.id, existing.id));
  } else {
    await db.insert(monitorConfigTable).values({
      id: 1,
      discordChannelId: channel.id,
      discordChannelName: channel.name,
    });
  }

  await interaction.editReply({
    content: [
      "✅ Canal de notificações salvo.",
      `As próximas notificações serão enviadas em <#${channel.id}>.`,
      "Agora você pode usar `/monitor teste` para validar o envio.",
    ].join("\n"),
  });
}

async function handleHistory(interaction: ChatInputCommandInteraction) {
  const history = await db
    .select({
      workTitle: monitoredWorksTable.title,
      chapterNumber: monitorHistoryTable.chapterNumber,
      releaseDate: monitorHistoryTable.releaseDate,
      notifiedAt: monitorHistoryTable.notifiedAt,
    })
    .from(monitorHistoryTable)
    .innerJoin(monitoredWorksTable, eq(monitorHistoryTable.workId, monitoredWorksTable.id))
    .orderBy(desc(monitorHistoryTable.notifiedAt))
    .limit(15);

  if (!history.length) {
    await interaction.editReply({
      content: "📭 Ainda não há capítulos enviados pelo monitor.",
    });
    return;
  }

  const lines = history.map((item) => {
    const notifiedAt = item.notifiedAt.toLocaleString("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
    });
    const releaseDate = item.releaseDate ? ` · lançado em ${item.releaseDate}` : "";
    return `• **${item.workTitle}** · capítulo **${item.chapterNumber}** · notificado em ${notifiedAt}${releaseDate}`;
  });
  const suffix = history.length === 15 ? "\n\nMostrando os 15 mais recentes." : "";
  await interaction.editReply({
    content: [`📚 **Histórico de notificações**`, ...lines, suffix].join("\n").slice(0, 1950),
  });
}

async function previewHistory(
  interaction: ChatInputCommandInteraction,
  work: { id: number; title: string },
  reason: string,
) {
  const [config] = await db.select().from(monitorConfigTable).limit(1);
  const guild = interaction.guild;
  const channel = guild && config?.discordChannelId
    ? await guild.channels.fetch(config.discordChannelId).catch(() => null) : null;
  const member = await guild?.members.fetch(interaction.user.id).catch(() => null);
  const permissions = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory];
  if (!channel?.isTextBased() || !member || !guild?.members.me ||
      !channel.permissionsFor(member)?.has(permissions) ||
      !channel.permissionsFor(guild.members.me)?.has(permissions)) {
    await replyError(interaction, "O usuário e o bot precisam visualizar o canal e ler o histórico.");
    return;
  }
  const rows = await db.select({
    number: detectedChaptersTable.chapterNumber,
    publishedAt: detectedChaptersTable.publishedAt,
  }).from(detectedChaptersTable).where(eq(detectedChaptersTable.workId, work.id));
  const numbers = historyNumbers(rows);
  let imageUrl: string | undefined;
  const lines = [`📚 **Histórico de ${work.title}** · ${reason}`,
    "Prévia privada. Nenhum lançamento enviado.",
    numbers.length ? `Últimos capítulos registrados como publicados: ${numbers.slice(0, 5).join(", ")}.`
      : "Nenhum capítulo publicado com numeração confiável."];
  if (numbers.length) {
      const recent = await channel.messages.fetch({ limit: 100, cache: false }).catch(() => null);
      const original = recent?.find(m => m.author.id === interaction.client.user.id &&
        !m.webhookId && historyMatch(m.content, work.title, numbers) &&
        m.attachments.some(file => /^chapter-release-\d+-\d+\.png$/.test(file.name)));
      if (original) {
        imageUrl = original.attachments.find(file => /^chapter-release-\d+-\d+\.png$/.test(file.name))?.url;
        lines.push(`[Abrir montagem original no Discord](${original.url})`);
      } else {
        lines.push(recent ? "Não encontrei a montagem nas últimas 100 mensagens do canal."
          : "Não consegui consultar o histórico do canal.");
      }
  }
  await interaction.editReply({
    content: lines.join("\n"), allowedMentions: { parse: [] },
    embeds: imageUrl ? [{ image: { url: imageUrl } }] : [],
  });
}

export async function executeManhwaCommand(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ ephemeral: true });
  if (["resumo", "resumo_configurar"].includes(interaction.options.getSubcommand())) {
    try {
      await handleMonitorReportCommand(interaction, interaction.options.getSubcommand() === "resumo_configurar");
    } catch (error) {
      await replyError(interaction, error instanceof Error && !("code" in error)
        ? safeText(error.message) : "Não foi possível consultar o resumo. Confira o schema e as permissões; nenhum lançamento foi enviado.");
    }
    return;
  }
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === "adicionar") {
    await handleAdd(interaction);
    return;
  }
  if (subcommand === "listar") {
    await handleList(interaction);
    return;
  }
  if (subcommand === "editar_link") {
    await handleEditLink(interaction);
    return;
  }
  if (subcommand === "historico") {
    await handleHistory(interaction);
    return;
  }
  if (subcommand === "reenviar") {
    const workNumber = interaction.options.getInteger("obra", true);
    const work = resolveMonitorWorkNumber(await getActiveNumberedMonitorWorks(), workNumber);
    if (!work) {
      await replyError(interaction, `Não encontrei a obra nº ${workNumber}. Use /monitor listar para conferir a numeração atual.`);
      return;
    }
    const chapterNumber = interaction.options.getString("capitulo", true);
    const progress: string[] = [];
    const updateProgress = async (message: string) => {
      progress.push(safeText(message));
      await interaction.editReply({
        content: [
          "🔁 **Reenvio do capítulo**",
          ...progress.map((step, index) => `${index + 1}. ${step}`),
        ].join("\n"),
      });
    };

    try {
      const result = await runResendNotification(work.id, chapterNumber, updateProgress);
      await interaction.editReply({
        content: [
          "✅ **Capítulo reenviado**",
          `Obra: **${result.title}**`,
          `Capítulo: **${result.chapter}**`,
          `Imagem: **${result.imageMode === "none" ? "indisponível" : result.imageMode}**`,
          `Parser: **${result.parser}**`,
        ].join("\n"),
      });
    } catch (error) {
      await replyError(
        interaction,
        error instanceof Error ? safeText(error.message) : "Não foi possível reenviar o capítulo.",
      );
    }
    return;
  }
  if (subcommand === "reenviar_grupo") {
    const workNumber = interaction.options.getInteger("obra", true);
    const work = resolveMonitorWorkNumber(await getActiveNumberedMonitorWorks(), workNumber);
    if (!work) {
      await replyError(interaction, `Não encontrei a obra nº ${workNumber}. Use /monitor listar para conferir a numeração atual.`);
      return;
    }
    let chapters: string[];
    try {
      chapters = parseResendGroupChapters(interaction.options.getString("capitulos", true));
    } catch (error) {
      await replyError(interaction, error instanceof Error ? safeText(error.message) : "Lista de capítulos inválida.");
      return;
    }
    const messageId = interaction.options.getString("mensagem_id")?.trim() || undefined;
    if (messageId && !/^\d{17,20}$/.test(messageId)) {
      await replyError(interaction, "O ID da mensagem Discord deve ter de 17 a 20 dígitos.");
      return;
    }
    const progress: string[] = [];
    const updateProgress = async (message: string) => {
      progress.push(safeText(message));
      await interaction.editReply({
        content: ["🔁 **Reenvio agrupado**", ...progress.map((step, index) => `${index + 1}. ${step}`)].join("\n"),
      });
    };
    try {
      const result = await runResendGroupNotification(work.id, chapters, updateProgress, messageId);
      await interaction.editReply({
        content: [
          `✅ **${result.edited ? "Mensagem atualizada" : "Aviso agrupado enviado"}**`,
          `Obra: **${result.title}**`,
          `Capítulos: **${result.chapters.join(", ")}**`,
          `Imagem: **${result.imageMode === "none" ? "indisponível" : result.imageMode}**`,
          `Origem: **${result.parser}**`,
        ].join("\n"),
      });
    } catch (error) {
      await replyError(interaction, error instanceof Error ? safeText(error.message) : "Não foi possível reenviar o grupo.");
    }
    return;
  }
  if (subcommand === "canal") {
    await handleSetChannel(interaction);
    return;
  }
  if (subcommand === "verificar") {
    const result = await runMonitor(interaction.client);
    await interaction.editReply({
      content: [
        "✅ Verificação concluída.",
        `Obras verificadas: ${result.worksChecked}`,
        `Pausadas: ${result.paused} · Ocupadas: ${result.busy} · Ignoradas: ${result.ignored} · Falhas: ${result.worksFailed}`,
        `Capítulos novos encontrados: ${result.chaptersFound}`,
        `Publicações enviadas: ${result.postsSent}`,
      ].join("\n"),
    });
    return;
  }
  if (subcommand === "diagnostico") {
    try {
      const number = interaction.options.getInteger("obra") ?? undefined;
      const work = number === undefined ? undefined
        : resolveMonitorWorkNumber(await getActiveNumberedMonitorWorks(), number);
      if (number !== undefined && !work) {
        await replyError(interaction, "Obra não encontrada. Confira a numeração em /monitor listar.");
        return;
      }
      await interaction.editReply({ content: "Medindo consulta e captura, sem enviar notificações nem alterar o agendamento. A verificação normal tem prioridade." });
      const report = await runMonitorDiagnostic(work?.id);
      const content = formatMonitorDiagnostic(report);
      const previewNote = report.previewImage
        ? "\n\nPrévia anexada somente nesta resposta privada; nada foi publicado no canal."
        : "";
      const files = [
        ...(content.length > 1950
          ? [{ attachment: Buffer.from(content), name: "tempos-diagnostico.txt" }]
          : []),
        ...(report.previewImage
          ? [{ attachment: report.previewImage, name: `monitor-preview-obra-${work?.displayNumber ?? number}.png` }]
          : []),
      ];
      await interaction.editReply({
        content: content.length <= 1950
          ? `${content}${previewNote}`
          : `Diagnóstico concluído. ${report.results.length} obras medidas; ${report.worksSkipped} não verificadas. Comparação completa no arquivo.${previewNote}`,
        ...(files.length ? { files } : {}),
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      logger.warn({ errorName: error instanceof Error ? error.name : "Error" }, "Diagnóstico do monitor indisponível");
      await replyError(interaction, error instanceof MonitorUnavailableError
        ? safeText(error.message) : "Não foi possível executar o diagnóstico. Nenhuma notificação foi enviada.");
    }
    return;
  }
  if (subcommand === "teste") {
    if (!interaction.guildId || !interaction.memberPermissions?.has([
      PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ViewChannel,
    ]) || !interaction.appPermissions?.has(PermissionFlagsBits.ViewChannel)) {
      await replyError(interaction, "É preciso gerenciar o servidor e ter acesso ao canal da interação.");
      return;
    }
    if (interaction.options.getString("origem") !== "historico" &&
        !interaction.appPermissions.has(PermissionFlagsBits.AttachFiles)) {
      await replyError(interaction, "O bot precisa de permissão para anexar arquivos neste canal.");
      return;
    }
    const workNumber = interaction.options.getInteger("obra") ?? undefined;
    const works = workNumber === undefined ? undefined : await getActiveNumberedMonitorWorks();
    const work = works && resolveMonitorWorkNumber(works, workNumber!);
    if (workNumber !== undefined && !work) {
      await replyError(interaction, `Não encontrei a obra nº ${workNumber}. Use /monitor listar para conferir a numeração atual.`);
      return;
    }
    const progress: string[] = [];
    const updateProgress = async (message: string) => {
      progress.push(safeText(message));
      await interaction.editReply({
        content: [
          "🧭 **Caminho do teste**",
          ...progress.map((step, index) => `${index + 1}. ${step}`),
        ].join("\n"),
      });
    };

    try {
      if (interaction.options.getString("origem") === "historico") {
        if (!work) throw new Error("Escolha a obra pelo número de /monitor listar.");
        await previewHistory(interaction, work, "consulta salva");
        return;
      }
      if (process.env.TOOMICS_ARTIFACT_MODE === "preview" &&
          interaction.options.getString("origem") === "privado" && work?.platform === "toomics") {
        try {
          const { privateArtifactPreview } = await import("./toomics-worker.mjs");
          const { pool } = await import("@workspace/db");
          const png = await privateArtifactPreview(pool, work, interaction.channelId);
          await interaction.editReply({
            allowedMentions: { parse: [] },
            content: png ? "Prévia privada do monitor externo. Nenhum lançamento enviado."
              : "O arquivo assinado não contém capítulos acima do histórico.",
            files: png ? [{ attachment: png, name: "previa-privada.png" }] : [],
          });
        } catch {
          await interaction.editReply({
            content: "Prévia externa indisponível. Confira o canal, as pausas e a execução aprovada. Nenhum lançamento enviado.",
            allowedMentions: { parse: [] },
          });
        }
        return;
      }
      const pair = interaction.options.getBoolean("duas_imagens") ?? false;
      const result = interaction.options.getString("origem") === "privado"
        ? await runTestNotification(updateProgress, work?.id, pair, true)
        : await runTestNotification(updateProgress, work?.id, pair);
      await interaction.editReply({
        allowedMentions: { parse: [] },
        ...(result.privatePreview && result.previewImage
          ? { files: [{ attachment: result.previewImage, name: "previa-privada.png" }] } : {}),
        content: [
          "✅ **Resultado do teste**",
          ...progress.map((step, index) => `${index + 1}. ${step}`),
          "",
          result.privatePreview ? "Prévia privada. Nenhuma publicação no canal." : "🧪 Notificação de teste enviada no canal do monitor.",
          `Título escolhido: **${result.title}**`,
          `Capítulo/imagem: ${result.chapter}`,
          `Parser usado: ${result.parser}`,
          `Modo da captura: ${result.captureMode}`,
          ...(result.imageSelection ? [`Imagem usada: ${result.imageSelection === "extras" ? "duas extras (2 e 3)" : result.imageSelection === "text" ? "somente texto; nenhuma imagem disponível" : result.captureMode === "primary+banner" ? "principal do mesmo capítulo (reserva)" : "principal"}.`] : []),
        ].join("\n"),
      });
    } catch (error) {
      if (work && (error instanceof ListingHttpError || error instanceof AuthenticationStopped || error instanceof ListingPausedError)) {
        try {
          await previewHistory(interaction, work, error instanceof AuthenticationStopped ? safeText(error.message) : error instanceof ListingPausedError ? safeText(error.message) : `site indisponível (HTTP ${error.status})`);
          return;
        } catch {
          progress.push("O histórico também ficou indisponível.");
        }
      }
      await interaction.editReply({
        content: formatTestFailure(progress, error instanceof Error ? error.message : "Não foi possível enviar a notificação de teste."),
        components: [],
      });
    }
    return;
  }
  if (subcommand === "remover" || subcommand === "renomear") {
    const workNumber = interaction.options.getInteger("id", true);
    const selected = resolveMonitorWorkNumber(await getActiveNumberedMonitorWorks(), workNumber);
    if (!selected) {
      await replyError(interaction, `Não encontrei a obra nº ${workNumber}. Use /monitor listar para conferir a numeração atual.`);
      return;
    }
    const renaming = subcommand === "renomear";
    const title = renaming ? interaction.options.getString("nome", true).trim() : undefined;
    if (renaming && !title) {
      await replyError(interaction, "Informe um nome não vazio para a obra.");
      return;
    }
    // Bind confirmation to an immutable ID, never re-resolve a changing number.
    const confirmId = `monitor-${subcommand}:${interaction.id}:${selected.id}`;
    const cancelId = `monitor-cancel:${interaction.id}`;
    const question = renaming
      ? `Renomear **${selected.title}** (nº ${selected.displayNumber}) para **${title}**?`
      : `Remover **${selected.title}** (nº ${selected.displayNumber}) da monitoração?`;
    const message = await interaction.editReply({
      content: `${question}\n${selected.listingUrl}\nConfira o título: a numeração pode ter mudado desde a última listagem. O histórico será preservado.`,
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(confirmId).setLabel(renaming ? "Confirmar renomeação" : "Confirmar remoção").setStyle(renaming ? ButtonStyle.Primary : ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(cancelId).setLabel("Cancelar").setStyle(ButtonStyle.Secondary),
        ),
      ],
    });
    let button;
    try {
      button = await message.awaitMessageComponent({
        componentType: ComponentType.Button,
        time: 60_000,
        filter: (candidate) =>
          candidate.user.id === interaction.user.id &&
          [confirmId, cancelId].includes(candidate.customId),
      });
    } catch (error) {
      logger.warn({ err: error, workId: selected.id }, "Confirmação de alteração do monitor não concluída");
      await interaction.editReply({
        content: "Confirmação não concluída. Nenhuma obra foi alterada. Use /monitor listar antes de tentar novamente.",
        components: [],
      });
      return;
    }
    await button.deferUpdate();
    if (button.customId === cancelId) {
      await interaction.editReply({ content: "Operação cancelada. Nenhuma obra foi alterada.", components: [] });
      return;
    }
    const [changed] = await db
      .update(monitoredWorksTable)
      .set(renaming ? { title, updatedAt: new Date() } : { active: false, updatedAt: new Date() })
      .where(and(eq(monitoredWorksTable.id, selected.id), eq(monitoredWorksTable.active, true)))
      .returning();

    if (!changed) {
      await interaction.editReply({
        content: "Essa obra já foi removida ou pausada. Nenhuma outra obra foi alterada. Consulte /monitor listar.",
        components: [],
      });
      return;
    }

    await interaction.editReply({
      content: [
        renaming
          ? `✅ Obra nº ${selected.displayNumber} renomeada para **${changed.title}**.`
          : `🗑️ **${changed.title}** foi removido da monitoração.`,
        "A URL, a plataforma e o histórico de capítulos foram preservados.",
        renaming ? "" : "A numeração foi reorganizada. Use /monitor listar antes de selecionar outra obra.",
      ].join("\n"),
      components: [],
    });
    return;
  }
  if (subcommand === "erros") {
    const works = await getActiveNumberedMonitorWorks();
    const failedWorks = works.filter((work) => work.lastStatus?.startsWith("Check failed"));

    if (!failedWorks.length) {
      await interaction.editReply({
        content: "✅ Nenhuma obra está com erro no momento.",
      });
      return;
    }

    const lines = failedWorks.map((work) => [
      `• **${work.title}** · Nº ${work.displayNumber}`,
      `  ${work.lastStatus}`,
      `  Última tentativa: ${work.lastCheckedAt?.toISOString() ?? "desconhecida"}`,
    ].join("\n"));
    await interaction.editReply({
      content: `⚠️ **Erros atuais do monitor (${failedWorks.length})**\n${lines.join("\n")}`.slice(0, 1900),
    });
  }
}
