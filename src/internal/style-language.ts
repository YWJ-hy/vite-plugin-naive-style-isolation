export type StyleLanguage = "less" | "scss" | "css";

export interface StyleContext {
  language: StyleLanguage;
  // False for lines outside any <style> block (template/script) and for
  // non-style files, where no CSS hint applies.
  inStyle: boolean;
  // True inside a Vue <style> block; such a block can opt into Less.
  inVueStyleBlock: boolean;
}

interface StyleBlock {
  language: StyleLanguage;
  start: number;
  end: number;
}

export interface TextRange {
  start: number;
  end: number;
}

const STYLE_TAG_PATTERN = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi;
const LANG_ATTRIBUTE_PATTERN = /\blang\s*=\s*["']([^"']+)["']/i;

const normalizeStyleLang = (lang: string | undefined): StyleLanguage => {
  const normalized = lang?.trim().toLowerCase();
  if (normalized === "less") return "less";
  if (normalized === "scss" || normalized === "sass") return "scss";
  return "css";
};

const styleLanguageOfExtension = (file: string): StyleLanguage => {
  const extension = file.split("?")[0].toLowerCase();
  if (/\.less$/.test(extension)) return "less";
  if (/\.(?:scss|sass)$/.test(extension)) return "scss";
  return "css";
};

// A Vue SFC may mix several <style> blocks with different languages, so the
// language of a line depends on the block it belongs to rather than the file.
const findStyleBlocks = (source: string): StyleBlock[] => {
  const blocks: StyleBlock[] = [];
  for (const match of source.matchAll(STYLE_TAG_PATTERN)) {
    const lang = LANG_ATTRIBUTE_PATTERN.exec(match[1])?.[1];
    const contentStart = (match.index ?? 0) + match[0].indexOf(">") + 1;
    blocks.push({
      language: normalizeStyleLang(lang),
      start: contentStart,
      end: contentStart + match[2].length,
    });
  }
  return blocks;
};

export const isVueFile = (file: string) => /\.vue(?:$|\?)/.test(file);

const STYLE_FILE_PATTERN = /\.(?:less|scss|sass|css)$/;

// A violation is reported per line, and a line may open the <style> tag and
// hold a selector at once (`<style lang="less">.n-tabs {}</style>`), so a line
// belongs to a block whenever the two ranges overlap.
const findBlockCovering = (blocks: StyleBlock[], range: TextRange) =>
  blocks.find(block => range.start < block.end && range.end > block.start);

export const resolveStyleContext = (
  file: string,
  source: string,
  range: TextRange,
): StyleContext => {
  const fileName = file.split("?")[0].toLowerCase();
  if (isVueFile(fileName)) {
    const block = findBlockCovering(findStyleBlocks(source), range);
    return {
      language: block?.language ?? "css",
      inStyle: !!block,
      inVueStyleBlock: !!block,
    };
  }
  if (STYLE_FILE_PATTERN.test(fileName)) {
    return { language: styleLanguageOfExtension(fileName), inStyle: true, inVueStyleBlock: false };
  }
  return { language: "css", inStyle: false, inVueStyleBlock: false };
};
