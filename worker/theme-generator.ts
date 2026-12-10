/** Supported background color tones for dynamic theme generation. */
export type ThemeTone = 'charcoal' | 'dracula'

/** Settings keys declared under `contributes.settings` in `orca-plugin.json`. */
export const THEME_SETTING_KEYS = {
  tone: 'themeTone',
  brightness: 'themeBrightness',
  autoApply: 'autoApplyBrightness'
} as const

/** Default plugin settings values (85% charcoal closely matches GitLab's warm medium gray). */
export const DEFAULT_THEME_SETTINGS = {
  tone: 'charcoal' as ThemeTone,
  brightness: 85,
  autoApply: true
} as const

/** Allowed brightness slider bounds (0 = classic dark Dracula, 100 = brightest comfortable dark gray). */
export const MIN_BRIGHTNESS = 0
export const MAX_BRIGHTNESS = 100

/** Minimum WCAG contrast ratio enforced for text tokens (slightly above Orca's 4.5:1 floor for safety). */
const TARGET_TEXT_CONTRAST = 4.6

/** Minimum contrast ratio required by Orca's Monaco validator against VS Dark green `#608b4e`. */
const MONACO_GREEN_HEX = '#608b4e'
const MONACO_MIN_CONTRAST = 3.05

/** Base accent seeds for classic dark (`brightness = 0`) and vivid bright dark (`brightness = 100`). */
const ACCENT_SEEDS_DARK = {
  bold: [209, 154, 102] as Rgb,       // #d19a66
  inlineCode: [152, 195, 121] as Rgb, // #98c379
  link: [97, 175, 239] as Rgb,        // #61afef
  primary: [189, 147, 249] as Rgb     // #bd93f9
} as const

const ACCENT_SEEDS_BRIGHT = {
  bold: [255, 204, 138] as Rgb,       // #ffcc8a (vivid warm orange, high contrast on medium gray)
  inlineCode: [172, 242, 142] as Rgb, // #acf28e (vivid bright green)
  link: [158, 216, 255] as Rgb,       // #9ed8ff (vivid bright blue)
  primary: [214, 184, 255] as Rgb     // #d6b8ff (vivid bright purple)
} as const

type Rgb = readonly [number, number, number]

interface ToneAnchorPalette {
  background: Rgb
  sidebar: Rgb
  card: Rgb
  accent: Rgb
  border: Rgb
  codeBlock: Rgb
  inlineCodeBg: Rgb
  foreground: Rgb
  mutedForeground: Rgb
}

/** Classic dark Dracula endpoint (`brightness = 0`). */
const CLASSIC_DRACULA_ANCHOR: ToneAnchorPalette = {
  background: [40, 42, 54],       // #282a36
  sidebar: [33, 34, 44],          // #21222c
  card: [52, 55, 70],             // #343746
  accent: [68, 71, 90],           // #44475a
  border: [68, 71, 90],           // #44475a
  codeBlock: [33, 34, 44],        // #21222c
  inlineCodeBg: [52, 55, 70],     // #343746
  foreground: [248, 248, 242],    // #f8f8f2
  mutedForeground: [165, 173, 206] // #a5adce
}

/** GitLab-inspired warm-neutral medium gray endpoint (`brightness = 85`, extrapolated cleanly to 100). */
const CHARCOAL_HIGH_ANCHOR: ToneAnchorPalette = {
  background: [80, 81, 83],       // ~#505153 (at 85% -> #494a4b)
  sidebar: [88, 90, 92],          // ~#585a5c (at 85% -> #515354)
  card: [93, 96, 97],             // ~#5d6061
  accent: [98, 101, 103],         // ~#626567 (at 85% -> #595c5d)
  border: [112, 115, 117],        // ~#707375
  codeBlock: [68, 69, 71],        // ~#444547 (gently sunken ~15% below background)
  inlineCodeBg: [93, 95, 97],     // ~#5d5f61 (gently raised ~8% above background like classic Dracula)
  foreground: [246, 244, 239],    // #f6f4ef
  mutedForeground: [218, 214, 206] // #dad6ce
}

/** Brighter cool blue-purple Dracula endpoint (`brightness = 100`). */
const DRACULA_HIGH_ANCHOR: ToneAnchorPalette = {
  background: [70, 73, 92],       // #46495c
  sidebar: [78, 82, 102],         // #4e5266
  card: [82, 86, 107],            // #52566b
  accent: [90, 95, 118],          // #5a5f76
  border: [106, 112, 138],        // #6a708a
  codeBlock: [60, 62, 79],        // #3c3e4f (gently sunken ~14% below background)
  inlineCodeBg: [84, 88, 110],    // #54586e (gently raised ~8% above background like classic Dracula)
  foreground: [248, 248, 242],    // #f8f8f2
  mutedForeground: [216, 222, 242] // #d8def2
}

/** Shared VS Code TextMate syntax rules matching Dracula Plus. */
const BASE_TOKEN_COLORS = [
  { name: 'Comments', scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#8c96b8', fontStyle: 'italic' } },
  { name: 'Variables', scope: ['variable', 'support.variable'], settings: { foreground: '#f8f8f2' } },
  { name: 'Constants', scope: ['constant', 'support.constant', 'variable.other.constant'], settings: { foreground: '#d0b0ff' } },
  { name: 'Numbers', scope: ['constant.numeric'], settings: { foreground: '#d0b0ff' } },
  { name: 'Keywords', scope: ['keyword', 'storage.type', 'storage.modifier', 'variable.language'], settings: { foreground: '#ff8ad0' } },
  { name: 'Operators', scope: ['keyword.operator'], settings: { foreground: '#ff8ad0' } },
  { name: 'Strings', scope: ['string', 'punctuation.definition.string'], settings: { foreground: '#f1fa8c' } },
  { name: 'Markdown inline code', scope: ['markup.inline.raw', 'markup.raw'], settings: { foreground: '#a8e082' } },
  { name: 'Escapes and regular expressions', scope: ['constant.character.escape', 'string.regexp'], settings: { foreground: '#d0b0ff' } },
  { name: 'Functions', scope: ['entity.name.function', 'support.function'], settings: { foreground: '#69ff94' } },
  {
    name: 'Types',
    scope: ['entity.name.type', 'entity.name.class', 'entity.name.namespace', 'entity.other.inherited-class', 'support.type', 'support.class'],
    settings: { foreground: '#8be9fd' }
  },
  { name: 'Punctuation', scope: ['punctuation', 'meta.brace'], settings: { foreground: '#f8f8f2' } },
  { name: 'Tags', scope: ['entity.name.tag'], settings: { foreground: '#ff8ad0' } },
  { name: 'Attributes and keys', scope: ['entity.other.attribute-name', 'support.type.property-name'], settings: { foreground: '#69ff94' } },
  { name: 'Decorators', scope: ['meta.decorator', 'entity.name.function.decorator'], settings: { foreground: '#69ff94' } },
  {
    name: 'Headings',
    scope: ['markup.heading', 'entity.name.section', 'entity.name.section.markdown', 'punctuation.definition.heading.markdown'],
    settings: { foreground: '#ff7b86', fontStyle: 'bold' }
  },
  { name: 'Bold', scope: ['markup.bold', 'markup.strong'], settings: { foreground: '#f5bc7d', fontStyle: 'bold' } },
  { name: 'Italic', scope: ['markup.italic', 'emphasis'], settings: { foreground: '#f1d08a', fontStyle: 'italic' } },
  { name: 'Links', scope: ['markup.underline.link', 'string.other.link'], settings: { foreground: '#82c8ff', fontStyle: 'underline' } },
  { name: 'Quotes', scope: ['markup.quote'], settings: { foreground: '#b8c0d4', fontStyle: 'italic' } },
  { name: 'Invalid', scope: ['invalid'], settings: { foreground: '#ff6e6e' } }
]

/**
 * Clamps a numeric brightness setting into `[MIN_BRIGHTNESS, MAX_BRIGHTNESS]`.
 *
 * @param {unknown} raw - Raw setting value.
 * @returns {number} Clamped integer brightness.
 */
export function clampBrightness(raw: unknown): number {
  const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : DEFAULT_THEME_SETTINGS.brightness
  return Math.round(Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, num)))
}

/**
 * Normalizes a tone setting to a valid `ThemeTone`.
 *
 * @param {unknown} raw - Raw tone value.
 * @returns {ThemeTone} Normalized tone identifier.
 */
export function normalizeTone(raw: unknown): ThemeTone {
  return raw === 'dracula' ? 'dracula' : 'charcoal'
}

/**
 * Parses a `#rrggbb` hex string into RGB channel values.
 *
 * @param {string} hex - Six-digit hex color string.
 * @returns {Rgb} `[r, g, b]` tuple in `[0, 255]`.
 */
export function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16)
  ]
}

/**
 * Formats an RGB tuple as a lowercase `#rrggbb` hex string.
 *
 * @param {Rgb} rgb - `[r, g, b]` tuple.
 * @returns {string} Hex color string.
 */
export function rgbToHex([r, g, b]: Rgb): string {
  const toHex = (channel: number): string =>
    Math.round(Math.min(255, Math.max(0, channel)))
      .toString(16)
      .padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

/**
 * Linearly blends two RGB colors by factor `t` in `[0, 1]`.
 *
 * @param {Rgb} a - Start color (`t = 0`).
 * @param {Rgb} b - End color (`t = 1`).
 * @param {number} t - Interpolation factor.
 * @returns {Rgb} Interpolated RGB color.
 */
function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t
  ]
}

/**
 * Computes WCAG 2.1 relative luminance for an RGB color.
 *
 * @param {Rgb} rgb - `[r, g, b]` tuple.
 * @returns {number} Relative luminance in `[0, 1]`.
 */
export function relativeLuminance([r, g, b]: Rgb): number {
  const linear = (channel: number): number => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/**
 * Computes the WCAG contrast ratio between two hex colors.
 *
 * @param {string} hexA - First hex color.
 * @param {string} hexB - Second hex color.
 * @returns {number} Contrast ratio in `[1, 21]`.
 */
export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexToRgb(hexA))
  const l2 = relativeLuminance(hexToRgb(hexB))
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Nudges a foreground color toward `targetRgb` (white for light text, near-black for dark text)
 * until it meets `minRatio` contrast against every surface in `surfaceHexList`.
 *
 * @param {string} fgHex - Starting foreground hex color.
 * @param {readonly string[]} surfaceHexList - Background surfaces this foreground paints over.
 * @param {number} [minRatio] - Minimum required WCAG contrast ratio.
 * @param {Rgb} [targetRgb] - Direction to shift when contrast is insufficient.
 * @returns {string} Contrast-safe hex color.
 */
export function ensureMinContrast(
  fgHex: string,
  surfaceHexList: readonly string[],
  minRatio = TARGET_TEXT_CONTRAST,
  targetRgb: Rgb = [255, 255, 255]
): string {
  const meetsAll = (candidate: string): boolean =>
    surfaceHexList.every((surface) => contrastRatio(candidate, surface) >= minRatio)

  if (meetsAll(fgHex)) {
    return fgHex
  }

  const base = hexToRgb(fgHex)
  for (let step = 1; step <= 40; step++) {
    const candidate = rgbToHex(mixRgb(base, targetRgb, step / 40))
    if (meetsAll(candidate)) {
      return candidate
    }
  }
  return rgbToHex(targetRgb)
}

/**
 * Darkens a candidate editor surface color just enough to satisfy Orca's Monaco validator
 * (built-in dark comment green `#608b4e` must maintain >= 3:1 contrast against `--editor-surface`).
 *
 * @param {string} bgHex - Desired canvas background color.
 * @returns {string} Monaco-compatible `--editor-surface` color.
 */
export function clampMonacoEditorSurface(bgHex: string): string {
  if (contrastRatio(MONACO_GREEN_HEX, bgHex) >= MONACO_MIN_CONTRAST) {
    return bgHex
  }
  const base = hexToRgb(bgHex)
  const darkAnchor: Rgb = [32, 33, 36]
  for (let step = 1; step <= 40; step++) {
    const candidate = rgbToHex(mixRgb(base, darkAnchor, step / 40))
    if (contrastRatio(MONACO_GREEN_HEX, candidate) >= MONACO_MIN_CONTRAST) {
      return candidate
    }
  }
  return '#343638'
}

/**
 * Generates Orca App Theme and Terminal Theme JSON artifacts for a given tone and brightness (`0`–`100`).
 * Every text/accent token is automatically checked for WCAG contrast compliance so Orca never drops tokens.
 *
 * @param {{ tone?: ThemeTone, brightness?: number }} [options] - Desired tone and brightness level.
 * @returns {{ appTheme: Record<string, unknown>, terminalTheme: Record<string, unknown>, appJson: string, terminalJson: string }} Generated artifacts.
 */
export function generateThemeArtifacts(options: { tone?: ThemeTone; brightness?: number } = {}): {
  appTheme: Record<string, unknown>
  terminalTheme: Record<string, unknown>
  appJson: string
  terminalJson: string
} {
  const tone = normalizeTone(options.tone)
  const brightness = clampBrightness(options.brightness)
  const t = brightness / MAX_BRIGHTNESS

  const highAnchor = tone === 'dracula' ? DRACULA_HIGH_ANCHOR : CHARCOAL_HIGH_ANCHOR

  const background = rgbToHex(mixRgb(CLASSIC_DRACULA_ANCHOR.background, highAnchor.background, t))
  const sidebar = rgbToHex(mixRgb(CLASSIC_DRACULA_ANCHOR.sidebar, highAnchor.sidebar, t))
  const card = rgbToHex(mixRgb(CLASSIC_DRACULA_ANCHOR.card, highAnchor.card, t))
  const accent = rgbToHex(mixRgb(CLASSIC_DRACULA_ANCHOR.accent, highAnchor.accent, t))
  const border = rgbToHex(mixRgb(CLASSIC_DRACULA_ANCHOR.border, highAnchor.border, t))
  const codeBlock = rgbToHex(mixRgb(CLASSIC_DRACULA_ANCHOR.codeBlock, highAnchor.codeBlock, t))
  const inlineCodeBg = rgbToHex(mixRgb(CLASSIC_DRACULA_ANCHOR.inlineCodeBg, highAnchor.inlineCodeBg, t))
  const editorSurface = clampMonacoEditorSurface(background)

  const mainSurfaces = [background, sidebar, card, accent, codeBlock, editorSurface]
  const foreground = ensureMinContrast(
    rgbToHex(mixRgb(CLASSIC_DRACULA_ANCHOR.foreground, highAnchor.foreground, t)),
    mainSurfaces
  )
  const mutedForeground = ensureMinContrast(
    rgbToHex(mixRgb(CLASSIC_DRACULA_ANCHOR.mutedForeground, highAnchor.mutedForeground, t)),
    [background, sidebar, card, codeBlock]
  )

  const chatCanvasSurfaces = [background, card]
  const chatBold = ensureMinContrast(
    rgbToHex(mixRgb(ACCENT_SEEDS_DARK.bold, ACCENT_SEEDS_BRIGHT.bold, t)),
    chatCanvasSurfaces
  )
  const chatInlineCodeFg = ensureMinContrast(
    rgbToHex(mixRgb(ACCENT_SEEDS_DARK.inlineCode, ACCENT_SEEDS_BRIGHT.inlineCode, t)),
    [inlineCodeBg, background, card]
  )
  const textLink = ensureMinContrast(
    rgbToHex(mixRgb(ACCENT_SEEDS_DARK.link, ACCENT_SEEDS_BRIGHT.link, t)),
    [background, card, editorSurface]
  )
  const primary = ensureMinContrast(
    rgbToHex(mixRgb(ACCENT_SEEDS_DARK.primary, ACCENT_SEEDS_BRIGHT.primary, t)),
    [background, sidebar]
  )
  const primaryForeground = ensureMinContrast('#21222c', [primary], TARGET_TEXT_CONTRAST, [10, 11, 16])

  const appTheme = {
    schemaVersion: 1,
    base: 'dark' as const,
    tokens: {
      '--background': background,
      '--editor-surface': editorSurface,
      '--foreground': foreground,
      '--card': card,
      '--card-foreground': foreground,
      '--popover': sidebar,
      '--popover-foreground': foreground,
      '--primary': primary,
      '--primary-foreground': primaryForeground,
      '--secondary': card,
      '--secondary-foreground': foreground,
      '--muted': card,
      '--muted-foreground': mutedForeground,
      '--accent': accent,
      '--accent-foreground': foreground,
      '--border': border,
      '--input': border,
      '--ring': primary,
      '--sidebar': sidebar,
      '--sidebar-foreground': foreground,
      '--sidebar-primary': primary,
      '--sidebar-primary-foreground': primaryForeground,
      '--sidebar-accent': accent,
      '--sidebar-accent-foreground': foreground,
      '--sidebar-border': border,
      '--sidebar-ring': primary,
      '--chat-user-message': card,
      '--chat-bold-foreground': chatBold,
      '--chat-muted-foreground': mutedForeground,
      '--chat-inline-code': inlineCodeBg,
      '--chat-inline-code-foreground': chatInlineCodeFg,
      '--chat-code-block': codeBlock,
      '--text-link': textLink
    },
    tokenColors: BASE_TOKEN_COLORS
  }

  const terminalTheme = {
    schemaVersion: 1,
    mode: 'dark' as const,
    terminal: {
      background: editorSurface,
      foreground,
      cursor: primary,
      selectionBackground: accent,
      black: '#21222c',
      red: '#ff6e6e',
      green: '#69ff94',
      yellow: '#f1fa8c',
      blue: '#82c8ff',
      magenta: '#ff8ad0',
      cyan: '#8be9fd',
      white: foreground,
      brightBlack: mutedForeground,
      brightRed: '#ff8787',
      brightGreen: '#94ffad',
      brightYellow: '#ffffa5',
      brightBlue: '#a6d8ff',
      brightMagenta: '#ffaae0',
      brightCyan: '#a4ffff',
      brightWhite: '#ffffff'
    }
  }

  return {
    appTheme,
    terminalTheme,
    appJson: JSON.stringify(appTheme),
    terminalJson: JSON.stringify(terminalTheme)
  }
}
