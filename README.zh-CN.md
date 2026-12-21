# Orca Dracula Plus

[English](./README.md) | **简体中文**

基于 Orca 官方 **Dracula** 主题增强的二合一插件，同时提供应用/编辑器主题与自定义 Markdown 预览视图。

## 效果预览

### Chat 对话区（`Dracula Plus`）

![Chat 对话区效果图](./images/chat-preview.png)

### Markdown 文档预览（`Dracula Preview`）

![Markdown 预览效果图](./images/markdown-preview.jpg)

## 功能特性

### 1. 应用与编辑器主题（`Dracula Plus` 与实时亮度调节）
- **内置两套预设主题**：
  - **Dracula Plus**：亮度更柔和的 Dracula 暗色配色（`#373a49` 画布、`#f8f8f2` 正文、`#caa6fc` 主色），长时间阅读更舒适。
  - **Dracula Plus Charcoal**：仿 GitLab 风格的暖中灰主题（`#4a4b4f` 画布、`#505255` 侧栏、`#f6f5ef` 正文）。
- **设置页实时调亮度**（**Settings → Plugins → Dracula Plus**）：
  - 支持在 **GitLab 暖中灰** 与 **Dracula 蓝灰** 两种基调间切换，并自由调节 **界面亮度（0 - 100）**（`0` 为经典深色 Dracula，`50` 为柔和中深灰，`85` 接近 GitLab 中灰，`100` 为最亮暖灰），内置 WCAG ≥ 4.5:1 对比度自动保底。
- 增强 **Chat 对话框中的 Markdown 配色**：
  - 暖橙色粗体、绿色行内代码与柔和深色底块、独立代码块底色与天蓝色链接（随背景亮度自动提升可读性）。
- 增强 **Markdown 源码模式**下标题、粗体、斜体、行内代码、链接与引用的语法高亮。

### 2. 自定义 Markdown 预览视图（`Dracula Preview`）
- 为 `.md` / `.markdown` 文件提供独立预览视图，内置 `marked` 与 `mermaid`，完全离线渲染，背景色自动同步当前 Orca 主题亮度。
- 分级彩色标题：
  - `H1`：`#e06c75` · `H2`：`#e5c07b` · `H3`：`#61afef` · `H4`：`#98c379` · `H5`：`#c678dd`
- 支持将顶部 YAML Frontmatter 渲染为可折叠属性卡片。
- 支持通过插件 worker 自动解析并加载本地相对路径、绝对路径与 `file://` 图片（导出 HTML / PDF 时同步内嵌）。
- 支持橙色粗体、绿色行内代码、代码块高亮与一键复制、引用块、GFM 表格、任务列表、页内锚点跳转以及 Mermaid 图表渲染。
- 内置 **备注批注与一键发送给代理**：
  - 支持划词（兼容跨粗体/行内代码选区）或悬停段落左侧 `+` 添加备注，并在正文中以暖琥珀色高亮显示。
  - 点击吸顶工具栏中的 `💬 N` 展开/收起右侧逐行对齐的浮空评论卡片（收起或无备注时完全隐藏，不占右边空间）。
  - 点击紫色 **发送 N 条备注 ▾** 可直接将格式化后的备注发往当前工作区已有对话/终端，或一键拉起新代理（Antigravity、Claude、Codex 等），发送成功后自动清空已发备注。
- 内置吸顶导出工具栏：
  - **Export PDF**：调用本机无头 Chrome/Edge/Brave/Chromium 生成**文字可选中复制的矢量 A4 PDF**（完整保留深色 Dracula 背景、彩色字体与矢量 Mermaid，支持 `ORCA_PDF_CHROME_PATH` 自定义浏览器路径）。
  - **Export HTML**：导出内联样式和 Mermaid SVG 的单文件离线 HTML。

## 目录结构

```text
orca-dracula-plus/
├── orca-plugin.json              # 插件清单（themes + settings + customEditor + worker）
├── themes/
│   ├── dracula-plus.json         # 柔和版 Dracula 主题（亮度 50）
│   └── dracula-plus-charcoal.json # GitLab 暖中灰主题（亮度 85）
├── worker/
│   ├── main.ts                   # 实时亮度同步、本地图片解析、分片 HTML→PDF 与备注持久化/发送 worker
│   ├── local-images.ts           # 本地磁盘图片定位与内联/分片 base64 传输
│   ├── theme-generator.ts        # 带 WCAG 对比度保底的 0-100 亮度/基调主题生成器
│   ├── chrome-pdf.ts             # 本机无头 Chromium 矢量 PDF 渲染
│   └── orca-agents.ts            # Orca CLI 封装（拉取会话/代理与投递备注）
└── editor/
    ├── index.html                # 自定义预览入口与吸顶工具栏
    ├── app.js                    # Markdown、Mermaid、备注与导出控制逻辑
    ├── frontmatter.js            # YAML Frontmatter 解析器
    ├── notes.js                  # 行号反查、备注格式化与右侧卡片排布
    ├── export.js                 # 独立 HTML 与分片传输辅助函数
    ├── dracula-markdown.css      # 预览、右侧评论卡片与 @media print 样式表
    └── vendor/
        ├── marked.esm.js
        └── mermaid.min.js
```

## 安装方式

> 需要 **Orca >= 1.4.251**。因插件使用 `trusted-worker` 并申请了 `workspace:read`、`storage:own`、`settings:own` 与 `appearance:write` 能力（用于本机无头浏览器生成矢量 PDF、持久化草稿备注、向 Orca 代理发送备注及实时应用自定义亮度主题），首次安装需按 Orca 提示通过 `--approve <fingerprint>` 确认指纹。

### 从 GitHub 安装

```bash
orca plugin install Jace-9527/orca-dracula-plus
```

### 从本地目录安装

```bash
orca plugin install /path/to/orca-dracula-plus
```

按终端提示带上生成的 `--approve <fingerprint>` 重新执行一次即可完成安装。

## 使用方法

1. **启用主题与调节亮度**
   - 打开 Orca **Settings → Appearance（外观）**，将深色应用主题（以及代码编辑器主题）选择为 **Dracula Plus** 或 **Dracula Plus Charcoal**。
   - 如需自由微调明暗，打开 **Settings → Plugins → Dracula Plus**，在设置中选择 **主题基调**（`GitLab 暖中灰` / `Dracula 蓝灰`）并输入 **界面亮度 (0 - 100)**，开启自动应用后会实时生效。
   - 如果 Chat 外观设置中开启了 **Match terminal theme（跟随终端主题）**，请关闭该项以显示自定义 Chat Markdown 配色。
2. **使用 Markdown 预览**
   - 打开任意 `.md` 或 `.markdown` 文件，在编辑器顶部视图切换栏选择 **Dracula Preview** 即可。

## 自定义样式与更新

- 修改预设主题配色：编辑 `themes/dracula-plus.json` 或 `themes/dracula-plus-charcoal.json`
- 修改动态亮度曲线与色板：编辑 `worker/theme-generator.ts`
- 修改 `.md` 预览样式：编辑 `editor/dracula-markdown.css`

本地修改完成后校验并更新插件：

```bash
orca plugin validate /path/to/orca-dracula-plus
orca plugin check /path/to/orca-dracula-plus
orca plugin update local.dracula-plus
```

## 开源协议

[MIT](./LICENSE)
