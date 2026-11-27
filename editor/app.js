import { marked } from './vendor/marked.esm.js'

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

let renderSeq = 0

async function renderMarkdown(markdownText) {
  const seq = ++renderSeq
  const html = marked.parse(markdownText || '')
  const wrapper = document.createElement('div')
  wrapper.innerHTML = typeof html === 'string' ? html : ''
  sanitizeTree(wrapper)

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
