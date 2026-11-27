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
- Isolated sandboxed preview for `.md` and `.markdown` files — 100% offline with bundled `marked` and `mermaid`.
- Colored heading hierarchy:
  - `H1`: `#e06c75` · `H2`: `#e5c07b` · `H3`: `#61afef` · `H4`: `#98c379` · `H5`: `#c678dd`
- Styled bold text, inline code, fenced code blocks with syntax highlighting & one-click copy, blockquotes, GFM tables, task lists, anchor links, and Mermaid diagrams.

## Project Structure

```text
orca-dracula-plus/
├── orca-plugin.json              # Plugin manifest (theme + customEditor)
├── themes/
│   └── dracula-plus.json         # App theme & editor syntax colors
└── editor/
    ├── index.html                # Custom preview entry
    ├── app.js                    # Markdown & Mermaid renderer
    ├── dracula-markdown.css      # Preview stylesheet (customizable)
    └── vendor/
        ├── marked.esm.js
        └── mermaid.min.js
```

## Installation

> Because this plugin includes a `customEditors` view (`sandboxed-ui`), Orca requires a one-time `--approve <fingerprint>` confirmation on first install.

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
orca plugin update local.orca-dracula-plus
```

## License

[MIT](./LICENSE)
