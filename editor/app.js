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

/** Header label displayed on the collapsible frontmatter properties card. */
const FRONTMATTER_TITLE = 'Frontmatter'

/** Empty placeholder shown when a frontmatter key has no assigned value. */
const FRONTMATTER_EMPTY_VALUE = '—'

/** Relative path to the preview stylesheet bundled alongside the editor HTML. */
const PREVIEW_CSS_PATH = './dracula-markdown.css'

/** Duration in milliseconds to display transient button status feedback. */
const BUTTON_FEEDBACK_MS = 2000

/** DOM selectors stripped from exported artifacts because they are interactive preview chrome. */
const EXPORT_STRIP_SELECTORS = ['.code-copy-btn', '.preview-toolbar']

/** Worker RPC method names matching `worker/main.ts`. */
const PDF_WORKER_METHODS = {
  begin: 'pdf.begin',
  appendHtml: 'pdf.appendHtml',
  render: 'pdf.render',
  readChunk: 'pdf.readChunk',
  cleanup: 'pdf.cleanup'
}

const contentEl = document.getElementById('content')
const exportPdfBtn = document.getElementById('btn-export-pdf')
const exportHtmlBtn = document.getElementById('btn-export-html')

let cachedCssText = null
let latestFrontmatterEntries = null
let activeRenderPromise = Promise.resolve()
let pendingPdfSave = null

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
    } else if (KEYWORDS.has(token) || KEYWORDS.has(token.toUpperCase()) && normalized === 'sql') {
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
 * Falls back to a raw monospace block when the YAML uses complex nested structures.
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

let renderSeq = 0

async function renderMarkdown(markdownText) {
  const seq = ++renderSeq
  const { raw: frontmatterRaw, body } = extractFrontmatter(markdownText || '')
  latestFrontmatterEntries =
    frontmatterRaw !== null && frontmatterRaw.trim().length > 0
      ? parseFrontmatterEntries(frontmatterRaw)
      : null
  const html = marked.parse(body)
  const wrapper = document.createElement('div')
  wrapper.innerHTML = typeof html === 'string' ? html : ''
  sanitizeTree(wrapper)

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

  // Render Mermaid diagrams asynchronously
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
  }
}

// Intercept link clicks: anchor jumps stay in-page, external links go via Orca shell
contentEl?.addEventListener('click', (event) => {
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
 * Loads the bundled preview stylesheet text once for standalone HTML export.
 * Falls back to serializing loaded `document.styleSheets` if fetch is unavailable.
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
 * Creates a clean cloned DOM subtree of the preview with interactive buttons removed.
 *
 * @returns {HTMLElement} Detached cloned `.markdown-root` node.
 */
function cloneCleanPreviewContent() {
  const cloned = contentEl.cloneNode(true)
  for (const selector of EXPORT_STRIP_SELECTORS) {
    for (const el of cloned.querySelectorAll(selector)) {
      el.remove()
    }
  }
  return cloned
}

/**
 * Builds the complete self-contained HTML string and derived metadata for the active preview.
 * Shared by both vector PDF export and standalone HTML export.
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

  // If a prior render finished after browser userActivation expired, save it immediately on this click.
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

    const beginRes = await pluginBridge.request(PDF_WORKER_METHODS.begin, {})
    sessionId = beginRes?.sessionId
    if (!sessionId) {
      throw new Error('Failed to start PDF worker session')
    }

    const htmlChunks = splitStringChunks(standaloneHtml, DEFAULT_TRANSFER_CHUNK_CHARS)
    for (const chunk of htmlChunks) {
      await pluginBridge.request(PDF_WORKER_METHODS.appendHtml, { sessionId, chunk })
    }

    const renderRes = await pluginBridge.request(PDF_WORKER_METHODS.render, { sessionId })
    const totalChunks = Number(renderRes?.totalChunks ?? 0)
    if (!Number.isInteger(totalChunks) || totalChunks <= 0) {
      throw new Error('Worker returned empty PDF')
    }

    const base64Parts = []
    for (let index = 0; index < totalChunks; index++) {
      const chunkRes = await pluginBridge.request(PDF_WORKER_METHODS.readChunk, { sessionId, index })
      base64Parts.push(chunkRes?.chunk ?? '')
    }

    const pdfBytes = base64ToUint8Array(base64Parts.join(''))

    // Orca's files.saveAs checks transient userActivation; if Chrome took >5s, prompt one click to save.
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
      void pluginBridge.request(PDF_WORKER_METHODS.cleanup, { sessionId }).catch(() => undefined)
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

exportPdfBtn?.addEventListener('click', () => {
  void handleExportPdf()
})

exportHtmlBtn?.addEventListener('click', () => {
  void handleExportHtml()
})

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
