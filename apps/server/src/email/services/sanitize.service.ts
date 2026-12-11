const blockedTags = /<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base|svg|math|noscript|template)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const blockedSelfClosing = /<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base|svg|math)[^>]*\/?\s*>/gi;
const eventHandlers = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const dangerousProto = /\b(href|src|action|formaction|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript|data:text\/html)[^"]*"|'\s*(?:javascript|vbscript|data:text\/html)[^']*'|[^\s>]*javascript:[^\s>]*)/gi;
const srcdocAttr = /\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

/** Named entities seen in mail. Any other named entity is dropped, so text never keeps a literal "&zwnj;". */
const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  zwnj: '', zwj: '', shy: '', lrm: '', rlm: '', ensp: ' ', emsp: ' ', thinsp: ' ', hairsp: ' ', numsp: ' ',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›',
  ndash: '–', mdash: '—', minus: '−', hellip: '…', middot: '·', bull: '•', prime: '′', dagger: '†',
  copy: '©', reg: '®', trade: '™', deg: '°', sect: '§', para: '¶', times: '×', divide: '÷', plusmn: '±',
  frac12: '½', frac14: '¼', frac34: '¾', percnt: '%', num: '#', dollar: '$', euro: '€', pound: '£', yen: '¥', cent: '¢',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓', check: '✓', star: '☆', colon: ':', comma: ',', period: '.', excl: '!',
};

/** One pass, so "&amp;lt;" stays "&lt;". */
export function decodeHtmlEntities(input: string): string {
  if (!input) return '';
  return input.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/gi, (match, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[name] ?? NAMED_ENTITIES[name.toLowerCase()] ?? '';
  });
}

export function sanitizeEmailHtml(html: string): string {
  if (!html) return '';
  let clean = html
    .replace(blockedTags, '')
    .replace(blockedSelfClosing, '')
    .replace(eventHandlers, '')
    .replace(dangerousProto, ' $1="#blocked"')
    .replace(srcdocAttr, '');

  clean = clean.replace(/<a\b([^>]*)>/gi, (_match, attrs: string) => {
    const safeAttrs = attrs
      .replace(/\s+target\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s+rel\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    return `<a${safeAttrs} target="_blank" rel="noopener noreferrer nofollow">`;
  });

  return clean.trim();
}

export function buildSafeEmailDocument(sanitizedHtml: string): string {
  const bodyMatch = sanitizedHtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const inner = (bodyMatch ? bodyMatch[1] : sanitizedHtml)
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, '')
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, '');

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #1f2328;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 14px;
    line-height: 1.55;
    overflow-wrap: anywhere;
  }
  body { padding: 16px; }
  img { max-width: 100%; height: auto; }
  table { max-width: 100%; border-collapse: collapse; }
  a { color: #0969da; }
  pre { white-space: pre-wrap; word-break: break-word; }
  blockquote {
    margin: 8px 0;
    padding-left: 12px;
    border-left: 3px solid #d0d7de;
    color: #57606a;
  }
</style>
</head>
<body>${inner}</body>
</html>`;
}

/** Elements a mail client never shows (preview text padding, tracking blocks). Same-tag close, so nesting only leaves some hidden text. */
const hiddenElement = /<(div|span|p|td|table|tr|a|font|center)\b[^>]*?\sstyle\s*=\s*(?:"[^"]*?(?:display\s*:\s*none|visibility\s*:\s*hidden)[^"]*"|'[^']*?(?:display\s*:\s*none|visibility\s*:\s*hidden)[^']*')[^>]*>[\s\S]*?<\/\1\s*>/gi;
/** Zero-width and invisible characters used to pad preview text. */
const invisible = /[​-‍⁠﻿­͏؜᠎]/g;
const spaces = /[ \t\f\v   -   　]+/g;

/** Text cleanup shared by plain-text and HTML bodies: no invisible padding, one space between words, no blank runs. */
export function cleanText(text: string): string {
  if (!text) return '';
  return decodeHtmlEntities(text.replace(/\r\n?/g, '\n'))
    .replace(invisible, '')
    .replace(spaces, ' ')
    .split('\n').map(line => line.trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function htmlToPlainText(html: string): string {
  if (!html) return '';
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[\s\S]*?<\/head\s*>/gi, ' ')
    .replace(blockedTags, ' ')
    .replace(hiddenElement, ' ')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|tr|table|h[1-6]|blockquote|section|article|header|footer|center|dd|dt)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return cleanText(stripped);
}

/** "Open this email in a browser" placeholders that some senders put in the plain-text part. */
const PLAIN_STUB = /view (?:this|the|it)?\s*(?:e-?mail|message|mail|newsletter)?\s*(?:in|on) (?:a |your )?(?:web )?browser|(?:e-?mail|mail) (?:client|program) (?:does not|doesn'?t|cannot|can'?t) (?:support|display)|html (?:version|e-?mail)|enable html|can'?t see (?:this|the) (?:e-?mail|message)|having trouble (?:viewing|reading)/i;

/**
 * The body text to keep and give the AI: the plain-text part, unless it is missing, a placeholder, or under half
 * of what the HTML part says — then the HTML part's text.
 */
export function bodyText(plain: string, html: string | null | undefined): string {
  const text = cleanText(plain);
  const fromHtml = html ? htmlToPlainText(html) : '';
  if (!fromHtml) return text;
  if (!text || text.length * 2 < fromHtml.length || (text.length < 600 && PLAIN_STUB.test(text))) return fromHtml;
  return text;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
