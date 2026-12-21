import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Base64 chunk size in characters per `image.resolve` / `image.readChunk` answer (safely below Orca's 1 MiB JSON reply limit). */
export const IMAGE_BASE64_CHUNK_CHARS = 720_000

/** Maximum individual image file size accepted for preview hydration (16 MiB). */
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024

/** Maximum concurrent image transfer buffers kept in worker memory. */
const MAX_IMAGE_TRANSFER_SESSIONS = 32

/** Transfer session expiration window in milliseconds. */
const IMAGE_SESSION_TTL_MS = 60_000

/** Maximum cached `docKey -> baseDir` entries retained across documents. */
const MAX_DOC_DIR_CACHE_ENTRIES = 64

/** Absolute macOS Spotlight CLI binary path (avoids depending on Electron worker PATH). */
const MACOS_MDFIND_BIN = '/usr/bin/mdfind'

/** Maximum wait time in milliseconds for macOS Spotlight (`mdfind`) lookup. */
const MDFIND_TIMEOUT_MS = 4_000

/** Maximum Spotlight candidate paths scored for a single image filename. */
const MAX_MDFIND_CANDIDATES = 40

/** Maximum directory nesting depth scanned inside a registered Orca workspace. */
const MAX_WORKSPACE_SCAN_DEPTH = 6

/** Maximum directory entries visited per workspace scan to guarantee fast bounded lookup. */
const MAX_WORKSPACE_SCAN_DIRS = 400

/** Maximum sibling Markdown files inspected inside a single candidate base directory. */
const MAX_SIBLING_MD_FILES = 40

/** Prefix length used to verify that a candidate Markdown file matches the open document. */
export const DOC_PREFIX_COMPARE_LEN = 256

/** Directory names skipped during workspace scans. */
const IGNORED_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'vendor',
  'target',
  '__pycache__',
  '.venv',
  'venv'
])

/** Markdown file extensions inspected when verifying a candidate document directory. */
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown'])

/** Allowed local image extensions mapped to their HTTP/data-URI MIME types. */
const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif'
}

/** Input payload sent by the preview frame to resolve and load one local image. */
export interface ImageResolveRequest {
  /** Stable per-document key computed by the preview frame. */
  docKey: string
  /** Raw `src` attribute extracted from the Markdown `<img>` tag. */
  rawSrc: string
  /** All unique relative image `src` values referenced in the same document (for disambiguation). */
  relativeSrcList: string[]
  /** First `DOC_PREFIX_COMPARE_LEN` characters of LF-normalized document text. */
  docPrefix: string
  /** Exact character length of LF-normalized document text. */
  docLength: number
  /** Local Orca workspace root paths, ordered with the focused workspace first. */
  workspacePaths: string[]
  /** Optional abort signal propagated from the worker RPC context. */
  signal?: AbortSignal
}

/** Metadata returned when a local image is resolved; small images return `inlineBase64` in one RPC to stay well below rate limits. */
export interface ImageResolveResult {
  found: boolean
  imageId?: string
  mimeType?: string
  inlineBase64?: string
  totalChunks?: number
  totalBytes?: number
  resolvedPath?: string
}

interface ImageTransferSession {
  id: string
  base64: string
  totalChunks: number
  updatedAt: number
}

const imageTransfers = new Map<string, ImageTransferSession>()
const docBaseDirCache = new Map<string, string>()
const pendingBaseDirLookups = new Map<string, Promise<string | null>>()

/**
 * Normalizes line endings to LF so prefix and length comparisons match regardless of CRLF on disk.
 *
 * @param {string} text - Input text.
 * @returns {string} LF-normalized text.
 */
function normalizeNewlines(text: string): string {
  return text.replaceAll('\r\n', '\n')
}

/**
 * Strips query strings / fragment hashes and safely decodes percent-encoded characters in a Markdown image `src`.
 *
 * @param {string} rawSrc - Raw `src` attribute from Markdown HTML.
 * @returns {string} Cleaned local path string.
 */
export function normalizeImageSrcPath(rawSrc: string): string {
  const trimmed = String(rawSrc ?? '').trim()
  if (!trimmed) return ''
  const withoutHash = trimmed.split('#')[0] ?? ''
  const withoutQuery = withoutHash.split('?')[0] ?? ''
  try {
    return decodeURIComponent(withoutQuery)
  } catch {
    return withoutQuery
  }
}

/**
 * Resolves the allowed MIME type for a local image path, or `null` if the extension is not an allowed image format.
 *
 * @param {string} filePath - Candidate file path.
 * @returns {string | null} Image MIME type or null.
 */
export function getAllowedImageMimeType(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase()
  return IMAGE_MIME_BY_EXT[ext] ?? null
}

/**
 * Classifies a Markdown image `src` as either an absolute local path, a relative local path, or unsupported/remote.
 *
 * @param {string} rawSrc - Raw `src` attribute.
 * @returns {{ kind: 'absolute' | 'relative', normalizedPath: string } | null} Classification or null if remote/invalid.
 */
export function classifyLocalImageSrc(
  rawSrc: string
): { kind: 'absolute' | 'relative'; normalizedPath: string } | null {
  const trimmed = String(rawSrc ?? '').trim()
  if (!trimmed) return null

  const lower = trimmed.toLowerCase()
  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('javascript:') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('#')
  ) {
    return null
  }

  if (lower.startsWith('file://')) {
    try {
      const cleanUrl = trimmed.split('#')[0]?.split('?')[0] ?? trimmed
      const fsPath = fileURLToPath(cleanUrl)
      return getAllowedImageMimeType(fsPath) ? { kind: 'absolute', normalizedPath: fsPath } : null
    } catch {
      return null
    }
  }

  const decoded = normalizeImageSrcPath(trimmed)
  if (!decoded || !getAllowedImageMimeType(decoded)) {
    return null
  }

  if (decoded.startsWith('~/')) {
    return {
      kind: 'absolute',
      normalizedPath: path.join(os.homedir(), decoded.slice(2))
    }
  }

  if (path.isAbsolute(decoded)) {
    return { kind: 'absolute', normalizedPath: decoded }
  }

  return { kind: 'relative', normalizedPath: decoded }
}

/**
 * Checks whether `filePath` exists as a regular file within `MAX_IMAGE_BYTES`.
 *
 * @param {string} filePath - Absolute file path.
 * @returns {Promise<number | null>} Byte size if readable image file, otherwise null.
 */
async function checkReadableImageSize(filePath: string): Promise<number | null> {
  try {
    const info = await stat(filePath)
    if (!info.isFile() || info.size <= 0 || info.size > MAX_IMAGE_BYTES) {
      return null
    }
    return info.size
  } catch {
    return null
  }
}

/**
 * Splits a relative path into leading parent traversals (`../`) and trailing forward segments.
 *
 * @param {string} relPath - Normalized relative path.
 * @returns {{ upCount: number, suffixSegments: string[] }} Parsed path structure.
 */
function parseRelativeSegments(relPath: string): { upCount: number; suffixSegments: string[] } {
  const normalized = path.posix.normalize(relPath.replaceAll('\\', '/'))
  const parts = normalized.split('/').filter((segment) => segment && segment !== '.')
  let upCount = 0
  while (upCount < parts.length && parts[upCount] === '..') {
    upCount++
  }
  return {
    upCount,
    suffixSegments: parts.slice(upCount)
  }
}

/**
 * Checks whether a candidate directory contains a Markdown file matching the active document's prefix/length,
 * and counts how many referenced relative image paths exist under that directory.
 *
 * @param {{
 *   baseDir: string,
 *   targetRelPath: string,
 *   relativeSrcList: string[],
 *   docPrefix: string,
 *   docLength: number
 * }} params - Candidate directory and document fingerprint.
 * @returns {Promise<number>} Match score (`0` means invalid; `>= 1000` is an exact Markdown content match).
 */
async function scoreCandidateBaseDir({
  baseDir,
  targetRelPath,
  relativeSrcList,
  docPrefix,
  docLength
}: {
  baseDir: string
  targetRelPath: string
  relativeSrcList: string[]
  docPrefix: string
  docLength: number
}): Promise<number> {
  const targetAbs = path.resolve(baseDir, targetRelPath)
  if ((await checkReadableImageSize(targetAbs)) === null) {
    return 0
  }

  let matchedImages = 1
  for (const src of relativeSrcList) {
    if (src === targetRelPath) continue
    const candidateImg = path.resolve(baseDir, src)
    if ((await checkReadableImageSize(candidateImg)) !== null) {
      matchedImages++
    }
  }

  const normalizedPrefix = normalizeNewlines(docPrefix)
  const firstLine = normalizedPrefix.split('\n').find((line) => line.trim().length > 0)?.trim() ?? ''

  let docScore = 0
  try {
    const entries = await readdir(baseDir, { withFileTypes: true })
    let checkedMd = 0
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (!MARKDOWN_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue
      if (++checkedMd > MAX_SIBLING_MD_FILES) break

      const mdPath = path.join(baseDir, entry.name)
      try {
        const raw = await readFile(mdPath, 'utf8')
        const normalized = normalizeNewlines(raw)
        if (normalizedPrefix && normalized.startsWith(normalizedPrefix)) {
          if (docLength > 0 && normalized.length === docLength) {
            docScore = Math.max(docScore, 1000)
            break
          }
          docScore = Math.max(docScore, 600)
        } else if (firstLine && normalized.includes(firstLine)) {
          docScore = Math.max(docScore, 300)
        }
      } catch {
        // Ignore unreadable sibling markdown files.
      }
    }
  } catch {
    // Ignore unreadable directory listings.
  }

  return docScore + matchedImages
}

/**
 * Collects candidate document base directories by scanning registered Orca workspace roots (skipping `$HOME` and `/`).
 *
 * @param {string[]} workspacePaths - Local Orca workspace directories.
 * @param {string} targetRelPath - Normalized relative image path.
 * @returns {Promise<string[]>} Candidate base directories where `targetRelPath` exists.
 */
async function findCandidatesInWorkspaces(workspacePaths: string[], targetRelPath: string): Promise<string[]> {
  const homeDir = path.resolve(os.homedir())
  const candidates = new Set<string>()
  const visitedRoots = new Set<string>()

  for (const rawRoot of workspacePaths) {
    if (!rawRoot || typeof rawRoot !== 'string') continue
    const root = path.resolve(rawRoot)
    if (visitedRoots.has(root)) continue
    visitedRoots.add(root)

    // Always allow direct root check, but skip recursive walks over `/` or `$HOME` to stay fast.
    const directCandidate = path.resolve(root, targetRelPath)
    if ((await checkReadableImageSize(directCandidate)) !== null) {
      candidates.add(root)
    }

    if (root === '/' || root === homeDir) {
      continue
    }

    const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]
    let visitedDirs = 0

    while (queue.length > 0 && visitedDirs < MAX_WORKSPACE_SCAN_DIRS) {
      const current = queue.shift()
      if (!current) break
      visitedDirs++

      if (current.depth > 0) {
        const candidateImg = path.resolve(current.dir, targetRelPath)
        if ((await checkReadableImageSize(candidateImg)) !== null) {
          candidates.add(current.dir)
        }
      }

      if (current.depth >= MAX_WORKSPACE_SCAN_DEPTH) continue

      let entries
      try {
        entries = await readdir(current.dir, { withFileTypes: true })
      } catch {
        continue
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        if (entry.name.startsWith('.') || IGNORED_DIR_NAMES.has(entry.name)) continue
        queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 })
      }
    }
  }

  return Array.from(candidates)
}

/**
 * Derives candidate document base directories from a matched absolute image file path and its relative Markdown path.
 *
 * @param {string} matchedImageAbsPath - Absolute path returned by Spotlight.
 * @param {string} targetRelPath - Relative path written in Markdown.
 * @returns {Promise<string[]>} Candidate base directories.
 */
async function deriveBaseDirsFromMatchedImage(
  matchedImageAbsPath: string,
  targetRelPath: string
): Promise<string[]> {
  const { upCount, suffixSegments } = parseRelativeSegments(targetRelPath)
  if (suffixSegments.length === 0) return []

  const absSegments = path.resolve(matchedImageAbsPath).split(path.sep)
  if (absSegments.length < suffixSegments.length) return []

  for (let i = 1; i <= suffixSegments.length; i++) {
    if (absSegments[absSegments.length - i] !== suffixSegments[suffixSegments.length - i]) {
      return []
    }
  }

  const baseSegments = absSegments.slice(0, absSegments.length - suffixSegments.length)
  const anchorDir = baseSegments.join(path.sep) || path.sep

  if (upCount === 0) {
    return [anchorDir]
  }

  // When Markdown uses `../...`, the document lives `upCount` levels inside `anchorDir`.
  let frontier = [anchorDir]
  for (let depth = 0; depth < upCount && depth < 3; depth++) {
    const nextFrontier: string[] = []
    for (const dir of frontier) {
      try {
        const entries = await readdir(dir, { withFileTypes: true })
        for (const entry of entries) {
          if (!entry.isDirectory()) continue
          if (entry.name.startsWith('.') || IGNORED_DIR_NAMES.has(entry.name)) continue
          nextFrontier.push(path.join(dir, entry.name))
          if (nextFrontier.length >= MAX_MDFIND_CANDIDATES) break
        }
      } catch {
        // Ignore unreadable parent directories.
      }
      if (nextFrontier.length >= MAX_MDFIND_CANDIDATES) break
    }
    frontier = nextFrontier
  }

  return frontier
}

/**
 * Queries macOS Spotlight (`mdfind`) by image basename to find candidate document directories outside registered workspaces.
 *
 * @param {string} targetRelPath - Normalized relative image path.
 * @param {AbortSignal} [signal] - Optional abort signal.
 * @returns {Promise<string[]>} Candidate base directories.
 */
async function findCandidatesViaSpotlight(targetRelPath: string, signal?: AbortSignal): Promise<string[]> {
  if (process.platform !== 'darwin') {
    return []
  }

  const basename = path.basename(targetRelPath)
  if (!basename) return []

  const escapedName = basename.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  let stdout = ''
  try {
    const res = await execFileAsync(MACOS_MDFIND_BIN, [`kMDItemFSName == "${escapedName}"`], {
      timeout: MDFIND_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
      signal
    })
    stdout = res.stdout || ''
  } catch {
    return []
  }

  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => Boolean(line) && !line.includes('/Application Support/orca/plugins/'))
    .slice(0, MAX_MDFIND_CANDIDATES)

  const candidates = new Set<string>()
  for (const matchedPath of lines) {
    const dirs = await deriveBaseDirsFromMatchedImage(matchedPath, targetRelPath)
    for (const dir of dirs) {
      candidates.add(dir)
    }
  }
  return Array.from(candidates)
}

/**
 * Saves a resolved `docKey -> baseDir` mapping with bounded LRU-style eviction.
 *
 * @param {string} docKey - Document key.
 * @param {string} baseDir - Verified document directory.
 */
function rememberDocumentBaseDir(docKey: string, baseDir: string): void {
  if (!docKey) return
  if (docBaseDirCache.has(docKey)) {
    docBaseDirCache.delete(docKey)
  }
  docBaseDirCache.set(docKey, baseDir)
  while (docBaseDirCache.size > MAX_DOC_DIR_CACHE_ENTRIES) {
    const oldest = docBaseDirCache.keys().next().value
    if (!oldest) break
    docBaseDirCache.delete(oldest)
  }
}

/**
 * Resolves the best-matching local directory containing the active Markdown document.
 * Concurrent calls for the same `docKey` coalesce onto a single lookup promise.
 *
 * @param {ImageResolveRequest} req - Image resolution context.
 * @param {string} targetRelPath - Normalized relative image path.
 * @returns {Promise<string | null>} Resolved base directory or null.
 */
async function resolveDocumentBaseDir(
  req: ImageResolveRequest,
  targetRelPath: string
): Promise<string | null> {
  const cached = req.docKey ? docBaseDirCache.get(req.docKey) : undefined
  if (cached) {
    const checkPath = path.resolve(cached, targetRelPath)
    if ((await checkReadableImageSize(checkPath)) !== null) {
      return cached
    }
  }

  const lookupKey = req.docKey || targetRelPath
  const inFlight = pendingBaseDirLookups.get(lookupKey)
  if (inFlight) {
    return inFlight
  }

  const lookupPromise = (async (): Promise<string | null> => {
    const normalizedRelList = Array.from(
      new Set(
        req.relativeSrcList
          .map((src) => classifyLocalImageSrc(src))
          .filter((item): item is { kind: 'relative'; normalizedPath: string } => item?.kind === 'relative')
          .map((item) => item.normalizedPath)
      )
    )

    const pickBest = async (candidateDirs: string[]): Promise<{ dir: string; score: number } | null> => {
      let best: { dir: string; score: number } | null = null
      for (const dir of candidateDirs) {
        const score = await scoreCandidateBaseDir({
          baseDir: dir,
          targetRelPath,
          relativeSrcList: normalizedRelList,
          docPrefix: req.docPrefix,
          docLength: req.docLength
        })
        if (score > 0 && (!best || score > best.score)) {
          best = { dir, score }
          if (score >= 1000) break
        }
      }
      return best
    }

    const workspaceCandidates = await findCandidatesInWorkspaces(req.workspacePaths, targetRelPath)
    const wsBest = await pickBest(workspaceCandidates)
    if (wsBest && wsBest.score >= 300) {
      rememberDocumentBaseDir(req.docKey, wsBest.dir)
      return wsBest.dir
    }

    const spotlightCandidates = await findCandidatesViaSpotlight(targetRelPath, req.signal)
    const filteredSpotlight = spotlightCandidates.filter((dir) => !workspaceCandidates.includes(dir))
    const spBest = await pickBest(filteredSpotlight)

    const winner =
      wsBest && spBest ? (spBest.score > wsBest.score ? spBest : wsBest) : spBest ?? wsBest

    if (winner) {
      rememberDocumentBaseDir(req.docKey, winner.dir)
      return winner.dir
    }
    return null
  })()

  pendingBaseDirLookups.set(lookupKey, lookupPromise)
  try {
    return await lookupPromise
  } finally {
    if (pendingBaseDirLookups.get(lookupKey) === lookupPromise) {
      pendingBaseDirLookups.delete(lookupKey)
    }
  }
}

/**
 * Evicts expired image transfer buffers and caps total concurrent transfer memory.
 */
function pruneImageTransferSessions(): void {
  const now = Date.now()
  for (const [id, session] of imageTransfers.entries()) {
    if (now - session.updatedAt > IMAGE_SESSION_TTL_MS) {
      imageTransfers.delete(id)
    }
  }
  while (imageTransfers.size >= MAX_IMAGE_TRANSFER_SESSIONS) {
    const oldest = imageTransfers.keys().next().value
    if (!oldest) break
    imageTransfers.delete(oldest)
  }
}

/**
 * Resolves a Markdown image `src` to a local image file on disk and opens a chunked base64 transfer session.
 *
 * @param {ImageResolveRequest} req - Image resolution request.
 * @returns {Promise<ImageResolveResult>} Transfer metadata or `{ found: false }`.
 */
export async function resolveAndBufferLocalImage(req: ImageResolveRequest): Promise<ImageResolveResult> {
  const classified = classifyLocalImageSrc(req.rawSrc)
  if (!classified) {
    return { found: false }
  }

  let resolvedPath: string | null = null
  if (classified.kind === 'absolute') {
    if ((await checkReadableImageSize(classified.normalizedPath)) !== null) {
      resolvedPath = classified.normalizedPath
    }
  } else {
    const baseDir = await resolveDocumentBaseDir(req, classified.normalizedPath)
    if (baseDir) {
      const candidate = path.resolve(baseDir, classified.normalizedPath)
      if ((await checkReadableImageSize(candidate)) !== null) {
        resolvedPath = candidate
      }
    }
  }

  if (!resolvedPath) {
    return { found: false }
  }

  const mimeType = getAllowedImageMimeType(resolvedPath)
  if (!mimeType) {
    return { found: false }
  }

  const bytes = await readFile(resolvedPath)
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
    return { found: false }
  }

  const base64 = bytes.toString('base64')
  if (base64.length <= IMAGE_BASE64_CHUNK_CHARS) {
    return {
      found: true,
      mimeType,
      inlineBase64: base64,
      totalChunks: 1,
      totalBytes: bytes.length,
      resolvedPath
    }
  }

  pruneImageTransferSessions()
  const totalChunks = Math.max(1, Math.ceil(base64.length / IMAGE_BASE64_CHUNK_CHARS))
  const imageId = randomUUID()
  imageTransfers.set(imageId, {
    id: imageId,
    base64,
    totalChunks,
    updatedAt: Date.now()
  })

  return {
    found: true,
    imageId,
    mimeType,
    totalChunks,
    totalBytes: bytes.length,
    resolvedPath
  }
}

/**
 * Reads one base64 chunk from an active image transfer session.
 * Automatically frees the transfer buffer when the final chunk is read.
 *
 * @param {string} imageId - Transfer session ID returned by `resolveAndBufferLocalImage`.
 * @param {number} index - Zero-based chunk index.
 * @returns {{ chunk: string }} Base64 chunk string.
 */
export function readLocalImageChunk(imageId: string, index: number): { chunk: string } {
  const session = imageTransfers.get(imageId)
  if (!session) {
    throw new Error('Image transfer session expired or not found')
  }
  if (!Number.isInteger(index) || index < 0 || index >= session.totalChunks) {
    throw new Error('Invalid image chunk index')
  }
  session.updatedAt = Date.now()
  const start = index * IMAGE_BASE64_CHUNK_CHARS
  const chunk = session.base64.slice(start, start + IMAGE_BASE64_CHUNK_CHARS)
  if (index === session.totalChunks - 1) {
    imageTransfers.delete(imageId)
  }
  return { chunk }
}

/**
 * Releases an active image transfer buffer from worker memory.
 *
 * @param {string} imageId - Transfer session ID.
 */
export function cleanupLocalImageTransfer(imageId: string): void {
  if (imageId) {
    imageTransfers.delete(imageId)
  }
}
