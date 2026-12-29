import { marked } from './vendor/marked.esm.js'
import { extractFrontmatter, parseFrontmatterEntries } from './frontmatter.js'
import {
  DEFAULT_TRANSFER_CHUNK_CHARS,
  HTML_EXPORT_EXTENSION,
  HTML_EXPORT_MIME_TYPE,
  PDF_EXPORT_EXTENSION,
  PDF_EXPORT_MIME_TYPE,
  base64ToUint8Array,
  buildStandaloneHtml,
  deriveExportFilename,
  deriveExportTitle,
  splitStringChunks
} from './export.js'
import {
  MARGIN_CARD_GAP_PX,
  computeDocumentStorageKey,
  computeMarginCardPositions,
  formatExcerptPreview,
  formatLineRangeLabel,
  formatRelativeTimeZh,
  formatReviewNotes,
  locateQuoteLineRange
} from './notes.js'

/** Header label displayed on the collapsible frontmatter properties card. */
const FRONTMATTER_TITLE = 'Frontmatter'

/** Empty placeholder shown when a frontmatter key has no assigned value. */
const FRONTMATTER_EMPTY_VALUE = '—'

/** Relative path to the preview stylesheet bundled alongside the editor HTML. */
const PREVIEW_CSS_PATH = './dracula-markdown.css'

/** Duration in milliseconds to display transient button status feedback. */
const BUTTON_FEEDBACK_MS = 2000

/** Duration in milliseconds to display status toast notifications. */
const TOAST_DURATION_MS = 2600

/** Duration in milliseconds for highlight pulse feedback when jumping to a note. */
const HIGHLIGHT_PULSE_MS = 1200

/** DOM selectors stripped from exported artifacts because they are interactive preview chrome. */
const EXPORT_STRIP_SELECTORS = ['.code-copy-btn', '.preview-toolbar', '.md-block-note-btn']

/** Selector matching annotatable Markdown content blocks inside the preview body. */
const ANNOTATABLE_BLOCK_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, tr'

/** Maximum number of local images hydrated concurrently over the worker RPC bridge. */
const IMAGE_HYDRATE_CONCURRENCY = 2

/** Maximum retry attempts when Orca temporarily rate-limits panel RPC requests. */
const IMAGE_RPC_MAX_RETRIES = 3

/** Default backoff delay in milliseconds when a `rate_limited` error omits `retryAfterMs`. */
const IMAGE_RPC_FALLBACK_RETRY_MS = 1000

/** Prefix length sent to the worker to identify the exact Markdown file on disk. */
const DOC_PREFIX_FINGERPRINT_LEN = 256

/** Reference Orca editor font size (px) corresponding to 100% zoom, and zoom bounds for Dracula Preview. */
const BASE_EDITOR_FONT_SIZE_PX = 14
const PREVIEW_ZOOM_MIN = 0.65
const PREVIEW_ZOOM_MAX = 2.5

/** Host API method and event names used to follow Orca's editor zoom and font size. */
const EDITOR_TYPOGRAPHY_METHOD = 'editor.readTypography'
const EDITOR_TYPOGRAPHY_EVENT = 'editor.typography.changed'

/** CSS custom property controlling the overall proportional zoom scale of `.preview-body`. */
const PREVIEW_ZOOM_CSS_VAR = '--dp-preview-zoom'

/** Worker RPC method names matching `worker/main.ts`. */
const WORKER_METHODS = {
  pdfBegin: 'pdf.begin',
  pdfAppendHtml: 'pdf.appendHtml',
  pdfRender: 'pdf.render',
  pdfReadChunk: 'pdf.readChunk',
  pdfCleanup: 'pdf.cleanup',
  notesLoad: 'notes.load',
  notesSave: 'notes.save',
  notesListTargets: 'notes.listTargets',
  notesSend: 'notes.send',
  imageResolve: 'image.resolve',
  imageReadChunk: 'image.readChunk',
  imageCleanup: 'image.cleanup'
}

/** Human-readable Chinese status labels for agent sessions in the send dropdown. */
const AGENT_STATE_LABELS_ZH = {
  done: '完成',
  working: '运行中',
  waiting: '等待中',
  blocked: '阻塞',
  idle: '空闲'
}

const previewStageEl = document.getElementById('preview-stage')
const contentEl = document.getElementById('content')
const exportPdfBtn = document.getElementById('btn-export-pdf')
const exportHtmlBtn = document.getElementById('btn-export-html')
const toggleNotesBtn = document.getElementById('btn-toggle-notes')
const notesCountLabelEl = document.getElementById('notes-count-label')
const sendNotesBtn = document.getElementById('btn-send-notes')
const sendNotesLabelEl = document.getElementById('send-notes-label')
const sendNotesMenuEl = document.getElementById('send-notes-menu')
const notesMarginRailEl = document.getElementById('notes-margin-rail')
const selectionTriggerBtn = document.getElementById('selection-note-trigger')
const noteComposerEl = document.getElementById('note-composer')
const noteComposerQuoteEl = document.getElementById('note-composer-quote')
const noteComposerInput = document.getElementById('note-composer-input')
const cancelNoteBtn = document.getElementById('btn-cancel-note')
const saveNoteBtn = document.getElementById('btn-save-note')
const toastEl = document.getElementById('preview-toast')

let cachedCssText = null
let latestMarkdownText = ''
let latestFrontmatterEntries = null
let activeDocumentKey = null
let activeRenderPromise = Promise.resolve()
let pendingPdfSave = null

/** Active document notes state persisted per document key. */
let currentNotes = []
let notesVisible = false
let editingNoteId = null
let composerDraft = null
let sendMenuOpen = false
let isSendingNotes = false
let toastTimer = null
let layoutRafId = null
let activePreviewZoom = 1

marked.setOptions({
  gfm: true,
  breaks: false
})

const mermaidApi = window.mermaid
if (mermaidApi) {
  mermaidApi.initialize({
    startOnLoad: false,
    theme: 'dark',
    securityLevel: 'strict',
    themeVariables: {
      darkMode: true,
      background: '#1e2227',
      primaryColor: '#2c313a',
      primaryBorderColor: '#61afef',
      primaryTextColor: '#abb2bf',
      lineColor: '#61afef',
      secondaryColor: '#282c34',
      tertiaryColor: '#21252b'
    }
  })
}

const BLOCKED_TAGS = new Set(['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'STYLE', 'LINK', 'META', 'BASE', 'FORM'])

function sanitizeTree(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  const toRemove = []
  let node = walker.nextNode()
  while (node) {
    if (BLOCKED_TAGS.has(node.tagName)) {
      toRemove.push(node)
    } else {
      for (const attr of Array.from(node.attributes)) {
        const name = attr.name.toLowerCase()
        const value = attr.value.trim().toLowerCase()
        if (name.startsWith('on')) {
          node.removeAttribute(attr.name)
        } else if ((name === 'href' || name === 'src') && value.startsWith('javascript:')) {
          node.removeAttribute(attr.name)
        }
      }
    }
    node = walker.nextNode()
  }
  for (const el of toRemove) {
    el.remove()
  }
}

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

const KEYWORDS = new Set([
  'func', 'package', 'import', 'type', 'struct', 'interface', 'return', 'defer', 'go', 'chan',
  'select', 'case', 'default', 'switch', 'if', 'else', 'for', 'range', 'break', 'continue',
  'var', 'const', 'let', 'function', 'class', 'extends', 'implements', 'export', 'from', 'as',
  'async', 'await', 'try', 'catch', 'finally', 'throw', 'new', 'typeof', 'instanceof', 'in', 'of',
  'true', 'false', 'null', 'nil', 'undefined', 'void', 'def', 'elif', 'pass', 'with', 'lambda',
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'GROUP', 'BY', 'ORDER',
  'LIMIT', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'ALTER',
  'DROP', 'AND', 'OR', 'NOT', 'AS', 'IN', 'IS', 'NULL', 'PRIMARY', 'KEY', 'INDEX', 'DEFAULT'
])

const TOKEN_RE =
  /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g

function highlightCode(raw, lang) {
  const normalized = (lang || '').toLowerCase()
  if (!normalized || normalized === 'text' || normalized === 'txt' || normalized === 'plain') {
    return escapeHtml(raw)
  }
  let out = ''
  let lastIndex = 0
  for (const match of raw.matchAll(TOKEN_RE)) {
    const idx = match.index ?? 0
    if (idx > lastIndex) {
      out += escapeHtml(raw.slice(lastIndex, idx))
    }
    const token = match[0]
    let cls = ''
    if (token.startsWith('//') || token.startsWith('/*') || (token.startsWith('#') && normalized !== 'css')) {
      cls = 'tok-comment'
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
      cls = 'tok-string'
    } else if (/^\d/.test(token)) {
      cls = 'tok-number'
    } else if (KEYWORDS.has(token) || (KEYWORDS.has(token.toUpperCase()) && normalized === 'sql')) {
      cls = 'tok-keyword'
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(token)) {
      cls = 'tok-type'
    }
    out += cls ? `<span class="${cls}">${escapeHtml(token)}</span>` : escapeHtml(token)
    lastIndex = idx + token.length
  }
  if (lastIndex < raw.length) {
    out += escapeHtml(raw.slice(lastIndex))
  }
  return out
}

function attachCopyButtons(root) {
  for (const pre of root.querySelectorAll('pre')) {
    const code = pre.querySelector('code')
    if (!code) continue
    const rawText = code.textContent ?? ''
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'code-copy-btn'
    btn.textContent = 'Copy'
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(rawText)
        btn.textContent = 'Copied'
        setTimeout(() => {
          btn.textContent = 'Copy'
        }, 1200)
      } catch {
        btn.textContent = 'Failed'
      }
    })
    pre.appendChild(btn)
  }
}

/**
 * Builds a collapsible frontmatter properties card for the top of a Markdown document.
 *
 * @param {string} rawYaml - Raw YAML content extracted from the document frontmatter.
 * @returns {HTMLDetailsElement} Rendered collapsible frontmatter card element.
 */
function buildFrontmatterCard(rawYaml) {
  const details = document.createElement('details')
  details.open = true
  details.className = 'frontmatter-card'

  const summary = document.createElement('summary')
  summary.className = 'frontmatter-summary'
  summary.textContent = FRONTMATTER_TITLE
  details.appendChild(summary)

  const entries = parseFrontmatterEntries(rawYaml)
  if (!entries) {
    const pre = document.createElement('pre')
    pre.className = 'frontmatter-raw'
    pre.textContent = rawYaml
    details.appendChild(pre)
    return details
  }

  const list = document.createElement('dl')
  list.className = 'frontmatter-list'

  for (const entry of entries) {
    const dt = document.createElement('dt')
    dt.className = 'frontmatter-key'
    dt.textContent = entry.key

    const dd = document.createElement('dd')
    dd.className = 'frontmatter-value'

    if (entry.isList && entry.values.length > 0) {
      const chips = document.createElement('div')
      chips.className = 'frontmatter-chips'
      for (const item of entry.values) {
        const chip = document.createElement('span')
        chip.className = 'frontmatter-chip'
        chip.textContent = item
        chips.appendChild(chip)
      }
      dd.appendChild(chips)
    } else {
      dd.textContent = entry.values[0] ?? FRONTMATTER_EMPTY_VALUE
    }

    list.append(dt, dd)
  }

  details.appendChild(list)
  return details
}

/**
 * Displays a transient toast notification in the bottom-right corner.
 *
 * @param {string} message - Toast message text.
 * @param {{ isError?: boolean }} [options] - Optional error styling flag.
 */
function showToast(message, { isError = false } = {}) {
  if (!toastEl) return
  toastEl.textContent = message
  toastEl.classList.toggle('is-error', isError)
  toastEl.hidden = false
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastEl.hidden = true
  }, TOAST_DURATION_MS)
}

/**
 * Returns the active document title derived from frontmatter or first heading.
 *
 * @returns {string} Derived document title.
 */
function getDerivedDocumentTitle() {
  const firstHeadingText = contentEl?.querySelector('h1')?.textContent?.trim() ?? null
  return deriveExportTitle({
    frontmatterEntries: latestFrontmatterEntries,
    headingText: firstHeadingText
  })
}

/**
 * Persists the current document's draft notes to Orca plugin storage.
 */
async function persistNotesState() {
  const pluginBridge = window.orca?.plugin
  if (!activeDocumentKey || !pluginBridge?.request) return
  const record = currentNotes.length === 0 ? null : { notes: currentNotes }
  try {
    await pluginBridge.request(WORKER_METHODS.notesSave, {
      key: activeDocumentKey,
      record
    })
  } catch (err) {
    console.warn('[dracula-preview] Failed to persist notes:', err)
  }
}

/**
 * Loads previously saved draft notes for `docKey` from Orca plugin storage.
 *
 * @param {string} docKey - Document storage key.
 */
async function loadNotesState(docKey) {
  const pluginBridge = window.orca?.plugin
  if (!docKey || !pluginBridge?.request) return
  try {
    const res = await pluginBridge.request(WORKER_METHODS.notesLoad, { key: docKey })
    if (docKey !== activeDocumentKey) return
    const record = res?.record
    currentNotes = record && typeof record === 'object' && Array.isArray(record.notes) ? record.notes : []
    refreshNotesUI()
  } catch (err) {
    console.warn('[dracula-preview] Failed to load saved notes:', err)
  }
}

/**
 * Extracts clean visible text of an annotatable block excluding injected hover/copy buttons.
 *
 * @param {HTMLElement} blockEl - Annotated block element.
 * @returns {string} Plain visible text of the block.
 */
function readCleanBlockText(blockEl) {
  const clone = blockEl.cloneNode(true)
  for (const selector of EXPORT_STRIP_SELECTORS) {
    for (const el of clone.querySelectorAll(selector)) {
      el.remove()
    }
  }
  return (clone.textContent || '').trim()
}

/**
 * Attaches stable `data-note-block-idx` indices and hover `+` buttons to annotatable blocks.
 *
 * @param {HTMLElement} root - Preview root container.
 */
function decorateAnnotatableBlocks(root) {
  const blocks = Array.from(root.querySelectorAll(ANNOTATABLE_BLOCK_SELECTOR)).filter(
    (el) => !el.closest('.frontmatter-card') && !el.closest('.mermaid')
  )

  blocks.forEach((blockEl, index) => {
    blockEl.dataset.noteBlockIdx = String(index)
    blockEl.classList.add('md-note-block')

    const addBtn = document.createElement('button')
    addBtn.type = 'button'
    addBtn.className = 'md-block-note-btn'
    addBtn.textContent = '+'
    addBtn.title = '给这段添加备注'
    addBtn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const rect = addBtn.getBoundingClientRect()
      const blockText = readCleanBlockText(blockEl)
      openNoteComposer({
        blockIdx: index,
        selectedText: '',
        excerpt: blockText,
        anchorRect: rect
      })
    })
    blockEl.prepend(addBtn)
  })
}

/**
 * Removes all existing amber highlight wrappers and block highlight classes from the preview DOM.
 */
function clearNoteHighlights() {
  if (!contentEl) return
  for (const mark of Array.from(contentEl.querySelectorAll('mark.md-note-highlight'))) {
    const parent = mark.parentNode
    if (!parent) continue
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark)
    }
    mark.remove()
    parent.normalize()
  }
  for (const el of Array.from(contentEl.querySelectorAll('.md-note-block-highlight'))) {
    el.classList.remove('md-note-block-highlight', 'is-pulse')
    delete el.dataset.noteHighlightIds
  }
}

/**
 * Wraps the first occurrence of `needle` inside `blockEl` across one or multiple inline text nodes
 * (e.g. spanning bold, inline code, and plain text) with `<mark class="md-note-highlight">`.
 *
 * @param {HTMLElement} blockEl - Target block element.
 * @param {string} needle - Exact selected text to highlight.
 * @param {string} noteId - Owning note identifier.
 * @returns {boolean} True when inline text wrapping succeeded.
 */
function highlightInlineTextInBlock(blockEl, needle, noteId) {
  const target = needle.trim()
  if (!target) return false

  const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent) return NodeFilter.FILTER_REJECT
      if (parent.closest('.md-block-note-btn, .code-copy-btn, mark.md-note-highlight')) {
        return NodeFilter.FILTER_REJECT
      }
      return NodeFilter.FILTER_ACCEPT
    }
  })

  const segments = []
  let combined = ''
  let textNode = walker.nextNode()
  while (textNode) {
    const text = textNode.nodeValue || ''
    if (text.length > 0) {
      const start = combined.length
      combined += text
      segments.push({ node: textNode, start, end: combined.length })
    }
    textNode = walker.nextNode()
  }

  const matchStart = combined.indexOf(target)
  if (matchStart === -1) return false
  const matchEnd = matchStart + target.length

  // Wrap intersecting text node slices from end to start so earlier DOM offsets stay valid.
  const overlapping = segments.filter((seg) => seg.end > matchStart && seg.start < matchEnd)
  if (overlapping.length === 0) return false

  for (let i = overlapping.length - 1; i >= 0; i--) {
    const seg = overlapping[i]
    const sliceStart = Math.max(0, matchStart - seg.start)
    const sliceEnd = Math.min(seg.node.nodeValue.length, matchEnd - seg.start)
    if (sliceEnd <= sliceStart) continue

    const range = document.createRange()
    range.setStart(seg.node, sliceStart)
    range.setEnd(seg.node, sliceEnd)
    const mark = document.createElement('mark')
    mark.className = 'md-note-highlight'
    mark.dataset.noteId = noteId
    mark.title = '点击查看右侧备注'
    range.surroundContents(mark)
  }

  return true
}

/**
 * Finds the primary anchor element in the rendered document for a given note ID.
 *
 * @param {string} noteId - Target note identifier.
 * @returns {HTMLElement | null} Matched highlight element or null.
 */
function findNoteAnchorElement(noteId) {
  if (!contentEl) return null
  return (
    contentEl.querySelector(`mark.md-note-highlight[data-note-id="${noteId}"]`) ||
    Array.from(contentEl.querySelectorAll('.md-note-block-highlight')).find((el) =>
      (el.dataset.noteHighlightIds || '').split(',').includes(noteId)
    ) ||
    null
  )
}

/**
 * Applies warm amber highlights in the rendered Markdown body for every active note.
 */
function applyNoteHighlights() {
  clearNoteHighlights()
  if (!contentEl || currentNotes.length === 0) return

  for (const note of currentNotes) {
    const blockEl =
      typeof note.blockIdx === 'number'
        ? contentEl.querySelector(`[data-note-block-idx="${note.blockIdx}"]`)
        : null

    let highlightedInline = false
    if (blockEl && note.selectedText) {
      highlightedInline = highlightInlineTextInBlock(blockEl, note.selectedText, note.id)
    }

    if (!highlightedInline && blockEl) {
      blockEl.classList.add('md-note-block-highlight')
      const existing = blockEl.dataset.noteHighlightIds ? blockEl.dataset.noteHighlightIds.split(',') : []
      existing.push(note.id)
      blockEl.dataset.noteHighlightIds = existing.join(',')
    }
  }
}

/**
 * Schedules a single animation-frame pass to align margin cards beside their highlighted anchors.
 */
function scheduleMarginLayout() {
  if (layoutRafId !== null) {
    cancelAnimationFrame(layoutRafId)
  }
  layoutRafId = requestAnimationFrame(() => {
    layoutRafId = null
    layoutMarginCards()
  })
}

/**
 * Measures each highlighted anchor and margin card height, then positions cards vertically
 * beside their exact document lines without overlapping.
 */
function layoutMarginCards() {
  if (!notesMarginRailEl || !previewStageEl || notesMarginRailEl.hidden) return
  const cards = Array.from(notesMarginRailEl.querySelectorAll('.note-card'))
  if (cards.length === 0) {
    notesMarginRailEl.style.minHeight = ''
    return
  }

  const stageTop = previewStageEl.getBoundingClientRect().top
  const zoomScale = activePreviewZoom > 0 ? activePreviewZoom : 1
  const items = cards.map((card) => {
    const noteId = card.dataset.noteCardId || ''
    const anchor = findNoteAnchorElement(noteId)
    const anchorTop = anchor ? Math.max(0, (anchor.getBoundingClientRect().top - stageTop) / zoomScale - 4) : 0
    return {
      id: noteId,
      anchorTop,
      height: card.offsetHeight || 88
    }
  })

  const positioned = computeMarginCardPositions(items, MARGIN_CARD_GAP_PX)
  const cardById = new Map(cards.map((card) => [card.dataset.noteCardId, card]))
  let maxBottom = 0

  for (const { id, top } of positioned) {
    const card = cardById.get(id)
    if (!card) continue
    card.style.top = `${Math.round(top)}px`
    maxBottom = Math.max(maxBottom, top + card.offsetHeight + MARGIN_CARD_GAP_PX)
  }

  notesMarginRailEl.style.minHeight = `${Math.ceil(maxBottom)}px`
}

/**
 * Updates toolbar badges, send button label, highlights, and right margin comment cards.
 */
function refreshNotesUI() {
  const count = currentNotes.length
  if (count === 0) {
    notesVisible = false
  }
  const showMargin = notesVisible && count > 0

  if (notesCountLabelEl) {
    notesCountLabelEl.textContent = String(count)
  }
  if (toggleNotesBtn) {
    toggleNotesBtn.classList.toggle('is-active', showMargin)
  }
  if (sendNotesBtn && sendNotesLabelEl) {
    sendNotesBtn.disabled = count === 0 || isSendingNotes
    sendNotesLabelEl.textContent = count > 0 ? `发送 ${count} 条备注` : '发送备注'
  }
  if (notesMarginRailEl) {
    notesMarginRailEl.hidden = !showMargin
  }

  applyNoteHighlights()
  renderMarginNoteCards(showMargin)
}

/**
 * Renders individual floating margin comment cards aligned beside their highlighted lines.
 *
 * @param {boolean} showMargin - Whether the margin rail is currently visible.
 */
function renderMarginNoteCards(showMargin) {
  if (!notesMarginRailEl) return
  if (!showMargin || currentNotes.length === 0) {
    notesMarginRailEl.replaceChildren()
    notesMarginRailEl.style.minHeight = ''
    return
  }

  const fragment = document.createDocumentFragment()
  for (const note of currentNotes) {
    const card = document.createElement('div')
    card.className = 'note-card'
    card.dataset.noteCardId = note.id

    const topRow = document.createElement('div')
    topRow.className = 'note-card-top'

    const heading = document.createElement('span')
    heading.className = 'note-card-heading'
    heading.textContent = '备注'

    const lineText = formatLineRangeLabel(note.startLine, note.endLine)
    if (lineText) {
      const badge = document.createElement('span')
      badge.className = 'note-line-badge'
      badge.textContent = lineText
      heading.appendChild(badge)
    }

    const actions = document.createElement('div')
    actions.className = 'note-card-actions'

    const editBtn = document.createElement('button')
    editBtn.type = 'button'
    editBtn.className = 'note-card-btn'
    editBtn.textContent = '✎'
    editBtn.title = '编辑备注'
    editBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      editingNoteId = note.id
      renderMarginNoteCards(true)
    })

    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'note-card-btn note-card-btn-danger'
    delBtn.textContent = '🗑'
    delBtn.title = '删除备注'
    delBtn.addEventListener('click', (event) => {
      event.stopPropagation()
      currentNotes = currentNotes.filter((item) => item.id !== note.id)
      if (editingNoteId === note.id) editingNoteId = null
      refreshNotesUI()
      void persistNotesState()
    })

    actions.append(editBtn, delBtn)
    topRow.append(heading, actions)
    card.appendChild(topRow)

    const quotePreview = formatExcerptPreview(note.selectedText || note.excerpt || '')
    if (quotePreview) {
      const quoteEl = document.createElement('div')
      quoteEl.className = 'note-card-quote'
      quoteEl.textContent = quotePreview
      card.appendChild(quoteEl)
    }

    if (editingNoteId === note.id) {
      const area = document.createElement('textarea')
      area.className = 'note-card-edit-area'
      area.rows = 3
      area.value = note.body
      area.addEventListener('click', (event) => event.stopPropagation())
      area.addEventListener('keydown', (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault()
          saveEditedNote(note.id, area.value)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          editingNoteId = null
          renderMarginNoteCards(true)
        }
      })

      const editActions = document.createElement('div')
      editActions.className = 'note-card-edit-actions'

      const cancelEditBtn = document.createElement('button')
      cancelEditBtn.type = 'button'
      cancelEditBtn.className = 'note-composer-btn'
      cancelEditBtn.textContent = '取消'
      cancelEditBtn.addEventListener('click', (event) => {
        event.stopPropagation()
        editingNoteId = null
        renderMarginNoteCards(true)
      })

      const confirmEditBtn = document.createElement('button')
      confirmEditBtn.type = 'button'
      confirmEditBtn.className = 'note-composer-btn note-composer-btn-primary'
      confirmEditBtn.textContent = '保存'
      confirmEditBtn.addEventListener('click', (event) => {
        event.stopPropagation()
        saveEditedNote(note.id, area.value)
      })

      editActions.append(cancelEditBtn, confirmEditBtn)
      card.append(area, editActions)
      setTimeout(() => area.focus(), 0)
    } else {
      const bodyEl = document.createElement('div')
      bodyEl.className = 'note-card-body'
      bodyEl.textContent = note.body
      card.appendChild(bodyEl)
    }

    card.addEventListener('click', () => {
      if (editingNoteId === note.id) return
      scrollToNoteHighlight(note.id)
    })

    fragment.appendChild(card)
  }

  notesMarginRailEl.replaceChildren(fragment)
  scheduleMarginLayout()
}

/**
 * Commits an inline edit to a margin note card.
 *
 * @param {string} noteId - Target note ID.
 * @param {string} nextBody - Updated comment text.
 */
function saveEditedNote(noteId, nextBody) {
  const trimmed = nextBody.trim()
  if (!trimmed) return
  currentNotes = currentNotes.map((item) => (item.id === noteId ? { ...item, body: trimmed } : item))
  editingNoteId = null
  refreshNotesUI()
  void persistNotesState()
}

/**
 * Scrolls smoothly to the highlight element in the Markdown body for `noteId` and flashes it.
 *
 * @param {string} noteId - Target note identifier.
 */
function scrollToNoteHighlight(noteId) {
  const target = findNoteAnchorElement(noteId)
  if (!target) return
  target.scrollIntoView({ behavior: 'smooth', block: 'center' })
  target.classList.add('is-pulse')
  setTimeout(() => target.classList.remove('is-pulse'), HIGHLIGHT_PULSE_MS)
}

/**
 * Shows the right margin comments and focuses the card matching `noteId`.
 *
 * @param {string} noteId - Target note identifier.
 */
function focusNoteCard(noteId) {
  notesVisible = true
  refreshNotesUI()
  setTimeout(() => {
    const card = notesMarginRailEl?.querySelector(`[data-note-card-id="${noteId}"]`)
    if (!card) return
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    card.classList.add('is-focused')
    setTimeout(() => card.classList.remove('is-focused'), HIGHLIGHT_PULSE_MS)
  }, 30)
}

/** Width and height estimates in pixels used to keep the floating note composer inside the viewport. */
const NOTE_COMPOSER_WIDTH_PX = 520
const NOTE_COMPOSER_HEIGHT_PX = 260
const NOTE_COMPOSER_MAX_INPUT_HEIGHT_PX = 320

/**
 * Positions a floating popover near `anchorRect` while keeping it inside the viewport.
 *
 * @param {HTMLElement} el - Floating element to position.
 * @param {DOMRect} anchorRect - Reference rect from text selection or button.
 * @param {number} widthEstimate - Approximate width in pixels for right-edge clamping.
 * @param {number} [heightEstimate] - Approximate height in pixels for bottom-edge clamping.
 */
function positionFloatingElement(el, anchorRect, widthEstimate, heightEstimate = NOTE_COMPOSER_HEIGHT_PX) {
  const margin = 12
  const effectiveWidth = Math.min(widthEstimate, window.innerWidth - margin * 2)
  const left = Math.max(margin, Math.min(window.innerWidth - effectiveWidth - margin, anchorRect.left))
  const preferTop = anchorRect.bottom + 8
  const top =
    preferTop + heightEstimate > window.innerHeight
      ? Math.max(margin, anchorRect.top - heightEstimate - 8)
      : preferTop
  el.style.left = `${Math.round(left)}px`
  el.style.top = `${Math.round(top)}px`
}

/**
 * Expands the note composer textarea smoothly to fit typed content up to `NOTE_COMPOSER_MAX_INPUT_HEIGHT_PX`.
 */
function autoResizeComposerInput() {
  if (!noteComposerInput) return
  noteComposerInput.style.height = 'auto'
  const nextHeight = Math.min(NOTE_COMPOSER_MAX_INPUT_HEIGHT_PX, noteComposerInput.scrollHeight)
  noteComposerInput.style.height = `${nextHeight}px`
}

/**
 * Opens the inline note composer dialog anchored near the selected text or block.
 *
 * @param {{ blockIdx: number | null, selectedText: string, excerpt: string, anchorRect: DOMRect }} draft - Target selection metadata.
 */
function openNoteComposer(draft) {
  hideSelectionTrigger()
  composerDraft = draft
  if (!noteComposerEl || !noteComposerQuoteEl || !noteComposerInput) return

  const preview = formatExcerptPreview(draft.selectedText || draft.excerpt)
  noteComposerQuoteEl.textContent = preview || '当前段落'
  noteComposerInput.value = ''
  noteComposerInput.style.height = ''
  noteComposerEl.hidden = false
  positionFloatingElement(noteComposerEl, draft.anchorRect, NOTE_COMPOSER_WIDTH_PX, NOTE_COMPOSER_HEIGHT_PX)
  noteComposerInput.focus()
}

/**
 * Closes and resets the inline note composer dialog.
 */
function closeNoteComposer() {
  composerDraft = null
  if (noteComposerEl) {
    noteComposerEl.hidden = true
  }
}

/**
 * Saves the draft inside the note composer as a new review note.
 */
function commitComposerNote() {
  if (!composerDraft || !noteComposerInput) return
  const body = noteComposerInput.value.trim()
  if (!body) {
    noteComposerInput.focus()
    return
  }

  const quote = composerDraft.selectedText || composerDraft.excerpt
  const { startLine, endLine } = locateQuoteLineRange(latestMarkdownText, quote)

  const newNote = {
    id: `n-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    blockIdx: composerDraft.blockIdx,
    selectedText: composerDraft.selectedText,
    excerpt: composerDraft.excerpt,
    startLine,
    endLine,
    body,
    createdAt: Date.now()
  }

  currentNotes = [...currentNotes, newNote]
  notesVisible = true
  closeNoteComposer()
  window.getSelection()?.removeAllRanges()
  refreshNotesUI()
  void persistNotesState()
}

/**
 * Hides the floating `+ 添加备注` selection trigger button.
 */
function hideSelectionTrigger() {
  if (selectionTriggerBtn) {
    selectionTriggerBtn.hidden = true
  }
}

/**
 * Inspects the current browser text selection inside `#content` and shows `+ 添加备注` if non-empty.
 */
function updateSelectionTrigger() {
  if (!selectionTriggerBtn || !contentEl || (noteComposerEl && !noteComposerEl.hidden)) {
    return
  }
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    hideSelectionTrigger()
    return
  }

  const text = selection.toString().trim()
  if (!text) {
    hideSelectionTrigger()
    return
  }

  const range = selection.getRangeAt(0)
  const containerNode = range.commonAncestorContainer
  const containerEl =
    containerNode instanceof Element ? containerNode : containerNode.parentElement
  if (!containerEl || !contentEl.contains(containerEl)) {
    hideSelectionTrigger()
    return
  }

  const rect = range.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) {
    hideSelectionTrigger()
    return
  }

  const blockEl = containerEl.closest('[data-note-block-idx]')
  const blockIdx = blockEl ? Number(blockEl.dataset.noteBlockIdx) : null
  const excerpt = blockEl ? readCleanBlockText(blockEl) : text

  selectionTriggerBtn.dataset.blockIdx = blockIdx === null ? '' : String(blockIdx)
  selectionTriggerBtn.dataset.selectedText = text
  selectionTriggerBtn.dataset.excerpt = excerpt
  selectionTriggerBtn.hidden = false

  const triggerLeft = Math.max(12, Math.min(window.innerWidth - 120, rect.left + rect.width / 2 - 48))
  const triggerTop = Math.max(12, rect.top - 34)
  selectionTriggerBtn.style.left = `${Math.round(triggerLeft)}px`
  selectionTriggerBtn.style.top = `${Math.round(triggerTop)}px`
}

/**
 * Closes the send-notes target dropdown menu.
 */
function closeSendMenu() {
  sendMenuOpen = false
  if (sendNotesMenuEl) {
    sendNotesMenuEl.hidden = true
  }
}

/**
 * Formats an agent provider identifier for display (e.g. `antigravity` -> `Antigravity`).
 *
 * @param {string} agentId - Raw agent provider ID.
 * @returns {string} Display name.
 */
function formatAgentDisplayName(agentId) {
  if (!agentId) return 'Agent'
  const lower = agentId.toLowerCase()
  const known = {
    antigravity: 'Antigravity',
    claude: 'Claude',
    codex: 'Codex',
    goose: 'Goose',
    hermes: 'Hermes',
    kimi: 'Kimi',
    opencode: 'OpenCode',
    opencode2: 'OpenCode 2',
    copilot: 'GitHub Copilot',
    grok: 'Grok',
    cursor: 'Cursor'
  }
  return known[lower] || agentId.charAt(0).toUpperCase() + agentId.slice(1)
}

/**
 * Populates the Send Notes dropdown with live Orca sessions and installed new-agent options.
 *
 * @param {{ sessions: Array<object>, installedAgents: Array<object> }} data - Targets from worker.
 */
function renderSendMenu(data) {
  if (!sendNotesMenuEl) return
  const fragment = document.createDocumentFragment()

  const existingHeading = document.createElement('div')
  existingHeading.className = 'send-menu-section'
  existingHeading.textContent = '发送注释至'
  fragment.appendChild(existingHeading)

  const sessions = Array.isArray(data?.sessions) ? data.sessions : []
  if (sessions.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'send-menu-empty'
    empty.textContent = '当前没有可发送的已有对话或终端'
    fragment.appendChild(empty)
  } else {
    for (const session of sessions) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'send-menu-item'
      btn.setAttribute('role', 'menuitem')

      const dot = document.createElement('span')
      dot.className = 'send-menu-dot'
      if (session.state === 'working') dot.classList.add('is-working')
      if (session.kind === 'terminal') dot.classList.add('is-terminal')

      const body = document.createElement('span')
      body.className = 'send-menu-item-body'

      const titleEl = document.createElement('span')
      titleEl.className = 'send-menu-item-title'
      titleEl.textContent = session.title

      const stateLabel = AGENT_STATE_LABELS_ZH[session.state] || session.state
      const relTime = formatRelativeTimeZh(session.updatedAt)
      const scopeHint = !session.inActiveWorkspace && session.workspaceLabel ? session.workspaceLabel : ''
      const metaParts = [formatAgentDisplayName(session.agent), stateLabel, relTime, scopeHint].filter(Boolean)

      const metaEl = document.createElement('span')
      metaEl.className = 'send-menu-item-meta'
      metaEl.textContent = metaParts.join(' · ')

      body.append(titleEl, metaEl)
      btn.append(dot, body)

      btn.addEventListener('click', () => {
        void dispatchNotesToTarget(
          { kind: session.kind, id: session.id },
          session.title
        )
      })
      fragment.appendChild(btn)
    }
  }

  const installed = Array.isArray(data?.installedAgents) ? data.installedAgents : []
  if (installed.length > 0) {
    const divider = document.createElement('div')
    divider.className = 'send-menu-divider'
    fragment.appendChild(divider)

    const newHeading = document.createElement('div')
    newHeading.className = 'send-menu-section'
    newHeading.textContent = '新代理'
    fragment.appendChild(newHeading)

    for (const agent of installed) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'send-menu-item'
      btn.setAttribute('role', 'menuitem')

      const dot = document.createElement('span')
      dot.className = 'send-menu-dot is-new'

      const body = document.createElement('span')
      body.className = 'send-menu-item-body'

      const titleEl = document.createElement('span')
      titleEl.className = 'send-menu-item-title'
      titleEl.textContent = agent.name

      body.appendChild(titleEl)
      btn.append(dot, body)

      btn.addEventListener('click', () => {
        void dispatchNotesToTarget(
          { kind: 'new-agent', agent: agent.id },
          `新 ${agent.name} 对话`
        )
      })
      fragment.appendChild(btn)
    }
  }

  sendNotesMenuEl.replaceChildren(fragment)
}

/**
 * Opens the Send Notes dropdown and refreshes live Orca targets from the worker.
 */
async function toggleSendMenu() {
  if (sendMenuOpen) {
    closeSendMenu()
    return
  }
  if (!sendNotesMenuEl || currentNotes.length === 0 || isSendingNotes) return

  sendMenuOpen = true
  sendNotesMenuEl.hidden = false
  const loading = document.createElement('div')
  loading.className = 'send-menu-empty'
  loading.textContent = '正在加载对话与代理列表…'
  sendNotesMenuEl.replaceChildren(loading)

  const pluginBridge = window.orca?.plugin
  if (!pluginBridge?.request) {
    loading.textContent = 'Worker 不可用，无法获取目标列表'
    return
  }

  try {
    const targets = await pluginBridge.request(WORKER_METHODS.notesListTargets, {})
    if (!sendMenuOpen) return
    renderSendMenu(targets)
  } catch (err) {
    if (!sendMenuOpen) return
    loading.textContent = `加载失败：${err instanceof Error ? err.message : String(err)}`
  }
}

/**
 * Formats all current notes, sends them via the plugin worker, and auto-clears notes on success.
 *
 * @param {{ kind: 'chat' | 'terminal' | 'new-agent', id?: string, agent?: string }} target - Target descriptor.
 * @param {string} targetLabel - Human-readable label shown in toast feedback.
 */
async function dispatchNotesToTarget(target, targetLabel) {
  const pluginBridge = window.orca?.plugin
  if (!pluginBridge?.request || currentNotes.length === 0 || isSendingNotes) return

  isSendingNotes = true
  closeSendMenu()
  if (sendNotesBtn && sendNotesLabelEl) {
    sendNotesBtn.disabled = true
    sendNotesLabelEl.textContent = '发送中…'
  }

  const fileLabel = getDerivedDocumentTitle()
  const count = currentNotes.length
  const notesText = formatReviewNotes({ fileLabel, notes: currentNotes })
  const subject = `Markdown 备注 (${count} 条) - ${fileLabel}`

  try {
    await pluginBridge.request(WORKER_METHODS.notesSend, {
      target,
      notesText,
      subject
    })

    // Auto-clear sent notes and highlights immediately upon successful delivery.
    currentNotes = []
    editingNoteId = null
    refreshNotesUI()
    void persistNotesState()
    showToast(`已发送 ${count} 条备注到「${targetLabel}」`)
  } catch (err) {
    console.error('[dracula-preview] Sending notes failed:', err)
    showToast(`发送失败：${err instanceof Error ? err.message : String(err)}`, { isError: true })
  } finally {
    isSendingNotes = false
    refreshNotesUI()
  }
}

/**
 * Determines whether an `<img src>` points to a local relative, absolute, or `file://` image
 * that must be resolved through the trusted worker instead of the isolated frame origin.
 *
 * @param {string} rawSrc - Raw `src` attribute from rendered Markdown.
 * @returns {boolean} True when the image should be hydrated by the worker.
 */
function isLocalImageSrc(rawSrc) {
  const trimmed = String(rawSrc || '').trim()
  if (!trimmed) return false
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('file://')) return true
  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('javascript:') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('#')
  ) {
    return false
  }
  return true
}

/**
 * Stashes local `<img>` sources before DOM mount so the isolated frame does not fire spurious 404 requests
 * against the plugin bundle origin while the worker resolves the real local image paths.
 *
 * @param {HTMLElement} root - Detached wrapper container before mounting.
 * @returns {Array<{ img: HTMLImageElement, rawSrc: string }>} Deferred local image targets.
 */
function prepareLocalImageTargets(root) {
  const targets = []
  for (const img of Array.from(root.querySelectorAll('img'))) {
    const rawSrc = (img.getAttribute('src') || '').trim()
    if (!isLocalImageSrc(rawSrc)) continue
    img.dataset.localSrc = rawSrc
    img.removeAttribute('src')
    targets.push({ img, rawSrc })
  }
  return targets
}

/**
 * Invokes a worker RPC with bounded automatic retry when Orca returns a `rate_limited` error.
 *
 * @param {{ request: (name: string, input?: unknown) => Promise<any> }} pluginBridge - Orca frame plugin bridge.
 * @param {string} method - Worker RPC method name.
 * @param {unknown} payload - Request input payload.
 * @returns {Promise<any>} Resolved worker response.
 */
async function requestWorkerWithRateLimitRetry(pluginBridge, method, payload) {
  for (let attempt = 0; attempt <= IMAGE_RPC_MAX_RETRIES; attempt++) {
    try {
      return await pluginBridge.request(method, payload)
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : ''
      const msg = err instanceof Error ? err.message : String(err)
      const isRateLimited =
        code === 'rate_limited' || /too many panel requests|请求过多/i.test(msg)
      if (!isRateLimited || attempt >= IMAGE_RPC_MAX_RETRIES) {
        throw err
      }
      const retryAfterMs =
        err && typeof err === 'object' && typeof err.retryAfterMs === 'number' && err.retryAfterMs > 0
          ? Math.min(err.retryAfterMs, 5000)
          : IMAGE_RPC_FALLBACK_RETRY_MS * (attempt + 1)
      await new Promise((resolve) => setTimeout(resolve, retryAfterMs))
    }
  }
  return null
}

/**
 * Fetches one local image from the plugin worker (single inline RPC for images <= ~540 KiB,
 * chunked fallback for larger images) and returns a data URL.
 *
 * @param {{
 *   pluginBridge: { request: (name: string, input?: unknown) => Promise<any> },
 *   docKey: string,
 *   rawSrc: string,
 *   relativeSrcList: string[],
 *   docPrefix: string,
 *   docLength: number
 * }} params - Worker resolution payload.
 * @returns {Promise<string | null>} Data URL string or null if not found.
 */
async function fetchLocalImageDataUrl({
  pluginBridge,
  docKey,
  rawSrc,
  relativeSrcList,
  docPrefix,
  docLength
}) {
  let imageId = null
  let needsCleanup = false
  try {
    const res = await requestWorkerWithRateLimitRetry(pluginBridge, WORKER_METHODS.imageResolve, {
      docKey,
      rawSrc,
      relativeSrcList,
      docPrefix,
      docLength
    })
    if (!res?.found || !res.mimeType) {
      return null
    }
    if (typeof res.inlineBase64 === 'string' && res.inlineBase64.length > 0) {
      return `data:${res.mimeType};base64,${res.inlineBase64}`
    }
    if (!res.imageId) {
      return null
    }
    imageId = res.imageId
    needsCleanup = true
    const totalChunks = Number(res.totalChunks ?? 0)
    if (!Number.isInteger(totalChunks) || totalChunks <= 0) {
      return null
    }
    const parts = []
    for (let index = 0; index < totalChunks; index++) {
      const chunkRes = await requestWorkerWithRateLimitRetry(pluginBridge, WORKER_METHODS.imageReadChunk, {
        imageId,
        index
      })
      parts.push(chunkRes?.chunk ?? '')
    }
    needsCleanup = false
    return `data:${res.mimeType};base64,${parts.join('')}`
  } catch (err) {
    console.warn('[dracula-preview] Failed to resolve local image:', rawSrc, err)
    return null
  } finally {
    if (needsCleanup && imageId) {
      void pluginBridge.request(WORKER_METHODS.imageCleanup, { imageId }).catch(() => undefined)
    }
  }
}

/**
 * Hydrates all deferred local `<img>` elements via the trusted worker with bounded concurrency,
 * deduplicating repeated `src` values and re-aligning margin note cards once images paint.
 *
 * @param {Array<{ img: HTMLImageElement, rawSrc: string }>} targets - Deferred local image nodes.
 * @param {{ seq: number, docKey: string, markdownText: string }} context - Active render context.
 */
async function hydrateLocalImages(targets, { seq, docKey, markdownText }) {
  if (!targets.length) return
  const pluginBridge = window.orca?.plugin
  if (!pluginBridge?.request) {
    for (const { img, rawSrc } of targets) {
      img.setAttribute('src', rawSrc)
    }
    return
  }

  const normalizedDoc = (markdownText || '').replaceAll('\r\n', '\n')
  const docPrefix = normalizedDoc.slice(0, DOC_PREFIX_FINGERPRINT_LEN)
  const docLength = normalizedDoc.length
  const relativeSrcList = Array.from(
    new Set(
      targets
        .map((item) => item.rawSrc)
        .filter((src) => !src.startsWith('/') && !src.startsWith('~/') && !src.toLowerCase().startsWith('file://'))
    )
  )

  const grouped = new Map()
  for (const { img, rawSrc } of targets) {
    const bucket = grouped.get(rawSrc) || []
    bucket.push(img)
    grouped.set(rawSrc, bucket)
  }

  const uniqueSrcs = Array.from(grouped.keys())
  let cursor = 0
  let loadedAny = false

  const runWorkerSlot = async () => {
    while (cursor < uniqueSrcs.length) {
      if (seq !== renderSeq) return
      const currentSrc = uniqueSrcs[cursor++]
      const dataUrl = await fetchLocalImageDataUrl({
        pluginBridge,
        docKey,
        rawSrc: currentSrc,
        relativeSrcList,
        docPrefix,
        docLength
      })
      if (seq !== renderSeq) return
      const imgs = grouped.get(currentSrc) || []
      for (const img of imgs) {
        if (dataUrl) {
          img.addEventListener('load', () => scheduleMarginLayout(), { once: true })
          img.src = dataUrl
          loadedAny = true
        } else {
          img.setAttribute('src', currentSrc)
        }
      }
    }
  }

  const slotCount = Math.min(IMAGE_HYDRATE_CONCURRENCY, uniqueSrcs.length)
  await Promise.all(Array.from({ length: slotCount }, () => runWorkerSlot()))
  if (loadedAny && seq === renderSeq) {
    scheduleMarginLayout()
  }
}

let renderSeq = 0

async function renderMarkdown(markdownText) {
  const seq = ++renderSeq
  latestMarkdownText = markdownText || ''
  const { raw: frontmatterRaw, body } = extractFrontmatter(latestMarkdownText)
  latestFrontmatterEntries =
    frontmatterRaw !== null && frontmatterRaw.trim().length > 0
      ? parseFrontmatterEntries(frontmatterRaw)
      : null
  const html = marked.parse(body)
  const wrapper = document.createElement('div')
  wrapper.innerHTML = typeof html === 'string' ? html : ''
  sanitizeTree(wrapper)
  const localImageTargets = prepareLocalImageTargets(wrapper)

  if (frontmatterRaw !== null && frontmatterRaw.trim().length > 0) {
    wrapper.prepend(buildFrontmatterCard(frontmatterRaw))
  }

  // Assign stable slug IDs to headings so #anchor links jump smoothly
  const seenIds = new Map()
  for (const heading of wrapper.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const rawId = (heading.textContent || '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
    if (!rawId) continue
    const count = seenIds.get(rawId) || 0
    seenIds.set(rawId, count + 1)
    heading.id = count === 0 ? rawId : `${rawId}-${count}`
  }

  // Highlight normal code blocks & identify mermaid blocks
  const mermaidBlocks = []
  for (const codeEl of wrapper.querySelectorAll('pre > code')) {
    const langMatch = /language-([A-Za-z0-9_+-]+)/.exec(codeEl.className || '')
    const lang = langMatch ? langMatch[1].toLowerCase() : ''
    const raw = codeEl.textContent ?? ''
    if (lang === 'mermaid') {
      const container = document.createElement('div')
      container.className = 'mermaid'
      container.dataset.source = raw
      codeEl.parentElement?.replaceWith(container)
      mermaidBlocks.push(container)
    } else {
      codeEl.innerHTML = highlightCode(raw, lang)
    }
  }

  attachCopyButtons(wrapper)

  if (seq !== renderSeq || !contentEl) return
  contentEl.replaceChildren(...wrapper.childNodes)
  decorateAnnotatableBlocks(contentEl)

  const docTitle = getDerivedDocumentTitle()
  const nextDocKey = computeDocumentStorageKey({ title: docTitle, markdownText: latestMarkdownText })

  if (nextDocKey !== activeDocumentKey) {
    activeDocumentKey = nextDocKey
    currentNotes = []
    notesVisible = false
    editingNoteId = null
    refreshNotesUI()
    void loadNotesState(nextDocKey)
  } else {
    refreshNotesUI()
  }

  // Render Mermaid diagrams and hydrate local disk images asynchronously
  const localImagesPromise = hydrateLocalImages(localImageTargets, {
    seq,
    docKey: nextDocKey,
    markdownText: latestMarkdownText
  })

  if (mermaidApi && mermaidBlocks.length > 0) {
    for (let i = 0; i < mermaidBlocks.length; i++) {
      if (seq !== renderSeq) return
      const block = mermaidBlocks[i]
      const source = block.dataset.source || ''
      try {
        const { svg } = await mermaidApi.render(`mermaid-${seq}-${i}`, source)
        if (seq !== renderSeq) return
        block.innerHTML = svg
      } catch (err) {
        if (seq !== renderSeq) return
        const msg = document.createElement('div')
        msg.className = 'mermaid-error'
        msg.textContent = `Mermaid render error: ${err instanceof Error ? err.message : String(err)}`
        const fallbackPre = document.createElement('pre')
        const fallbackCode = document.createElement('code')
        fallbackCode.textContent = source
        fallbackPre.appendChild(fallbackCode)
        block.replaceChildren(msg, fallbackPre)
      }
    }
    scheduleMarginLayout()
  }

  await localImagesPromise
}

// Intercept clicks inside preview body: note highlights jump to Notes Rail; links open safely
contentEl?.addEventListener('click', (event) => {
  const mark = event.target instanceof Element ? event.target.closest('mark.md-note-highlight') : null
  if (mark && mark instanceof HTMLElement && mark.dataset.noteId) {
    event.preventDefault()
    focusNoteCard(mark.dataset.noteId)
    return
  }

  const target = event.target instanceof Element ? event.target.closest('a') : null
  if (!target) return
  const href = target.getAttribute('href') || ''
  if (!href) return
  if (href.startsWith('#')) {
    event.preventDefault()
    const anchor = document.getElementById(href.slice(1))
    anchor?.scrollIntoView({ behavior: 'smooth' })
    return
  }
  if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
    event.preventDefault()
    window.orca?.shell?.openExternal(href)
  }
})

/**
 * Loads the bundled preview stylesheet text once for standalone HTML and vector PDF export.
 *
 * @returns {Promise<string>} Stylesheet text.
 */
async function loadPreviewCssText() {
  if (cachedCssText !== null) {
    return cachedCssText
  }
  try {
    const response = await fetch(PREVIEW_CSS_PATH)
    if (response.ok) {
      cachedCssText = await response.text()
      return cachedCssText
    }
  } catch {
    // Fall back to reading already-loaded stylesheet rules below.
  }
  const rules = []
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        rules.push(rule.cssText)
      }
    } catch {
      // Ignore unreadable stylesheets.
    }
  }
  cachedCssText = rules.join('\n')
  return cachedCssText
}

/**
 * Temporarily updates a toolbar button label to show export feedback.
 *
 * @param {HTMLButtonElement | null} button - Target button element.
 * @param {string} label - Temporary status label.
 * @param {string} defaultLabel - Original button label to restore.
 */
function flashButtonLabel(button, label, defaultLabel) {
  if (!button) return
  button.textContent = label
  setTimeout(() => {
    button.textContent = defaultLabel
  }, BUTTON_FEEDBACK_MS)
}

/**
 * Saves binary or text export data using Orca's native desktop save dialog,
 * falling back to browser download when running outside Orca desktop.
 *
 * @param {{ suggestedName: string, mimeType: string, data: string | Uint8Array | ArrayBuffer }} params - Export file payload.
 * @returns {Promise<'saved' | 'cancelled'>} Save outcome.
 */
async function saveExportFile({ suggestedName, mimeType, data }) {
  if (window.orca?.files?.saveAs) {
    const result = await window.orca.files.saveAs({
      suggestedName,
      mimeType,
      data
    })
    return result.status
  }

  const blob = new Blob([data], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = suggestedName
  link.click()
  URL.revokeObjectURL(url)
  return 'saved'
}

/**
 * Creates a clean cloned DOM subtree of the preview with interactive buttons and note highlights stripped.
 *
 * @returns {HTMLElement} Detached cloned `.markdown-root` node ready for clean export.
 */
function cloneCleanPreviewContent() {
  const cloned = contentEl.cloneNode(true)
  for (const selector of EXPORT_STRIP_SELECTORS) {
    for (const el of cloned.querySelectorAll(selector)) {
      el.remove()
    }
  }
  for (const mark of Array.from(cloned.querySelectorAll('mark.md-note-highlight'))) {
    const parent = mark.parentNode
    if (!parent) continue
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark)
    }
    mark.remove()
  }
  for (const el of Array.from(cloned.querySelectorAll('.md-note-block-highlight, .md-note-block'))) {
    el.classList.remove('md-note-block-highlight', 'md-note-block', 'is-pulse')
    delete el.dataset.noteBlockIdx
    delete el.dataset.noteHighlightIds
  }
  return cloned
}

/**
 * Builds the complete self-contained HTML string and derived metadata for the active preview.
 *
 * @param {string} extension - Target file extension (`.pdf` or `.html`).
 * @returns {Promise<{ standaloneHtml: string, suggestedName: string }>} Rendered standalone HTML and suggested filename.
 */
async function buildExportDocumentPayload(extension) {
  await activeRenderPromise
  const cloned = cloneCleanPreviewContent()
  const firstHeadingText = contentEl.querySelector('h1')?.textContent?.trim() ?? null
  const title = deriveExportTitle({
    frontmatterEntries: latestFrontmatterEntries,
    headingText: firstHeadingText
  })
  const suggestedName = deriveExportFilename({
    frontmatterEntries: latestFrontmatterEntries,
    headingText: firstHeadingText,
    extension
  })
  const cssText = await loadPreviewCssText()
  const standaloneHtml = buildStandaloneHtml({
    title,
    bodyHtml: cloned.innerHTML,
    cssText
  })
  return { standaloneHtml, suggestedName }
}

/**
 * Sends standalone HTML to the plugin worker to render a real selectable-text vector PDF
 * via local headless Chromium, then opens Orca's native Save PDF dialog.
 */
async function handleExportPdf() {
  if (!exportPdfBtn || !contentEl) return
  const defaultLabel = 'Export PDF'

  if (pendingPdfSave) {
    const ready = pendingPdfSave
    pendingPdfSave = null
    exportPdfBtn.disabled = true
    try {
      const status = await saveExportFile({
        suggestedName: ready.suggestedName,
        mimeType: PDF_EXPORT_MIME_TYPE,
        data: ready.bytes
      })
      flashButtonLabel(exportPdfBtn, status === 'saved' ? 'Saved PDF' : 'Cancelled', defaultLabel)
    } catch (err) {
      console.error('[dracula-preview] Saving pending PDF failed:', err)
      flashButtonLabel(exportPdfBtn, 'Save failed', defaultLabel)
    } finally {
      exportPdfBtn.disabled = false
    }
    return
  }

  const pluginBridge = window.orca?.plugin
  if (!pluginBridge?.request) {
    flashButtonLabel(exportPdfBtn, 'Worker unavailable', defaultLabel)
    return
  }

  exportPdfBtn.disabled = true
  exportPdfBtn.textContent = 'Generating PDF...'

  let sessionId = null
  try {
    const { standaloneHtml, suggestedName } = await buildExportDocumentPayload(PDF_EXPORT_EXTENSION)

    const beginRes = await pluginBridge.request(WORKER_METHODS.pdfBegin, {})
    sessionId = beginRes?.sessionId
    if (!sessionId) {
      throw new Error('Failed to start PDF worker session')
    }

    const htmlChunks = splitStringChunks(standaloneHtml, DEFAULT_TRANSFER_CHUNK_CHARS)
    for (const chunk of htmlChunks) {
      await pluginBridge.request(WORKER_METHODS.pdfAppendHtml, { sessionId, chunk })
    }

    const renderRes = await pluginBridge.request(WORKER_METHODS.pdfRender, { sessionId })
    const totalChunks = Number(renderRes?.totalChunks ?? 0)
    if (!Number.isInteger(totalChunks) || totalChunks <= 0) {
      throw new Error('Worker returned empty PDF')
    }

    const base64Parts = []
    for (let index = 0; index < totalChunks; index++) {
      const chunkRes = await pluginBridge.request(WORKER_METHODS.pdfReadChunk, { sessionId, index })
      base64Parts.push(chunkRes?.chunk ?? '')
    }

    const pdfBytes = base64ToUint8Array(base64Parts.join(''))
    const canSaveImmediately =
      !window.orca?.files?.saveAs || navigator.userActivation?.isActive === true

    if (!canSaveImmediately) {
      pendingPdfSave = { suggestedName, bytes: pdfBytes }
      exportPdfBtn.textContent = 'Save PDF (Ready)'
      return
    }

    const status = await saveExportFile({
      suggestedName,
      mimeType: PDF_EXPORT_MIME_TYPE,
      data: pdfBytes
    })
    flashButtonLabel(exportPdfBtn, status === 'saved' ? 'Saved PDF' : 'Cancelled', defaultLabel)
  } catch (err) {
    console.error('[dracula-preview] Vector PDF export failed:', err)
    flashButtonLabel(exportPdfBtn, 'PDF failed', defaultLabel)
  } finally {
    if (sessionId) {
      void pluginBridge.request(WORKER_METHODS.pdfCleanup, { sessionId }).catch(() => undefined)
    }
    exportPdfBtn.disabled = false
  }
}

/**
 * Exports the rendered preview as a self-contained offline HTML file using Orca's native save dialog.
 */
async function handleExportHtml() {
  if (!exportHtmlBtn || !contentEl) return
  const defaultLabel = 'Export HTML'
  exportHtmlBtn.disabled = true
  exportHtmlBtn.textContent = 'Exporting...'

  try {
    const { standaloneHtml, suggestedName } = await buildExportDocumentPayload(HTML_EXPORT_EXTENSION)
    const status = await saveExportFile({
      suggestedName,
      mimeType: HTML_EXPORT_MIME_TYPE,
      data: standaloneHtml
    })
    flashButtonLabel(exportHtmlBtn, status === 'saved' ? 'Saved' : 'Cancelled', defaultLabel)
  } catch {
    flashButtonLabel(exportHtmlBtn, 'Failed', defaultLabel)
  } finally {
    exportHtmlBtn.disabled = false
  }
}

// Toolbar & Notes UI event bindings
toggleNotesBtn?.addEventListener('click', (event) => {
  event.stopPropagation()
  if (sendMenuOpen) closeSendMenu()
  if (currentNotes.length === 0) {
    showToast('暂无备注：划选文字点击「+ 添加备注」或悬停段落左侧点击「+」')
    return
  }
  notesVisible = !notesVisible
  refreshNotesUI()
})

sendNotesBtn?.addEventListener('click', (event) => {
  event.stopPropagation()
  void toggleSendMenu()
})

window.addEventListener('resize', () => {
  if (notesVisible && currentNotes.length > 0) {
    scheduleMarginLayout()
  }
})

selectionTriggerBtn?.addEventListener('mousedown', (event) => {
  // Prevent mousedown from collapsing the active text selection before click runs.
  event.preventDefault()
})

selectionTriggerBtn?.addEventListener('click', (event) => {
  event.preventDefault()
  event.stopPropagation()
  const rect = selectionTriggerBtn.getBoundingClientRect()
  const rawIdx = selectionTriggerBtn.dataset.blockIdx
  openNoteComposer({
    blockIdx: rawIdx ? Number(rawIdx) : null,
    selectedText: selectionTriggerBtn.dataset.selectedText || '',
    excerpt: selectionTriggerBtn.dataset.excerpt || '',
    anchorRect: rect
  })
})

cancelNoteBtn?.addEventListener('click', () => {
  closeNoteComposer()
})

saveNoteBtn?.addEventListener('click', () => {
  commitComposerNote()
})

noteComposerInput?.addEventListener('input', () => {
  autoResizeComposerInput()
})

noteComposerInput?.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    commitComposerNote()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    closeNoteComposer()
  }
})

document.addEventListener('mouseup', () => {
  setTimeout(updateSelectionTrigger, 0)
})

document.addEventListener('keyup', (event) => {
  if (event.key === 'Escape') {
    closeSendMenu()
    closeNoteComposer()
    hideSelectionTrigger()
  }
})

document.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof Element)) return

  if (sendMenuOpen && !target.closest('.send-notes-wrap')) {
    closeSendMenu()
  }
  if (
    noteComposerEl &&
    !noteComposerEl.hidden &&
    !target.closest('#note-composer') &&
    !target.closest('#selection-note-trigger') &&
    !target.closest('.md-block-note-btn')
  ) {
    closeNoteComposer()
  }
})

exportPdfBtn?.addEventListener('click', () => {
  void handleExportPdf()
})

exportHtmlBtn?.addEventListener('click', () => {
  void handleExportHtml()
})

/**
 * Applies Orca's current editor zoom scale proportionally across `.preview-body`
 * (scaling text, images, Mermaid diagrams, and reading column width together)
 * and re-aligns floating right-margin review note cards.
 *
 * @param {{ fontSize?: number } | null | undefined} typography - Typography snapshot from Orca host.
 */
function applyEditorTypography(typography) {
  const rawSize = typography?.fontSize
  if (typeof rawSize !== 'number' || !Number.isFinite(rawSize)) return
  const rawScale = rawSize / BASE_EDITOR_FONT_SIZE_PX
  const clamped = Math.min(PREVIEW_ZOOM_MAX, Math.max(PREVIEW_ZOOM_MIN, rawScale))
  activePreviewZoom = Math.round(clamped * 1000) / 1000
  document.documentElement.style.setProperty(PREVIEW_ZOOM_CSS_VAR, String(activePreviewZoom))
  if (notesVisible && currentNotes.length > 0) {
    scheduleMarginLayout()
  }
}

/**
 * Syncs initial editor zoom/typography from Orca and subscribes to live zoom updates.
 * Gracefully degrades to the CSS default (`14.5px`) on older Orca hosts without `editor.readTypography`.
 */
function initEditorTypographySync() {
  const orcaApi = window.orca
  if (!orcaApi) return

  const hostApi = orcaApi.host
  const canReadTypography =
    typeof hostApi?.call === 'function' &&
    (typeof hostApi.has !== 'function' || hostApi.has(EDITOR_TYPOGRAPHY_METHOD))

  if (canReadTypography) {
    void hostApi
      .call(EDITOR_TYPOGRAPHY_METHOD)
      .then((typography) => applyEditorTypography(typography))
      .catch(() => undefined)
  }

  if (typeof orcaApi.on === 'function') {
    try {
      orcaApi.on(EDITOR_TYPOGRAPHY_EVENT, (typography) => {
        applyEditorTypography(typography)
      })
    } catch {
      // Ignore on Orca versions predating `editor.typography.changed`.
    }
  }
}

initEditorTypographySync()

// Connect to Orca's custom editor document channel
const docApi = window.orca?.document
if (docApi) {
  docApi.onDidChange((doc) => {
    pendingPdfSave = null
    if (exportPdfBtn && exportPdfBtn.textContent === 'Save PDF (Ready)') {
      exportPdfBtn.textContent = 'Export PDF'
    }
    const text = doc.content.kind === 'text' ? doc.content.text : ''
    activeRenderPromise = renderMarkdown(text)
  })
} else {
  activeRenderPromise = renderMarkdown('# Dracula Markdown Preview\n\nWaiting for Orca document...')
}
