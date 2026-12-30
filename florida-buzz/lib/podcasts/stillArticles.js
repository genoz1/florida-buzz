'use strict';

/**
 * Article text behind a podcast story, so stills can use its real facts.
 * Nothing here decides which article a story belongs to.
 */

const MAX_ARTICLE_CHARS = 5000;
const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…', eacute: 'é' };

function plainArticleText(html) {
  return String(html || '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, dec, hex, name) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? ' ';
      const code = dec ? Number(dec) : parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/\s+/g, ' ')
    .replace(/\s*\b(?:Join the Buzz|Booking option · Affiliate link|Written by Florida Buzz Staff)\b[\s\S]*$/, '')
    .trim()
    .slice(0, MAX_ARTICLE_CHARS);
}

function articleSlug(source) {
  return String(source?.meta?.slug || /\/article\/([^/?#]+)/.exec(String(source?.url || ''))?.[1] || '').trim();
}

function articleTextOf(source) {
  return plainArticleText(source?.article_text || source?.meta?.article_text || '');
}

/** Add each included article's own text and image. Stories keep working from the summary when they cannot be read. */
async function withArticleText(supabase, sources = []) {
  const wanted = new Set(sources
    .filter((source) => source?.included !== false && ['article', 'guide'].includes(source?.source_kind) && !(articleTextOf(source) && source.image_url))
    .map(articleSlug).filter(Boolean));
  if (!supabase || !wanted.size) return sources;
  try {
    const { data, error } = await supabase.from('articles').select('slug, body_html, image_url').in('slug', [...wanted]);
    if (error) throw new Error(error.message);
    const rows = new Map((data || []).map((row) => [row.slug, row]));
    return sources.map((source) => {
      const row = wanted.has(articleSlug(source)) ? rows.get(articleSlug(source)) : null;
      if (!row) return source;
      return {
        ...source,
        ...(row.body_html && !articleTextOf(source) ? { article_text: plainArticleText(row.body_html) } : {}),
        ...(row.image_url && !source.image_url ? { image_url: row.image_url } : {}),
      };
    });
  } catch (err) {
    console.warn(`[podcasts] Article text unavailable for stills, using summaries: ${err.message}`);
    return sources;
  }
}

module.exports = { articleTextOf, plainArticleText, withArticleText };
