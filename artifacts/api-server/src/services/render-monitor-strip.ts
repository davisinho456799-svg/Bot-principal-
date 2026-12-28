import type sharpModule from "sharp";
import type { ParsedChapter } from "./parsers/parser-types";
import { buildSubtitleFallbackRow, buildSubtitleRowsLayout } from "./chapter-subtitle-render";
import { RELEASE_BANNER_HEIGHT, buildReleaseBannerMarkup } from "./release-banner";

export async function renderMonitorStrip(
  sharp: typeof sharpModule,
  title: string,
  images: { chapter: ParsedChapter; data: Buffer | null }[],
  includeBanner = true,
): Promise<Buffer> {
  const chapters = images.map(image => image.chapter);
  const rowHeight = 140;
  const width = 920;
  const headerHeight = includeBanner ? RELEASE_BANNER_HEIGHT : 0;
  const layout = buildSubtitleRowsLayout(chapters, headerHeight, rowHeight, {
    rowGap: 8,
    bottomPadding: 0,
  });
  const height = layout.height;
  const imageRows = images.map(({ chapter, data }, index) => {
    const y = layout.rows[index].y;
    return buildSubtitleFallbackRow(chapter, y, layout.rows[index].height, Boolean(data));
  }).join("");
  const chapterNumbers = chapters.map(chapter => chapter.number);
  const baseSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#202122"/>${includeBanner ? buildReleaseBannerMarkup(title, chapterNumbers, "dark", width) : ""}${imageRows}</svg>`;
  let output = await sharp(Buffer.from(baseSvg)).png().toBuffer();
  const composites = await Promise.all(images.map(async ({ data, chapter }, index) => {
    if (!data) return null;
    const thumbnail = await sharp(data)
      .resize(240, 140, {
        fit: "contain",
        background: { r: 32, g: 33, b: 34, alpha: 1 },
      })
      .png()
      .toBuffer();
    return {
      input: thumbnail,
      left: 0,
      top: layout.rows[index].y,
    };
  }));
  const validComposites = composites.filter(
    (item): item is NonNullable<typeof item> => item !== null,
  );
  if (validComposites.length) {
    output = await sharp(output)
      .composite(validComposites)
      .png()
      .toBuffer();
  }
  return output;
}
