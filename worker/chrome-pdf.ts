import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Environment variable allowing users to override the headless Chromium binary path. */
export const CHROME_PATH_ENV_VAR = 'ORCA_PDF_CHROME_PATH'

/** Prefix used when creating isolated temporary directories for HTML-to-PDF conversion. */
const TEMP_DIR_PREFIX = 'orca-dracula-pdf-'

/** Temporary HTML and PDF filenames inside each isolated conversion directory. */
const TEMP_HTML_FILENAME = 'document.html'
const TEMP_PDF_FILENAME = 'document.pdf'

/** Maximum time in milliseconds to wait for headless Chromium to finish generating a PDF. */
const CHROME_RENDER_TIMEOUT_MS = 45_000

/** Maximum stderr/stdout buffer size in bytes captured from headless Chromium. */
const CHROME_MAX_OUTPUT_BYTES = 4 * 1024 * 1024

/** Expected magic byte header of a valid PDF binary. */
const PDF_HEADER_SIGNATURE = '%PDF-'

/** Candidate Chromium-based browser executables ordered by likelihood per OS platform. */
const CHROME_CANDIDATE_PATHS: readonly string[] = [
  // macOS
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Arc.app/Contents/MacOS/Arc',
  // Linux
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
  // Windows
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
]

/**
 * Locates an installed Chromium-based browser executable suitable for headless PDF printing.
 *
 * @param {string | undefined} [overridePath] - Optional explicit executable path.
 * @returns {string} Absolute path to a local Chromium executable.
 */
export function findChromeExecutable(overridePath?: string): string {
  const explicit = (overridePath ?? process.env[CHROME_PATH_ENV_VAR] ?? '').trim()
  if (explicit) {
    if (existsSync(explicit)) {
      return explicit
    }
    throw new Error(`Configured Chromium executable not found: ${explicit}`)
  }

  for (const candidate of CHROME_CANDIDATE_PATHS) {
    if (existsSync(candidate)) {
      return candidate
    }
  }

  throw new Error(
    'No local Chrome, Edge, Brave, or Chromium executable was found. ' +
      `Install Google Chrome or set ${CHROME_PATH_ENV_VAR}.`
  )
}

/**
 * Renders a self-contained HTML document into a real selectable-text vector PDF using
 * local headless Chromium, cleaning up all temporary files after completion.
 *
 * @param {string} html - Complete standalone HTML document string.
 * @param {{ signal?: AbortSignal, chromePath?: string }} [options] - Optional abort signal and browser path.
 * @returns {Promise<Buffer>} Generated PDF binary bytes.
 */
export async function renderHtmlToVectorPdf(
  html: string,
  options: { signal?: AbortSignal; chromePath?: string } = {}
): Promise<Buffer> {
  if (!html.trim()) {
    throw new Error('Cannot render an empty HTML document to PDF')
  }

  const chromeExe = findChromeExecutable(options.chromePath)
  const workDir = await mkdtemp(join(tmpdir(), TEMP_DIR_PREFIX))
  const htmlPath = join(workDir, TEMP_HTML_FILENAME)
  const pdfPath = join(workDir, TEMP_PDF_FILENAME)

  try {
    await writeFile(htmlPath, html, 'utf8')
    const fileUrl = pathToFileURL(htmlPath).href

    const args = [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--no-pdf-header-footer',
      '--run-all-compositor-stages-before-draw',
      `--print-to-pdf=${pdfPath}`,
      fileUrl
    ]

    await execFileAsync(chromeExe, args, {
      timeout: CHROME_RENDER_TIMEOUT_MS,
      maxBuffer: CHROME_MAX_OUTPUT_BYTES,
      signal: options.signal
    })

    const pdfBytes = await readFile(pdfPath)
    if (pdfBytes.length < PDF_HEADER_SIGNATURE.length || pdfBytes.subarray(0, 5).toString('ascii') !== PDF_HEADER_SIGNATURE) {
      throw new Error('Headless Chromium did not produce a valid PDF file')
    }
    return pdfBytes
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
