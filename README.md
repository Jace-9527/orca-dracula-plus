# Orca Dracula Plus

基于 Orca 官方 **Dracula** 主题增强的二合一插件，同时提供：

1. **应用与编辑器主题（`Dracula Plus`）**
   - 保留 Orca 官方 Dracula 的明亮度与整体配色（`#282a36` 画布、`#f8f8f2` 正文、`#bd93f9` 主色）
   - 为 **Chat 对话框中的 Markdown** 增强着色：橙色粗体（`#d19a66`）、绿色行内代码（`#98c379` / `#343746`）、深灰代码块（`#21222c`）、蓝色链接（`#61afef`）
   - 为 **Markdown 源码模式** 增强标题、粗体、斜体、行内代码、链接和引用的语法高亮

2. **自定义 Markdown 预览视图（`Dracula Preview`）**
   - 为 `.md` / `.markdown` 文件提供独立的沙箱预览视图（完全离线，内置 `marked` 与 `mermaid`）
   - 支持 `h1`–`h4` 分级彩色标题、橙色粗体、绿色行内代码、代码块高亮与一键复制、表格、引用块、Mermaid 图表与锚点跳转

## 目录结构

```text
orca-dracula-plus/
├── orca-plugin.json              # 插件清单（同时声明 theme 与 customEditor）
├── themes/
│   └── dracula-plus.json         # App Theme + 编辑器语法配色
└── editor/
    ├── index.html                # 自定义预览入口
    ├── app.js                    # Markdown / Mermaid 渲染逻辑
    ├── dracula-markdown.css      # 预览样式（可直接修改）
    └── vendor/
        ├── marked.esm.js
        └── mermaid.min.js
```

## 安装

> 包含 `customEditors`（`sandboxed-ui`），首次安装需要按 Orca 提示使用 `--approve <fingerprint>` 确认指纹。

### 从本地目录安装

```bash
/Applications/Orca.app/Contents/Resources/bin/orca plugin install /Users/trustasia/code/jace/orca-dracula-plus
```

### 从 GitHub 安装

```bash
/Applications/Orca.app/Contents/Resources/bin/orca plugin install Jace-9527/orca-dracula-plus
```

按命令行输出的 `--approve <fingerprint>` 再执行一次即可完成安装。

## 使用方法

1. **启用主题**：打开 Orca **Settings → Appearance**，将深色主题（及代码编辑器主题）选择为 **Dracula Plus**。
   - 若 Chat 设置中勾选了 **Match terminal theme**，请关闭以显示自定义 Chat Markdown 配色。
2. **使用 Markdown 预览**：打开任意 `.md` 文件，在编辑器顶部视图切换栏选择 **Dracula Preview**。

## 修改样式与更新

- 修改 Chat / 整体主题色：编辑 `themes/dracula-plus.json`
- 修改 `.md` 预览样式：编辑 `editor/dracula-markdown.css`

修改后校验并刷新安装：

```bash
/Applications/Orca.app/Contents/Resources/bin/orca plugin validate /Users/trustasia/code/jace/orca-dracula-plus
/Applications/Orca.app/Contents/Resources/bin/orca plugin check /Users/trustasia/code/jace/orca-dracula-plus
/Applications/Orca.app/Contents/Resources/bin/orca plugin update local.orca-dracula-plus
```
