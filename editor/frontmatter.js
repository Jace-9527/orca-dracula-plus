/** Leading UTF-8 BOM character that may precede YAML frontmatter in saved files. */
const UTF8_BOM = '\uFEFF'

/**
 * Matches a standard YAML frontmatter block strictly at the start of a Markdown document.
 * Requires opening `---` on line 1 and closing `---` or `...` on its own line.
 */
const FRONTMATTER_BLOCK_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/

/** Matches an empty YAML frontmatter block (`---\n---`) at the start of a document. */
const EMPTY_FRONTMATTER_BLOCK_RE = /^---[ \t]*\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/

/** Matches a top-level YAML `key: value` line (allows spaces inside key names like `date created`). */
const YAML_KEY_VALUE_RE = /^([^\s:#][^:#]*?):(?:[ \t]+(.*))?$/

/** Matches an indented YAML sequence item such as `  - tag-name`. */
const YAML_LIST_ITEM_RE = /^[ \t]+-[ \t]+(.*)$/

/** Matches a single-line YAML flow array such as `[a, b, c]`. */
const YAML_INLINE_ARRAY_RE = /^\[(.*)\]$/

/**
 * Removes matching surrounding single or double quotes from a scalar YAML value.
 *
 * @param {string} rawValue - Raw trimmed scalar string from YAML.
 * @returns {string} Unquoted value when wrapped in matching quotes, otherwise original trimmed text.
 */
function stripWrappingQuotes(rawValue) {
  const trimmed = rawValue.trim()
  if (trimmed.length < 2) {
    return trimmed
  }
  const first = trimmed[0]
  const last = trimmed[trimmed.length - 1]
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/**
 * Extracts a leading YAML frontmatter block from a Markdown document without affecting
 * horizontal rules or Setext headings later in the document.
 *
 * @param {string} markdownText - Full raw Markdown document text.
 * @returns {{ raw: string | null, body: string }} Extracted YAML text (or null) and remaining Markdown body.
 */
export function extractFrontmatter(markdownText) {
  const source = typeof markdownText === 'string' ? markdownText : ''
  const normalized = source.startsWith(UTF8_BOM) ? source.slice(UTF8_BOM.length) : source

  const emptyMatch = EMPTY_FRONTMATTER_BLOCK_RE.exec(normalized)
  if (emptyMatch) {
    return {
      raw: '',
      body: normalized.slice(emptyMatch[0].length)
    }
  }

  const blockMatch = FRONTMATTER_BLOCK_RE.exec(normalized)
  if (!blockMatch) {
    return {
      raw: null,
      body: normalized
    }
  }

  return {
    raw: blockMatch[1],
    body: normalized.slice(blockMatch[0].length)
  }
}

/**
 * Parses flat YAML frontmatter lines into display entries.
 * Supports `key: value`, keys containing spaces (e.g. `date created`), inline arrays `[a, b]`,
 * and indented `- item` lists. Returns `null` when encountering complex nested syntax so callers
 * can safely fall back to displaying the raw YAML verbatim.
 *
 * @param {string} rawYaml - Raw text inside the YAML frontmatter fences.
 * @returns {Array<{ key: string, values: string[], isList: boolean }> | null} Parsed entries or null for fallback.
 */
export function parseFrontmatterEntries(rawYaml) {
  const lines = rawYaml.split(/\r?\n/)
  const entries = []
  let currentListEntry = null

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }

    const listMatch = YAML_LIST_ITEM_RE.exec(line)
    if (listMatch) {
      if (!currentListEntry) {
        return null
      }
      currentListEntry.isList = true
      const item = stripWrappingQuotes(listMatch[1])
      if (item) {
        currentListEntry.values.push(item)
      }
      continue
    }

    const kvMatch = YAML_KEY_VALUE_RE.exec(line)
    if (!kvMatch) {
      return null
    }

    const key = kvMatch[1].trim()
    const rawValue = (kvMatch[2] ?? '').trim()

    if (!rawValue) {
      const entry = { key, values: [], isList: false }
      entries.push(entry)
      currentListEntry = entry
      continue
    }

    currentListEntry = null
    const arrayMatch = YAML_INLINE_ARRAY_RE.exec(rawValue)
    if (arrayMatch) {
      const items = arrayMatch[1]
        .split(',')
        .map((part) => stripWrappingQuotes(part))
        .filter(Boolean)
      entries.push({ key, values: items, isList: true })
    } else {
      entries.push({ key, values: [stripWrappingQuotes(rawValue)], isList: false })
    }
  }

  return entries.length > 0 ? entries : null
}
