/** Fallback document basename when no frontmatter title or heading is present. */
export const DEFAULT_EXPORT_BASENAME = 'document'

/** File extension appended to exported standalone HTML documents. */
export const HTML_EXPORT_EXTENSION = '.html'

/** MIME type used when saving exported standalone HTML via Orca's save dialog. */
export const HTML_EXPORT_MIME_TYPE = 'text/html;charset=utf-8'

/** File extension appended to exported PDF documents. */
export const PDF_EXPORT_EXTENSION = '.pdf'

/** MIME type used when saving exported PDF documents via Orca's save dialog. */
export const PDF_EXPORT_MIME_TYPE = 'application/pdf'

/** Maximum character length for the derived filename stem (excluding extension). */
const MAX_FILENAME_BASE_LENGTH = 100

/** Default chunk size in characters for frame-to-worker HTML transfer (under 64 KiB UTF-8 even for CJK). */
export const DEFAULT_TRANSFER_CHUNK_CHARS = 16_000

/** Pattern matching characters forbidden in macOS/Windows/Linux filenames. */
const UNSAFE_FILENAME_CHARS_RE = /[/\\:*?"<>|\u0000-\u001F]+/g

/** Pattern matching Obsidian wikilink wrappers (`[[` and `]]`) in titles. */
const WIKILINK_BRACKETS_RE = /\[\[|\]\]/g

/** Pattern collapsing consecutive whitespace into a single space. */
const MULTI_WHITESPACE_RE = /\s+/g

/** Pattern trimming leading/trailing dots and spaces that may create hidden or invalid filenames. */
const EDGE_DOTS_SPACES_RE = /^[.\s]+|[.\s]+$/g

/**
 * Escapes HTML special characters for safe interpolation inside `<title>` or text nodes.
 *
 * @param {string} value - Raw text value.
 * @returns {string} HTML-escaped text.
 */
export function escapeHtmlText(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Converts an arbitrary document title into a safe cross-platform filename stem.
 *
 * @param {string | null | undefined} rawTitle - Candidate title from frontmatter or heading.
 * @param {string} [fallbackBase] - Fallback basename when the candidate is empty after sanitization.
 * @returns {string} Sanitized filename stem without extension.
 */
export function sanitizeFilenameBase(rawTitle, fallbackBase = DEFAULT_EXPORT_BASENAME) {
  const cleaned = String(rawTitle ?? '')
    .replace(WIKILINK_BRACKETS_RE, '')
    .replace(UNSAFE_FILENAME_CHARS_RE, '_')
    .replace(MULTI_WHITESPACE_RE, ' ')
    .replace(EDGE_DOTS_SPACES_RE, '')
    .slice(0, MAX_FILENAME_BASE_LENGTH)
    .trim()

  return cleaned || fallbackBase
}

/**
 * Resolves the best human-readable title for an exported Markdown document.
 * Prefers the frontmatter `title` property, then the first H1 heading, then fallback.
 *
 * @param {{
 *   frontmatterEntries?: Array<{ key: string, values: string[] }> | null,
 *   headingText?: string | null,
 *   fallbackTitle?: string
 * }} params - Document metadata candidates.
 * @returns {string} Resolved document title.
 */
export function deriveExportTitle({
  frontmatterEntries = null,
  headingText = null,
  fallbackTitle = DEFAULT_EXPORT_BASENAME
} = {}) {
  const fmTitleEntry = Array.isArray(frontmatterEntries)
    ? frontmatterEntries.find((entry) => entry.key.toLowerCase() === 'title' && entry.values?.[0])
    : null

  const candidate = fmTitleEntry?.values?.[0] || headingText || ''
  const normalized = String(candidate).replace(WIKILINK_BRACKETS_RE, '').trim()
  return normalized || fallbackTitle
}

/**
 * Derives a suggested filename with the requested extension from document metadata.
 *
 * @param {{
 *   frontmatterEntries?: Array<{ key: string, values: string[] }> | null,
 *   headingText?: string | null,
 *   fallbackBase?: string,
 *   extension?: string
 * }} params - Document metadata candidates and target file extension.
 * @returns {string} Suggested filename ending in `extension`.
 */
export function deriveExportFilename({
  frontmatterEntries = null,
  headingText = null,
  fallbackBase = DEFAULT_EXPORT_BASENAME,
  extension = HTML_EXPORT_EXTENSION
} = {}) {
  const title = deriveExportTitle({ frontmatterEntries, headingText, fallbackTitle: fallbackBase })
  return `${sanitizeFilenameBase(title, fallbackBase)}${extension}`
}

/**
 * Splits a string into fixed-size character chunks safe for bounded IPC bridge messages.
 *
 * @param {string} text - Input string to split.
 * @param {number} [chunkChars] - Maximum characters per chunk.
 * @returns {string[]} Non-empty ordered string chunks.
 */
export function splitStringChunks(text, chunkChars = DEFAULT_TRANSFER_CHUNK_CHARS) {
  const size = Math.max(1, Math.floor(chunkChars))
  if (!text) {
    return ['']
  }
  const chunks = []
  for (let offset = 0; offset < text.length; offset += size) {
    chunks.push(text.slice(offset, offset + size))
  }
  return chunks
}

/**
 * Decodes a standard base64 string into a raw `Uint8Array` binary buffer.
 *
 * @param {string} base64 - Base64-encoded binary payload.
 * @returns {Uint8Array} Decoded binary bytes.
 */
export function base64ToUint8Array(base64) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/**
 * Wraps rendered Markdown HTML and stylesheet text into a self-contained offline HTML document
 * that preserves Dracula colors, Frontmatter cards, code highlighting, and Mermaid SVGs.
 *
 * @param {{ title: string, bodyHtml: string, cssText: string }} params - Document title, rendered HTML body, and CSS text.
 * @returns {string} Complete standalone HTML5 document string.
 */
export function buildStandaloneHtml({ title, bodyHtml, cssText }) {
  const safeTitle = escapeHtmlText(title || DEFAULT_EXPORT_BASENAME)
  const safeCss = String(cssText ?? '').replaceAll('</style', '<\\/style')

  return [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `    <title>${safeTitle}</title>`,
    '    <style>',
    safeCss,
    '    </style>',
    '  </head>',
    '  <body>',
    '    <main class="markdown-root">',
    bodyHtml,
    '    </main>',
    '  </body>',
    '</html>',
    ''
  ].join('\n')
}
