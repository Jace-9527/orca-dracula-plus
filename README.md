# Orca Dracula Plus

**English** | [简体中文](./README.zh-CN.md)

An enhanced **Dracula** plugin for [Orca](https://orca.stably.ai/), combining an app/editor theme with a custom Markdown preview renderer.

## Preview

### Agent Chat (`Dracula Plus`)

![Agent Chat Preview](./images/chat-preview.png)

### Markdown Preview (`Dracula Preview`)

![Markdown Preview](./images/markdown-preview.jpg)

## Features

### 1. App & Editor Themes (`Dracula Plus` & Live Brightness)
- **Built-in presets**:
  - **Dracula Plus**: softened Dracula dark palette (`#373a49` canvas, `#f8f8f2` foreground, `#caa6fc` accent) for more comfortable long-form reading.
  - **Dracula Plus Charcoal**: brighter GitLab-style warm medium gray (`#4a4b4f` canvas, `#505255` sidebar, `#f6f5ef` foreground).
- **Live Brightness & Tone Tuning** (`Settings → Plugins → Dracula Plus`):
  - Choose between **GitLab Warm Charcoal** and **Dracula Blue-Gray** tones and dial **Interface Brightness (`0–100`)** freely (`0` classic dark Dracula, `50` soft dark gray, `85` GitLab charcoal, `100` brightest dark gray) with automatic WCAG ≥ 4.5:1 text contrast protection.
- Adds colored **Markdown in Agent Chat**:
  - Warm orange bold text, green inline code on subtle dark pills, distinct code block surfaces, and sky-blue links (auto-brightened as background brightness increases).
- Enhances **Markdown Source Mode** syntax highlighting for headings, bold, italic, inline code, links, and blockquotes.

### 2. Custom Markdown Preview (`Dracula Preview`)
- Isolated preview for `.md` and `.markdown` files — 100% offline with bundled `marked` and `mermaid`, automatically inheriting the active Orca theme brightness.
- Colored heading hierarchy:
  - `H1`: `#e06c75` · `H2`: `#e5c07b` · `H3`: `#61afef` · `H4`: `#98c379` · `H5`: `#c678dd`
- Renders YAML Frontmatter as a collapsible properties card.
- Loads local relative, absolute, and `file://` images via the plugin worker (and embeds them automatically when exporting HTML/PDF).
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
├── orca-plugin.json              # Plugin manifest (themes + settings + customEditor + worker)
├── themes/
│   ├── dracula-plus.json         # Soft Dracula app & editor theme (brightness 50)
│   └── dracula-plus-charcoal.json # GitLab-style warm charcoal theme (brightness 85)
├── worker/
│   ├── main.ts                   # Live theme brightness, local images, HTML-to-PDF & review-notes RPC worker
│   ├── local-images.ts           # Local disk image resolver & chunked base64 transfer
│   ├── theme-generator.ts        # WCAG-safe 0-100 brightness & tone theme generator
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

> Requires **Orca >= 1.4.251**. Because this plugin runs a `trusted-worker` with `workspace:read`, `storage:own`, `settings:own`, and `appearance:write` capabilities (for local headless Chromium vector PDF export, draft note persistence, sending notes to Orca agents, and live brightness theme generation), Orca requires a one-time `--approve <fingerprint>` confirmation on first install.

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

1. **Enable the Theme & Adjust Brightness**
   - Open Orca **Settings → Appearance** and select **Dracula Plus** or **Dracula Plus Charcoal** for the dark app theme (and optionally the code editor theme).
   - To fine-tune brightness freely, open **Settings → Plugins → Dracula Plus**, choose a **Theme Tone** (`GitLab Warm Charcoal` or `Dracula Blue-Gray`), and adjust **Interface Brightness (0 - 100)**. With auto-apply enabled, Orca switches immediately to the live generated theme.
   - If **Match terminal theme** is enabled in Chat appearance settings, turn it off so the custom chat Markdown colors take effect.
2. **Use the Markdown Preview**
   - Open any `.md` or `.markdown` file and choose **Dracula Preview** from the view switcher in the top toolbar.

## Customization

- **Static theme presets**: edit `themes/dracula-plus.json` or `themes/dracula-plus-charcoal.json`
- **Live brightness curve & color tokens**: edit `worker/theme-generator.ts`
- **Markdown preview styles**: edit `editor/dracula-markdown.css`

Validate and update after making local edits:

```bash
orca plugin validate /path/to/orca-dracula-plus
orca plugin check /path/to/orca-dracula-plus
orca plugin update local.dracula-plus
```

## License

[MIT](./LICENSE)
