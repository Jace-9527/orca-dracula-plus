# Orca Dracula Plus

**English** | [简体中文](./README.zh-CN.md)

An enhanced **Dracula** plugin for [Orca](https://orca.stably.ai/), combining an app/editor theme with a custom Markdown preview renderer.

## Preview

### Agent Chat (`Dracula Plus`)

![Agent Chat Preview](./images/chat-preview.png)

### Markdown Preview (`Dracula Preview`)

![Markdown Preview](./images/markdown-preview.jpg)

## Features

### 1. App & Editor Theme (`Dracula Plus`)
- Keeps Orca's official **Dracula** brightness and UI palette (`#282a36` canvas, `#f8f8f2` foreground, `#bd93f9` accent).
- Adds colored **Markdown in Agent Chat**:
  - Bold text: `#d19a66` (warm orange)
  - Inline code: `#98c379` on `#343746`
  - Code blocks: `#21222c` surface
  - Links: `#61afef`
- Enhances **Markdown Source Mode** syntax highlighting for headings, bold, italic, inline code, links, and blockquotes.

### 2. Custom Markdown Preview (`Dracula Preview`)
- Isolated preview for `.md` and `.markdown` files — 100% offline with bundled `marked` and `mermaid`.
- Colored heading hierarchy:
  - `H1`: `#e06c75` · `H2`: `#e5c07b` · `H3`: `#61afef` · `H4`: `#98c379` · `H5`: `#c678dd`
- Renders YAML Frontmatter as a collapsible properties card.
- Styled bold text, inline code, fenced code blocks with syntax highlighting & one-click copy, blockquotes, GFM tables, task lists, anchor links, and Mermaid diagrams.
- Built-in **Review Notes & Send to Agent**:
  - Select any text (even across bold/inline code) or hover a block's left `+` button to add notes with warm amber highlights.
  - Toggle `💬 N` in the sticky top bar to show line-aligned floating margin comment cards on the right (hidden with zero layout overhead when toggled off or empty).
  - Click **Send Notes** to deliver formatted Markdown review notes directly to an existing Orca chat/terminal session or launch a new agent (Antigravity, Claude, Codex, etc.), automatically clearing sent notes upon success.
- Built-in export actions in the top toolbar:
  - **Export PDF**: generates a selectable-text vector A4 PDF (dark Dracula theme + crisp Mermaid SVGs) using local headless Chrome/Edge/Brave/Chromium (`ORCA_PDF_CHROME_PATH` optional override).
  - **Export HTML**: saves a self-contained offline HTML file with inline CSS and rendered Mermaid diagrams.

## Project Structure

```text
orca-dracula-plus/
├── orca-plugin.json              # Plugin manifest (theme + customEditor + worker)
├── themes/
│   └── dracula-plus.json         # App theme & editor syntax colors
├── worker/
│   ├── main.ts                   # Chunked HTML-to-PDF & review-notes RPC worker
│   ├── chrome-pdf.ts             # Local headless Chromium vector PDF renderer
│   └── orca-agents.ts            # Orca CLI bridge for listing/sending notes to agents
└── editor/
    ├── index.html                # Custom preview entry & sticky toolbar
    ├── app.js                    # Markdown, Mermaid, review notes & export controller
    ├── frontmatter.js            # YAML frontmatter parser
    ├── notes.js                  # Line lookup, review-note formatting & margin layout
    ├── export.js                 # Standalone HTML & transfer helpers
    ├── dracula-markdown.css      # Preview, margin comments & @media print stylesheet
    └── vendor/
        ├── marked.esm.js
        └── mermaid.min.js
```

## Installation

> Because this plugin runs a `trusted-worker` with `workspace:read` and `storage:own` capabilities (for local headless Chromium vector PDF export, draft note persistence, and sending notes to Orca agents), Orca requires a one-time `--approve <fingerprint>` confirmation on first install.

### Install from GitHub

```bash
orca plugin install Jace-9527/orca-dracula-plus
```

### Install from a Local Folder

```bash
orca plugin install /path/to/orca-dracula-plus
```

Follow the CLI prompt and re-run with the printed `--approve <fingerprint>` to finish installation.

## Usage

1. **Enable the Theme**
   - Open Orca **Settings → Appearance** and select **Dracula Plus** for the dark app theme (and optionally the code editor theme).
   - If **Match terminal theme** is enabled in Chat appearance settings, turn it off so the custom chat Markdown colors take effect.
2. **Use the Markdown Preview**
   - Open any `.md` or `.markdown` file and choose **Dracula Preview** from the view switcher in the top toolbar.

## Customization

- **App / Chat / Source theme colors**: edit `themes/dracula-plus.json`
- **Markdown preview styles**: edit `editor/dracula-markdown.css`

Validate and update after making local edits:

```bash
orca plugin validate /path/to/orca-dracula-plus
orca plugin check /path/to/orca-dracula-plus
orca plugin update local.dracula-plus
```

## License

[MIT](./LICENSE)
