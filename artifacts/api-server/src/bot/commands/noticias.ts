import { logger as protectedLog } from "../../lib/logger";
import {
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ButtonInteraction,
  ComponentType,
  TextChannel,
} from "discord.js";

const ANILIST_API = "https://graphql.anilist.co";

// Sites de notícias/banco de dados de anime
interface NewsSite { name: string; url: string; adultOnly?: boolean; }

const NEWS_SITES: NewsSite[] = [
  { name: "ANN",          url: "https://www.animenewsnetwork.com/search?q=" },
  { name: "MAL",          url: "https://myanimelist.net/search/all?q=" },
  { name: "AniList",      url: "https://anilist.co/search/anime?search=" },
  { name: "AniDB",        url: "https://anidb.net/search/?q=" },
  { name: "LiveChart",    url: "https://www.livechart.me/search?q=" },
  { name: "Anime-Planet", url: "https://www.anime-planet.com/anime/all?name=" },
  { name: "Kitsu",        url: "https://kitsu.app/anime?text=" },
  { name: "Crunchyroll",  url: "https://www.crunchyroll.com/search?q=" },
  // Apenas em modo +18
  { name: "FANZA",        url: "https://www.dmm.co.jp/search/=/searchstr=", adultOnly: true },
];

interface GenreOption {
  label: string;
  value: string;
  emoji: string;
  kind: "genre" | "tag";
}

const GENRES: GenreOption[] = [
  { label: "Ação",          value: "Action",        emoji: "⚔️",  kind: "genre" },
  { label: "Aventura",      value: "Adventure",     emoji: "🗺️",  kind: "genre" },
  { label: "Comédia",       value: "Comedy",        emoji: "😂",  kind: "genre" },
  { label: "Drama",         value: "Drama",         emoji: "😢",  kind: "genre" },
  { label: "Fantasia",      value: "Fantasy",       emoji: "🧙",  kind: "genre" },
  { label: "Horror",        value: "Horror",        emoji: "😱",  kind: "genre" },
  { label: "Mistério",      value: "Mystery",       emoji: "🔍",  kind: "genre" },
  { label: "Psicológico",   value: "Psychological", emoji: "🧠",  kind: "genre" },
  { label: "Romance",       value: "Romance",       emoji: "💕",  kind: "genre" },
  { label: "Sci-Fi",        value: "Sci-Fi",        emoji: "🚀",  kind: "genre" },
  { label: "Slice of Life", value: "Slice of Life", emoji: "☕",  kind: "genre" },
  { label: "Esportes",      value: "Sports",        emoji: "⚽",  kind: "genre" },
  { label: "Sobrenatural",  value: "Supernatural",  emoji: "👻",  kind: "genre" },
  { label: "Mecha",         value: "Mecha",         emoji: "🤖",  kind: "genre" },
  { label: "Ecchi",         value: "Ecchi",         emoji: "💋",  kind: "genre" },
  // Tags
  { label: "Super Poder",   value: "Super Power",   emoji: "🦸",  kind: "tag"   },
  { label: "Reencarnação",  value: "Reincarnation", emoji: "⏰",  kind: "tag"   },
  { label: "Escola",        value: "School",        emoji: "🏫",  kind: "tag"   },
  { label: "Survival",      value: "Survival",      emoji: "🗡️",  kind: "tag"   },
  { label: "Harém",         value: "Male Harem",    emoji: "💌",  kind: "tag"   },
];

const ID_ADULT     = "nt_adult18";
const ID_CLEAR     = "nt_clear";
const ID_SEARCH    = "nt_search";
const ID_RELEASING = "nt_status_releasing";
const ID_ANNOUNCED = "nt_status_announced";

// Query unificada — genres, tags e status são opcionais (null = sem filtro)
const UPCOMING_QUERY = `
query Upcoming(
  $genres: [String]
  $tags: [String]
  $status: [MediaStatus]
  $page: Int
  $isAdult: Boolean
) {
  Page(page: $page, perPage: 8) {
    media(
      type: ANIME
      genre_in: $genres
      tag_in: $tags
      status_in: $status
      sort: POPULARITY_DESC
      isAdult: $isAdult
    ) {
      id
      title { romaji english }
      episodes
      season
      seasonYear
      startDate { year month day }
      nextAiringEpisode { airingAt episode }
      genres
      averageScore
      siteUrl
      externalLinks { url site type }
    }
  }
}
`;

interface ExternalLink { url: string; site: string; type: string; }
interface AiringEp { airingAt: number; episode: number; }

interface AnimeMedia {
  id: number;
  title: { romaji: string; english: string | null };
  episodes: number | null;
  season: string | null;
  seasonYear: number | null;
  startDate: { year: number | null; month: number | null; day: number | null };
  nextAiringEpisode: AiringEp | null;
  genres: string[];
  averageScore: number | null;
  siteUrl: string;
  externalLinks: ExternalLink[] | null;
}

type StatusFilter = "all" | "releasing" | "announced";

function statusValues(filter: StatusFilter): string[] {
  if (filter === "releasing") return ["RELEASING"];
  if (filter === "announced") return ["NOT_YET_RELEASED"];
  return ["RELEASING", "NOT_YET_RELEASED"];
}

function statusLabel(filter: StatusFilter): string {
  if (filter === "releasing") return "Lançando";
  if (filter === "announced") return "Anunciados / Em breve";
  return "Lançando / Em breve";
}

function seasonLabel(season: string | null, year: number | null): string {
  const map: Record<string, string> = {
    WINTER: "Inverno", SPRING: "Primavera", SUMMER: "Verão", FALL: "Outono",
  };
  if (!season) return year ? String(year) : "";
  return `${map[season] ?? season} ${year ?? ""}`.trim();
}

function formatDate(airingAt: number | null, startDate: AnimeMedia["startDate"]): string {
  if (airingAt) {
    const d = new Date(airingAt * 1000);
    return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });
  }
  if (startDate?.year) {
    if (startDate.day && startDate.month)
      return `${String(startDate.day).padStart(2, "0")}/${String(startDate.month).padStart(2, "0")}/${startDate.year}`;
    if (startDate.month)
      return `${String(startDate.month).padStart(2, "0")}/${startDate.year}`;
    return String(startDate.year);
  }
  return "Em breve";
}

function getStreamingLinks(links: ExternalLink[] | null | undefined): string {
  const sites = (links ?? [])
    .filter(
      (l) =>
        l.type === "STREAMING" ||
        ["Crunchyroll", "Funimation", "Netflix", "Disney Plus", "Amazon Prime Video", "HIDIVE"].includes(l.site)
    )
    .slice(0, 3);
  return sites.map((l) => `[${l.site}](${l.url})`).join(" • ");
}

function buildNewsLinks(title: string, isAdult: boolean): string {
  const q = encodeURIComponent(title);
  return NEWS_SITES
    .filter((s) => !s.adultOnly || isAdult)
    .map((s) => `[${s.name}](${s.url}${q})`)
    .join(" • ");
}

async function fetchAnime(
  selected: Set<string>,
  isAdult: boolean,
  page: number,
  statusFilter: StatusFilter,
): Promise<AnimeMedia[]> {
  const genreValues = [...selected].filter(
    (v) => GENRES.find((g) => g.value === v)?.kind === "genre"
  );
  const tagValues = [...selected].filter(
    (v) => GENRES.find((g) => g.value === v)?.kind === "tag"
  );

  const variables: Record<string, unknown> = {
    page,
    status: statusValues(statusFilter),
  };

  // isAdult:false → somente conteúdo não-adulto
  // isAdult:true  → somente conteúdo adulto (requer token com "Show Adult Content" ativo)
  variables["isAdult"] = isAdult;

  if (genreValues.length > 0) variables["genres"] = genreValues;
  if (tagValues.length > 0) variables["tags"] = tagValues;

  const body = { query: UPCOMING_QUERY, variables };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (process.env.ANILIST_TOKEN) {
    headers["Authorization"] = `Bearer ${process.env.ANILIST_TOKEN}`;
  }

  const res = await fetch(ANILIST_API, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    protectedLog.error({ status: res.status }, "[noticias] AniList HTTP");
    throw new Error(`AniList HTTP ${res.status}`);
  }

  const json = (await res.json()) as {
    data?: { Page?: { media?: AnimeMedia[] } };
    errors?: { message: string; status?: number }[];
  };

  if (json.errors?.length) {
    const err = json.errors[0];
    protectedLog.error({ status: err.status }, "[noticias] AniList GraphQL error");
    throw new Error(err.message);
  }

  return json.data?.Page?.media ?? [];
}

function buildEmbed(media: AnimeMedia[], selected: Set<string>, isAdult: boolean, page: number, statusFilter: StatusFilter): EmbedBuilder {
  const genreLabels =
    [...selected]
      .map((v) => {
        const g = GENRES.find((x) => x.value === v);
        return g ? `${g.emoji} ${g.label}` : v;
      })
      .join(", ") || "Todos os gêneros";

  const lines = media.map((m, i) => {
    const title = m.title.english ?? m.title.romaji ?? "Sem título";
    const date = formatDate(m.nextAiringEpisode?.airingAt ?? null, m.startDate);
    const eps = m.episodes ? `${m.episodes} eps` : "? eps";
    const score = m.averageScore ? `⭐ ${(m.averageScore / 10).toFixed(1)}` : "";
    const season = seasonLabel(m.season, m.seasonYear);
    const genres = m.genres.slice(0, 3).join(", ") || "—";
    const streaming = getStreamingLinks(m.externalLinks);
    const newsLinks = buildNewsLinks(title, isAdult);

    let line = `**${i + 1}.** [${title}](${m.siteUrl}) — 📅 ${date} | ${eps}`;
    if (score) line += ` | ${score}`;
    if (season) line += `\n> 🎬 ${season}`;
    line += ` • 🏷️ ${genres}`;
    if (streaming) line += `\n> 📺 ${streaming}`;
    line += `\n> 📰 ${newsLinks}`;
    return line;
  });

  const embedTitle = isAdult ? "🔞 Notícias de Animes +18" : "📡 Notícias de Animes";
  const header = `**Gêneros:** ${genreLabels}\n\n`;
  const maxBody = 4000 - header.length;

  // Junta linhas completas sem cortar no meio de um link
  let body = "";
  for (const line of lines) {
    const chunk = (body ? "\n\n" : "") + line;
    if (body.length + chunk.length > maxBody) break;
    body += chunk;
  }

  return new EmbedBuilder()
    .setTitle(embedTitle)
    .setDescription(header + (body || "Nenhum resultado."))

    .setColor(isAdult ? 0xff4444 : 0x3498db)
    .setFooter({ text: `Fonte: AniList • Página ${page} • Status: ${statusLabel(statusFilter)}` });
}

function buildGenreRows(selected: Set<string>, isAdult: boolean, statusFilter: StatusFilter): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];

  // Linhas de gêneros (5 por linha)
  for (let i = 0; i < GENRES.length; i += 5) {
    const slice = GENRES.slice(i, i + 5);
    if (!slice.length) break;
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        slice.map((g) =>
          new ButtonBuilder()
            .setCustomId(`nt_genre_${g.value}`)
            .setLabel(g.label)
            .setEmoji(g.emoji)
            .setStyle(selected.has(g.value) ? ButtonStyle.Primary : ButtonStyle.Secondary)
        )
      )
    );
  }

  // Última linha: status + controles (5 botões = limite máximo por linha)
  rows.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(ID_RELEASING)
        .setLabel("Lançando")
        .setEmoji("📺")
        .setStyle(statusFilter === "releasing" ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(ID_ANNOUNCED)
        .setLabel("Anúncios")
        .setEmoji("📢")
        .setStyle(statusFilter === "announced" ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(ID_ADULT)
        .setLabel("+18")
        .setEmoji("🔞")
        .setStyle(isAdult ? ButtonStyle.Danger : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(ID_CLEAR)
        .setLabel("Limpar")
        .setEmoji("🧹")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(ID_SEARCH)
        .setLabel("Buscar")
        .setEmoji("🔍")
        .setStyle(ButtonStyle.Success)
    )
  );

  return rows;
}

function buildNavRow(page: number): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("nt_prev")
      .setLabel("◀ Anterior")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 1),
    new ButtonBuilder()
      .setCustomId("nt_next")
      .setLabel("Próxima ▶")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("nt_back")
      .setLabel("🔄 Mudar Gêneros")
      .setStyle(ButtonStyle.Primary)
  );
}

function isNsfwChannel(btn: ButtonInteraction): boolean {
  const ch = btn.channel;
  return !!(ch && "nsfw" in ch && (ch as TextChannel).nsfw);
}

export const data = new SlashCommandBuilder()
  .setName("noticias")
  .setDescription("Notícias de animes que vão lançar — filtre por gênero e veja links de streaming e notícias");

export async function execute(interaction: ChatInputCommandInteraction) {
  const selected = new Set<string>();
  let isAdult = false;
  let page = 1;
  let phase: "picking" | "results" = "picking";
  let statusFilter: StatusFilter = "all";

  // Fase 1: seleção de gêneros
  await interaction.reply({
    content: "📡 **Notícias de Animes**\nSelecione os gêneros e o tipo de filtro (opcional) e clique em **Buscar**:",
    components: buildGenreRows(selected, isAdult, statusFilter),
  });

  if (!interaction.channel) {
    await interaction.editReply({ content: "❌ Não foi possível iniciar o coletor de botões neste canal.", components: [] });
    return;
  }

  const collector = interaction.channel.createMessageComponentCollector({
    componentType: ComponentType.Button,
    filter: (i) =>
      (i.customId.startsWith("nt_genre_") ||
        [ID_ADULT, ID_CLEAR, ID_SEARCH, ID_RELEASING, ID_ANNOUNCED,
          "nt_prev", "nt_next", "nt_back"].includes(i.customId)) &&
      i.user.id === interaction.user.id,
    time: 180_000,
  });

  // Retorna true se o erro for "Unknown interaction" (10062) — interação expirou
  function isUnknownInteraction(err: unknown): boolean {
    return (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code: unknown }).code === 10062
    );
  }

  collector.on("collect", async (btn: ButtonInteraction) => {
    try {

    // ── Lançando ──────────────────────────────────────────────────────────────
    if (btn.customId === ID_RELEASING) {
      // Calcula novo valor ANTES, aplica ao estado SÓ se Discord aceitar
      const next: StatusFilter = statusFilter === "releasing" ? "all" : "releasing";
      await btn.update({ components: buildGenreRows(selected, isAdult, next) });
      statusFilter = next;
      return;
    }

    // ── Anúncios ──────────────────────────────────────────────────────────────
    if (btn.customId === ID_ANNOUNCED) {
      const next: StatusFilter = statusFilter === "announced" ? "all" : "announced";
      await btn.update({ components: buildGenreRows(selected, isAdult, next) });
      statusFilter = next;
      return;
    }

    // ── +18 ──────────────────────────────────────────────────────────────────
    if (btn.customId === ID_ADULT) {
      if (!isNsfwChannel(btn)) {
        await btn.reply({
          content: "🔞 O filtro **+18** só pode ser ativado em canais marcados como **NSFW**.",
          ephemeral: true,
        });
        return;
      }
      const next = !isAdult;
      await btn.update({ components: buildGenreRows(selected, next, statusFilter) });
      isAdult = next;
      return;
    }

    // ── Limpar ────────────────────────────────────────────────────────────────
    if (btn.customId === ID_CLEAR) {
      // Constrói o estado novo sem tocar no estado atual ainda
      const clearedSelected = new Set<string>();
      await btn.update({
        content: "📡 **Notícias de Animes**\nSelecione os gêneros e o tipo de filtro (opcional) e clique em **Buscar**:",
        embeds: [],
        components: buildGenreRows(clearedSelected, false, "all"),
      });
      // Discord confirmou — aplica estado
      selected.clear();
      isAdult = false;
      statusFilter = "all";
      phase = "picking";
      return;
    }

    // ── Buscar ────────────────────────────────────────────────────────────────
    if (btn.customId === ID_SEARCH) {
      // deferUpdate deve ser a PRIMEIRA chamada ao Discord para garantir
      // que estamos dentro dos 3s. Se falhar (10062), descarta silenciosamente.
      try {
        await btn.deferUpdate();
      } catch (err) {
        if (isUnknownInteraction(err)) {
          console.warn("[noticias] Buscar: interação expirou antes do deferUpdate (10062)");
          return;
        }
        throw err;
      }

      await interaction.editReply({ content: "⏳ Buscando notícias...", components: [] });

      try {
        const media = await fetchAnime(selected, isAdult, 1, statusFilter);

        if (!media.length) {
          await interaction.editReply({
            content: "❌ Nenhum anime encontrado para esses filtros. Tente outros!\n\n📡 **Notícias de Animes**\nSelecione os gêneros e o tipo de filtro (opcional) e clique em **Buscar**:",
            embeds: [],
            components: buildGenreRows(selected, isAdult, statusFilter),
          });
          return;
        }

        // Aplica estado SÓ após resposta bem-sucedida
        page = 1;
        phase = "results";
        await interaction.editReply({
          content: "",
          embeds: [buildEmbed(media, selected, isAdult, page, statusFilter)],
          components: [buildNavRow(page)],
        });
      } catch (err) {
        protectedLog.error({ err }, "[noticias] Erro ao buscar:");
        await interaction.editReply({
          content: "❌ Erro ao buscar. Tente novamente!\n\n📡 **Notícias de Animes**\nSelecione os gêneros e o tipo de filtro (opcional) e clique em **Buscar**:",
          embeds: [],
          components: buildGenreRows(selected, isAdult, statusFilter),
        });
      }
      return;
    }

    // ── Voltar para seleção de gêneros ────────────────────────────────────────
    if (btn.customId === "nt_back") {
      await btn.update({
        content: "📡 **Notícias de Animes**\nSelecione os gêneros e o tipo de filtro (opcional) e clique em **Buscar**:",
        embeds: [],
        components: buildGenreRows(selected, isAdult, statusFilter),
      });
      // Aplica estado SÓ após Discord confirmar
      phase = "picking";
      page = 1;
      return;
    }

    // ── Paginação ─────────────────────────────────────────────────────────────
    if (phase === "results" && (btn.customId === "nt_prev" || btn.customId === "nt_next")) {
      const prevPage = page;
      const nextPage = btn.customId === "nt_prev" ? Math.max(1, page - 1) : page + 1;

      try {
        await btn.deferUpdate();
      } catch (err) {
        if (isUnknownInteraction(err)) {
          console.warn("[noticias] Paginação: interação expirou (10062)");
          return;
        }
        throw err;
      }

      try {
        const media = await fetchAnime(selected, isAdult, nextPage, statusFilter);
        if (!media.length) {
          await btn.followUp({ content: "❌ Sem mais resultados nessa página.", ephemeral: true });
          return;
        }
        page = nextPage;
        await interaction.editReply({
          embeds: [buildEmbed(media, selected, isAdult, page, statusFilter)],
          components: [buildNavRow(page)],
        });
      } catch {
        page = prevPage;
        await btn.followUp({ content: "❌ Erro ao paginar. Tente novamente.", ephemeral: true }).catch(() => null);
      }
      return;
    }

    // ── Toggle de gênero ──────────────────────────────────────────────────────
    if (phase === "picking" && btn.customId.startsWith("nt_genre_")) {
      const genreValue = btn.customId.replace("nt_genre_", "");

      if (selected.has(genreValue)) {
        // Remove: clona o Set sem o valor, envia, depois aplica
        const next = new Set(selected);
        next.delete(genreValue);
        await btn.update({ components: buildGenreRows(next, isAdult, statusFilter) });
        selected.delete(genreValue);
      } else {
        if (selected.size >= 5) {
          await btn.reply({
            content: "⚠️ Você pode selecionar no máximo **5 gêneros** por vez.",
            ephemeral: true,
          });
          return;
        }
        // Adiciona: clona o Set com o valor, envia, depois aplica
        const next = new Set(selected);
        next.add(genreValue);
        await btn.update({ components: buildGenreRows(next, isAdult, statusFilter) });
        selected.add(genreValue);
      }
      return;
    }

    // Interação desconhecida ou fase errada — acusa ao Discord mas não trava
    if (!btn.replied && !btn.deferred) {
      await btn.deferUpdate().catch(() => null);
    }

    } catch (err) {
      if (isUnknownInteraction(err)) {
        console.warn("[noticias] Interação expirou (10062) — ignorado");
        return;
      }
      protectedLog.error({ err }, "[noticias] Erro inesperado no handler:");
      try {
        if (!btn.replied && !btn.deferred) {
          await btn.reply({ content: "❌ Ocorreu um erro inesperado. Tente novamente.", ephemeral: true });
        }
      } catch {
        // Silencia erro de resposta duplicada
      }
    }
  });

  collector.on("end", async (_col, reason) => {
    if (reason === "time") {
      await interaction.editReply({ components: [] }).catch(() => null);
    }
  });
}
