import { marked } from './vendor/marked.esm.js'
import { extractFrontmatter, parseFrontmatterEntries } from './frontmatter.js'

/** Header label displayed on the collapsible frontmatter properties card. */
const FRONTMATTER_TITLE = 'Frontmatter'

/** Empty placeholder shown when a frontmatter key has no assigned value. */
const FRONTMATTER_EMPTY_VALUE = '—'

const contentEl = document.getElementById('content')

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

// Connect to Orca's custom editor document channel
const docApi = window.orca?.document
if (docApi) {
  docApi.onDidChange((doc) => {
    const text = doc.content.kind === 'text' ? doc.content.text : ''
    void renderMarkdown(text)
  })
} else {
  void renderMarkdown('# Dracula Markdown Preview\n\nWaiting for Orca document...')
}
