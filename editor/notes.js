/** Maximum excerpt lines included per note before collapsing middle lines (matches Orca). */
const MAX_EXCERPT_LINES = 8

/** Maximum preview snippet length shown on a note card in the Notes Rail. */
const MAX_PREVIEW_SNIPPET_CHARS = 72

/** Prefix used for plugin storage keys holding per-document draft notes. */
export const NOTES_STORAGE_KEY_PREFIX = 'md-notes:v1:'

/** Default document label when neither custom path nor title/H1 is available. */
const DEFAULT_DOCUMENT_LABEL = 'Untitled.md'

/**
 * Computes a deterministic short hash string (FNV-1a 32-bit hex) for keying per-document notes.
 *
 * @param {string} input - Normalized seed text (e.g. document title or opening lines).
 * @returns {string} 8-character lowercase hex hash.
 */
export function hashStringHex(input) {
  let hash = 0x811c9dc5
  const text = String(input ?? '')
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Derives a stable storage key for a Markdown document based on its title or opening content
 * so edits to later paragraphs keep existing draft notes attached to the same document.
 *
 * @param {{ title?: string | null, markdownText?: string }} params - Document title and raw text.
 * @returns {string} Storage key prefixed with `NOTES_STORAGE_KEY_PREFIX`.
 */
export function computeDocumentStorageKey({ title = null, markdownText = '' } = {}) {
  const cleanTitle = String(title ?? '').trim()
  if (cleanTitle && cleanTitle !== 'document') {
    return `${NOTES_STORAGE_KEY_PREFIX}title:${hashStringHex(cleanTitle)}`
  }
  const firstLines = String(markdownText ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join('\n')
  return `${NOTES_STORAGE_KEY_PREFIX}head:${hashStringHex(firstLines || 'empty')}`
}

/**
 * Strips common inline Markdown punctuation to improve fuzzy line matching between
 * rendered preview text and raw Markdown source lines.
 *
 * @param {string} text - Raw or rendered text fragment.
 * @returns {string} Normalized text with collapsed whitespace and stripped emphasis markers.
 */
function normalizeForLineMatch(text) {
  return String(text ?? '')
    .replace(/[*_`~#>\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * Locates the 1-based Markdown source line range (`startLine`..`endLine`) corresponding to
 * a selected text or block excerpt.
 *
 * @param {string} markdownText - Full raw Markdown document text.
 * @param {string} quoteText - Selected text or rendered block text from the preview.
 * @returns {{ startLine: number | null, endLine: number | null }} Matched 1-based line bounds, or nulls if unmatched.
 */
export function locateQuoteLineRange(markdownText, quoteText) {
  const source = String(markdownText ?? '')
  const needle = String(quoteText ?? '').trim()
  if (!source || !needle) {
    return { startLine: null, endLine: null }
  }

  // 1. Exact substring match first (handles code blocks & plain prose accurately).
  const directIdx = source.indexOf(needle)
  if (directIdx !== -1) {
    const startLine = source.slice(0, directIdx).split(/\r?\n/).length
    const spanLines = needle.split(/\r?\n/).length
    return { startLine, endLine: startLine + spanLines - 1 }
  }

  // 2. Line-by-line normalized match (handles bold/code/link formatting in raw Markdown).
  const sourceLines = source.split(/\r?\n/)
  const needleLines = needle
    .split(/\r?\n/)
    .map((line) => normalizeForLineMatch(line))
    .filter(Boolean)

  if (needleLines.length === 0) {
    return { startLine: null, endLine: null }
  }

  const firstProbe = needleLines[0].slice(0, 48)
  const lastProbe = needleLines[needleLines.length - 1].slice(0, 48)

  for (let i = 0; i < sourceLines.length; i++) {
    const normalizedLine = normalizeForLineMatch(sourceLines[i])
    if (!normalizedLine) continue
    if (normalizedLine.includes(firstProbe) || (firstProbe.length >= 12 && firstProbe.includes(normalizedLine))) {
      const startLine = i + 1
      let endLine = startLine
      if (needleLines.length > 1) {
        const searchLimit = Math.min(sourceLines.length, i + needleLines.length + 6)
        for (let j = i + 1; j < searchLimit; j++) {
          const candidate = normalizeForLineMatch(sourceLines[j])
          if (candidate && candidate.includes(lastProbe)) {
            endLine = j + 1
            break
          }
        }
      }
      return { startLine, endLine }
    }
  }

  return { startLine: null, endLine: null }
}

/**
 * Formats a line range badge string (`L12` or `L12-L15`).
 *
 * @param {number | null | undefined} startLine - 1-based start line.
 * @param {number | null | undefined} endLine - 1-based end line.
 * @returns {string} Compact line range label, or empty string when unknown.
 */
export function formatLineRangeLabel(startLine, endLine) {
  if (!Number.isInteger(startLine) || startLine <= 0) {
    return ''
  }
  if (Number.isInteger(endLine) && endLine > startLine) {
    return `L${startLine}-L${endLine}`
  }
  return `L${startLine}`
}

/**
 * Truncates long excerpt text into a concise single-line preview for note cards.
 *
 * @param {string} excerpt - Raw excerpt text.
 * @returns {string} Single-line preview snippet.
 */
export function formatExcerptPreview(excerpt) {
  const compact = String(excerpt ?? '').replace(/\s+/g, ' ').trim()
  if (compact.length <= MAX_PREVIEW_SNIPPET_CHARS) {
    return compact
  }
  return `${compact.slice(0, MAX_PREVIEW_SNIPPET_CHARS - 3).trimEnd()}...`
}

/**
 * Formats an excerpt into quoted Markdown lines, collapsing the middle when exceeding `MAX_EXCERPT_LINES`.
 *
 * @param {string} excerpt - Raw excerpt text.
 * @returns {string} Blockquoted excerpt string.
 */
function formatQuotedExcerpt(excerpt) {
  const lines = String(excerpt ?? '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
  if (lines.length === 0 || (lines.length === 1 && !lines[0].trim())) {
    return ''
  }
  const bounded =
    lines.length <= MAX_EXCERPT_LINES
      ? lines
      : [
          ...lines.slice(0, Math.ceil(MAX_EXCERPT_LINES / 2)),
          '...',
          ...lines.slice(-Math.floor(MAX_EXCERPT_LINES / 2))
        ]
  return bounded.map((line) => `> ${line}`).join('\n')
}

/**
 * Escapes quotes and newlines inside `User comment: "..."` matching Orca's native format.
 *
 * @param {string} comment - Raw user comment text.
 * @returns {string} Escaped comment string.
 */
function escapeCommentBody(comment) {
  return String(comment ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
}

/**
 * Formats an array of review notes into Orca's standard Markdown review-notes prompt payload.
 *
 * @param {{
 *   fileLabel?: string | null,
 *   notes: Array<{
 *     startLine?: number | null,
 *     endLine?: number | null,
 *     excerpt?: string,
 *     selectedText?: string,
 *     body: string,
 *     createdAt?: number
 *   }>
 * }} params - File label and list of notes.
 * @returns {string} Formatted multi-note message ready to send to an Orca agent/chat.
 */
export function formatReviewNotes({ fileLabel = DEFAULT_DOCUMENT_LABEL, notes = [] } = {}) {
  if (!Array.isArray(notes) || notes.length === 0) {
    return ''
  }

  const sorted = [...notes].sort((a, b) => {
    const lineA = a.startLine ?? Number.MAX_SAFE_INTEGER
    const lineB = b.startLine ?? Number.MAX_SAFE_INTEGER
    if (lineA !== lineB) return lineA - lineB
    return (a.createdAt ?? 0) - (b.createdAt ?? 0)
  })

  const blocks = sorted.map((note) => {
    const lineLabel = formatLineRangeLabel(note.startLine, note.endLine)
    const quoted = formatQuotedExcerpt(note.selectedText || note.excerpt || '')
    return [
      lineLabel ? `Line: ${lineLabel}` : null,
      quoted ? `Excerpt:\n${quoted}` : null,
      `User comment: "${escapeCommentBody(note.body)}"`
    ]
      .filter(Boolean)
      .join('\n')
  })

  const cleanFile = String(fileLabel ?? '').trim() || DEFAULT_DOCUMENT_LABEL
  return [`File: ${cleanFile}`, 'Source: markdown', '', blocks.join('\n\n')].join('\n')
}

/** Default vertical gap in pixels between stacked margin comment cards. */
export const MARGIN_CARD_GAP_PX = 12

/**
 * Computes non-overlapping vertical `top` positions for margin comment cards aligned beside
 * their corresponding highlighted anchors in the document body.
 *
 * @param {Array<{ id: string, anchorTop: number, height: number }>} items - Measured anchor positions and card heights.
 * @param {number} [gapPx] - Minimum vertical spacing between consecutive cards.
 * @returns {Array<{ id: string, top: number }>} Non-overlapping top offsets in pixels.
 */
export function computeMarginCardPositions(items, gapPx = MARGIN_CARD_GAP_PX) {
  if (!Array.isArray(items) || items.length === 0) {
    return []
  }

  const gap = Math.max(0, Number.isFinite(gapPx) ? gapPx : MARGIN_CARD_GAP_PX)
  const indexed = items.map((item, order) => ({
    id: item.id,
    anchorTop: Math.max(0, Number.isFinite(item.anchorTop) ? item.anchorTop : 0),
    height: Math.max(1, Number.isFinite(item.height) ? item.height : 80),
    order
  }))

  indexed.sort((a, b) => (a.anchorTop === b.anchorTop ? a.order - b.order : a.anchorTop - b.anchorTop))

  const positioned = []
  let nextAvailableTop = 0

  for (const item of indexed) {
    const top = Math.max(item.anchorTop, nextAvailableTop)
    positioned.push({ id: item.id, top })
    nextAvailableTop = top + item.height + gap
  }

  return positioned
}

/**
 * Formats an epoch millisecond timestamp as a short Chinese relative time string (e.g. `5 分钟前`).
 *
 * @param {number | null | undefined} timestampMs - Epoch time in milliseconds.
 * @param {number} [nowMs] - Current time reference in milliseconds.
 * @returns {string} Concise relative time description.
 */
export function formatRelativeTimeZh(timestampMs, nowMs = Date.now()) {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) {
    return ''
  }
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  const diffDay = Math.floor(diffHour / 24)
  return `${diffDay} 天前`
}
