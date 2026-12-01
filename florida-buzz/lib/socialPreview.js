'use strict';

// The article must answer the reader's question; its social preview invites the visit.
const SOCIAL_PREVIEW_POLICY = "SOCIAL PREVIEW RULES (social fields only; never shorten the website article):\nWrite a useful preview, not a miniature article. Name the actual place and topic and explain\nwhy the reader might care. Use 1-2 short sentences, about 25-45 words, with at most one\nsupporting fact. Leave the detailed answer, exact comparison, complete list, steps, exceptions,\nor review reasoning for the linked page. Identify what that page helps the reader decide.\nThe preview's promise must be answered in the finished article; never promise missing details.\nDo not paste the dek or summarize every takeaway. Do not enumerate all tips or give a full\nchecklist, price table, schedule, or how-to in the caption, Pin description, or image headline.\nKeep social/Pin titles specific and descriptive, without packing the whole answer into them.\nAvoid vague 'something changed', 'you won't believe', manufactured secrets, fear, or urgency.\nDo not hide the subject, an essential safety warning, cancellation, or urgent deadline merely\nto force a click. A brief factual update may state the core fact and invite readers to its\nsupported context. Make the click worthwhile through real additional information.\nNo invented stakes, unsupported superlatives, engagement bait, or fake firsthand experience.\nThe publishing code adds the article link; do not invent URLs. Follow platform field limits.";

/** Bound reused legacy captions, while preserving links, hashtags and AI disclosures. */
function compactSocialPreview(value, { maxWords = 45, maxSentences = 2 } = {}) {
  if (typeof value !== 'string' || !value.trim()) return value;
  // Never truncate a legacy warning whose essential action may appear later.
  if (/\b(evacuat\w*|recall(?:ed)?|safety warning|hurricane warning|life-threatening|do not enter|avoid the area|urgent deadline)\b/i.test(value)) return value;
  const footer = [];
  const bodyLines = [];
  let sawList = false;
  for (const raw of value.split(/\n+/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/AI-generated illustrative footage/i.test(line) || /^#/.test(line)) {
      footer.push(line); continue;
    }
    const links = line.match(/https?:\/\/[^\s]+/g) || [];
    if (links.length) {
      // Link-only CTA lines are a footer, not editorial body text.
      if (/^(?:full (?:story|guide|tip|review)|click here|read (?:more|the full)|https?:)/i.test(line)) {
        footer.push(line); continue;
      }
      footer.push(...links);
    }
    const clean = line.replace(/https?:\/\/[^\s]+/g, '').trim();
    if (/^(?:full (?:story|guide|tip|review)|click here(?: for the full (?:story|tip|guide))?|read more)\s*[:↓→]?$/i.test(clean)) {
      footer.push(clean); continue;
    }
    if (/^(?:[-*•]|\d+[.)])\s+/.test(clean)) {
      if (sawList) continue;
      sawList = true;
      // Keep the introduction; a whole list belongs on the website.
      if (bodyLines.length) continue;
      bodyLines.push(clean.replace(/^(?:[-*•]|\d+[.)])\s+/, ''));
      continue;
    }
    if (!sawList) bodyLines.push(clean);
  }
  const body = bodyLines.join(' ').replace(/\s+/g, ' ').trim();
  const sentences = [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(body)]
    .map(row => row.segment.trim()).filter(Boolean).slice(0, maxSentences);
  let preview = sentences.join(' ');
  const words = preview.split(/\s+/).filter(Boolean);
  if (words.length > maxWords) preview = words.slice(0, maxWords).join(' ').replace(/[,;:]$/, '') + '…';
  return [preview, ...new Set(footer)].filter(Boolean).join('\n\n');
}

module.exports = { SOCIAL_PREVIEW_POLICY, compactSocialPreview };
