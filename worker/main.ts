import { randomUUID } from 'node:crypto'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { renderHtmlToVectorPdf } from './chrome-pdf'
import {
  cleanupLocalImageTransfer,
  readLocalImageChunk,
  resolveAndBufferLocalImage
} from './local-images'
import { listSendTargets, sendNotesToTarget, type SendTargetRequest } from './orca-agents'
import {
  DEFAULT_THEME_SETTINGS,
  THEME_SETTING_KEYS,
  clampBrightness,
  generateThemeArtifacts,
  normalizeTone
} from './theme-generator'

/** Maximum number of concurrent PDF transfer sessions kept in worker memory. */
const MAX_ACTIVE_SESSIONS = 4

/** Session expiration window in milliseconds to prevent stale buffers from leaking memory. */
const SESSION_TTL_MS = 120_000

/** Maximum cumulative HTML payload size accepted per PDF export session (32 MiB). */
const MAX_HTML_BYTES = 32 * 1024 * 1024

/** Base64 chunk length returned per `pdf.readChunk` call (safely below Orca's 64 KiB bridge limit). */
const PDF_BASE64_CHUNK_CHARS = 36_000

/** Command ID declared in `orca-plugin.json` for manually applying custom brightness. */
const APPLY_BRIGHTNESS_COMMAND_ID = 'dracula-plus.apply-brightness'

/** Status bar item ID declared in `orca-plugin.json` to keep settings listener active. */
const BRIGHTNESS_STATUS_BAR_ID = 'brightness-sync'

/** Debounce window in milliseconds when applying consecutive brightness changes in Settings. */
const APPEARANCE_APPLY_DEBOUNCE_MS = 180

/** Worker RPC method names shared with `editor/app.js`. */
const RPC_METHODS = {
  pdfBegin: 'pdf.begin',
  pdfAppendHtml: 'pdf.appendHtml',
  pdfRender: 'pdf.render',
  pdfReadChunk: 'pdf.readChunk',
  pdfCleanup: 'pdf.cleanup',
  notesLoad: 'notes.load',
  notesSave: 'notes.save',
  notesListTargets: 'notes.listTargets',
  notesSend: 'notes.send',
  imageResolve: 'image.resolve',
  imageReadChunk: 'image.readChunk',
  imageCleanup: 'image.cleanup'
} as const

interface PdfTransferSession {
  /** Unique identifier assigned when a frame starts a PDF export transfer. */
  id: string
  /** Accumulated HTML string chunks uploaded from the editor frame. */
  htmlParts: string[]
  /** Cumulative UTF-8 byte count of uploaded HTML chunks. */
  htmlBytes: number
  /** Base64-encoded vector PDF output once headless Chromium finishes rendering. */
  pdfBase64: string | null
  /** Timestamp in milliseconds when the session was last touched. */
  updatedAt: number
}

const sessions = new Map<string, PdfTransferSession>()

/**
 * Evicts expired PDF transfer sessions and enforces the maximum active session cap.
 */
function pruneSessions(): void {
  const now = Date.now()
  for (const [id, session] of sessions.entries()) {
    if (now - session.updatedAt > SESSION_TTL_MS) {
      sessions.delete(id)
    }
  }
  while (sessions.size >= MAX_ACTIVE_SESSIONS) {
    const oldestKey = sessions.keys().next().value
    if (!oldestKey) break
    sessions.delete(oldestKey)
  }
}

/**
 * Resolves an active transfer session by ID or throws an invalid-session error.
 *
 * @param {unknown} sessionId - Session identifier sent by the editor frame.
 * @returns {PdfTransferSession} Active session object.
 */
function requireSession(sessionId: unknown): PdfTransferSession {
  if (typeof sessionId !== 'string' || !sessionId) {
    throw new Error('Missing PDF export sessionId')
  }
  const session = sessions.get(sessionId)
  if (!session) {
    throw new Error('PDF export session expired or not found')
  }
  session.updatedAt = Date.now()
  return session
}

/**
 * Safely reads the currently focused workspace ID from Orca host context.
 *
 * @param {OrcaWorkerApi} orca - Orca worker API handle.
 * @returns {Promise<string | null>} Focused workspace ID or null if unavailable.
 */
async function readActiveWorkspaceId(orca: OrcaWorkerApi): Promise<string | null> {
  try {
    const ctx = await orca.host.call('workspace.readContext')
    return typeof ctx?.workspaceId === 'string' && ctx.workspaceId ? ctx.workspaceId : null
  } catch {
    return null
  }
}

/**
 * Lists local Orca workspace root paths ordered with the currently focused workspace first.
 *
 * @param {OrcaWorkerApi} orca - Orca worker API handle.
 * @returns {Promise<string[]>} Ordered unique local workspace paths.
 */
async function readLocalWorkspacePaths(orca: OrcaWorkerApi): Promise<string[]> {
  try {
    const [activeId, listRes] = await Promise.all([
      readActiveWorkspaceId(orca),
      orca.host.call('workspace.list')
    ])
    const localRows = (listRes?.workspaces ?? []).filter(
      (ws) => typeof ws.path === 'string' && ws.path && (ws.hostId === 'local' || ws.hostId === null)
    )
    const ordered: string[] = []
    const seen = new Set<string>()
    const pushUnique = (wsPath: string): void => {
      if (seen.has(wsPath)) return
      seen.add(wsPath)
      ordered.push(wsPath)
    }
    if (activeId) {
      const focused = localRows.find((ws) => ws.id === activeId)
      if (focused) pushUnique(focused.path)
    }
    for (const ws of localRows) {
      pushUnique(ws.path)
    }
    return ordered
  } catch {
    return []
  }
}

/**
 * Reads the plugin's theme tone, brightness, and auto-apply settings from Orca.
 *
 * @param {OrcaWorkerApi} orca - Orca worker API handle.
 * @returns {Promise<{ tone: 'charcoal' | 'dracula', brightness: number, autoApply: boolean }>} Normalized settings.
 */
async function readThemeSettings(orca: OrcaWorkerApi): Promise<{
  tone: 'charcoal' | 'dracula'
  brightness: number
  autoApply: boolean
}> {
  const [rawTone, rawBrightness, rawAutoApply] = await Promise.all([
    orca.settings.get(THEME_SETTING_KEYS.tone).catch(() => DEFAULT_THEME_SETTINGS.tone),
    orca.settings.get(THEME_SETTING_KEYS.brightness).catch(() => DEFAULT_THEME_SETTINGS.brightness),
    orca.settings.get(THEME_SETTING_KEYS.autoApply).catch(() => DEFAULT_THEME_SETTINGS.autoApply)
  ])
  return {
    tone: normalizeTone(rawTone),
    brightness: clampBrightness(rawBrightness),
    autoApply: typeof rawAutoApply === 'boolean' ? rawAutoApply : DEFAULT_THEME_SETTINGS.autoApply
  }
}

/**
 * Generates contrast-safe theme artifacts from the current plugin settings and publishes them
 * to Orca desktop via `appearance.read` -> `appearance.apply` (with one conflict retry).
 *
 * @param {OrcaWorkerApi} orca - Orca worker API handle.
 * @returns {Promise<string>} Human-readable summary of applied tone and brightness.
 */
async function applyConfiguredBrightness(orca: OrcaWorkerApi): Promise<string> {
  const { tone, brightness } = await readThemeSettings(orca)
  const { appJson, terminalJson } = generateThemeArtifacts({ tone, brightness })

  for (let attempt = 0; attempt < 2; attempt++) {
    const { revision } = await orca.host.call('appearance.read')
    try {
      await orca.host.call('appearance.apply', {
        expectedRevision: revision,
        app: appJson,
        terminal: terminalJson
      })
      const toneLabel = tone === 'dracula' ? 'Dracula 蓝灰' : 'GitLab 暖中灰'
      return `已应用 Dracula Plus（${toneLabel} · 亮度 ${brightness}%）`
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : ''
      if (code === 'conflict' && attempt === 0) {
        continue
      }
      throw err
    }
  }
  return `已应用 Dracula Plus（亮度 ${brightness}%）`
}

/**
 * Activates the Dracula Plus worker and registers HTML-to-vector-PDF, review-notes,
 * and live brightness adjustment handlers.
 *
 * @param {OrcaWorkerApi} orca - Orca plugin worker API handle.
 */
export default function activate(orca: OrcaWorkerApi): void {
  // Keep status bar item unobtrusively hidden while using it to keep settings listener warm.
  void orca.host
    .call('statusBar.update', { id: BRIGHTNESS_STATUS_BAR_ID, visible: false })
    .catch(() => undefined)

  let applyTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleThemeApply = (): void => {
    if (applyTimer) clearTimeout(applyTimer)
    applyTimer = setTimeout(() => {
      applyTimer = null
      void readThemeSettings(orca)
        .then((cfg) => (cfg.autoApply ? applyConfiguredBrightness(orca) : null))
        .then((msg) => {
          if (msg) orca.log(msg)
        })
        .catch((err) => {
          orca.log(`Failed to apply custom brightness: ${err instanceof Error ? err.message : String(err)}`)
        })
    }, APPEARANCE_APPLY_DEBOUNCE_MS)
  }

  orca.settings.onDidChange((change) => {
    if (
      change.key === THEME_SETTING_KEYS.tone ||
      change.key === THEME_SETTING_KEYS.brightness ||
      change.key === THEME_SETTING_KEYS.autoApply
    ) {
      scheduleThemeApply()
    }
  })

  orca.commands.register(APPLY_BRIGHTNESS_COMMAND_ID, async () => {
    return applyConfiguredBrightness(orca)
  })

  orca.panels.handle(RPC_METHODS.pdfBegin, () => {
    pruneSessions()
    const id = randomUUID()
    sessions.set(id, {
      id,
      htmlParts: [],
      htmlBytes: 0,
      pdfBase64: null,
      updatedAt: Date.now()
    })
    return { sessionId: id }
  })

  orca.panels.handle(RPC_METHODS.pdfAppendHtml, (input) => {
    const payload = input as { sessionId?: string; chunk?: string } | undefined
    const session = requireSession(payload?.sessionId)
    const chunk = typeof payload?.chunk === 'string' ? payload.chunk : ''
    const chunkBytes = Buffer.byteLength(chunk, 'utf8')
    if (session.htmlBytes + chunkBytes > MAX_HTML_BYTES) {
      sessions.delete(session.id)
      throw new Error('Document exceeds maximum HTML export size')
    }
    session.htmlParts.push(chunk)
    session.htmlBytes += chunkBytes
    return { receivedBytes: session.htmlBytes }
  })

  orca.panels.handle(RPC_METHODS.pdfRender, async (input, context) => {
    const payload = input as { sessionId?: string } | undefined
    const session = requireSession(payload?.sessionId)
    const fullHtml = session.htmlParts.join('')
    session.htmlParts = []

    const pdfBytes = await renderHtmlToVectorPdf(fullHtml, { signal: context.signal })
    const pdfBase64 = pdfBytes.toString('base64')
    session.pdfBase64 = pdfBase64
    session.updatedAt = Date.now()

    const totalChunks = Math.max(1, Math.ceil(pdfBase64.length / PDF_BASE64_CHUNK_CHARS))
    return {
      totalChunks,
      totalBytes: pdfBytes.length
    }
  })

  orca.panels.handle(RPC_METHODS.pdfReadChunk, (input) => {
    const payload = input as { sessionId?: string; index?: number } | undefined
    const session = requireSession(payload?.sessionId)
    if (session.pdfBase64 === null) {
      throw new Error('PDF has not been rendered yet')
    }
    const index = typeof payload?.index === 'number' && Number.isInteger(payload.index) ? payload.index : -1
    if (index < 0) {
      throw new Error('Invalid PDF chunk index')
    }
    const start = index * PDF_BASE64_CHUNK_CHARS
    const chunk = session.pdfBase64.slice(start, start + PDF_BASE64_CHUNK_CHARS)
    return { chunk }
  })

  orca.panels.handle(RPC_METHODS.pdfCleanup, (input) => {
    const payload = input as { sessionId?: string } | undefined
    if (typeof payload?.sessionId === 'string') {
      sessions.delete(payload.sessionId)
    }
    return { ok: true }
  })

  orca.panels.handle(RPC_METHODS.notesLoad, async (input) => {
    const payload = input as { key?: string } | undefined
    const key = typeof payload?.key === 'string' ? payload.key : ''
    if (!key) return { record: null }
    try {
      const value = await orca.storage.get(key)
      return { record: value ?? null }
    } catch {
      return { record: null }
    }
  })

  orca.panels.handle(RPC_METHODS.notesSave, async (input) => {
    const payload = input as { key?: string; record?: JsonValue } | undefined
    const key = typeof payload?.key === 'string' ? payload.key : ''
    if (!key) return { ok: false }
    if (payload?.record === null || payload?.record === undefined) {
      await orca.storage.delete(key)
    } else {
      await orca.storage.set(key, payload.record)
    }
    return { ok: true }
  })

  orca.panels.handle(RPC_METHODS.notesListTargets, async (_input, context) => {
    const activeWorkspaceId = await readActiveWorkspaceId(orca)
    return listSendTargets(activeWorkspaceId, context.signal)
  })

  orca.panels.handle(RPC_METHODS.notesSend, async (input, context) => {
    const payload = input as
      | { target?: SendTargetRequest; notesText?: string; subject?: string }
      | undefined
    if (!payload?.target || typeof payload.notesText !== 'string') {
      throw new Error('Invalid notes send payload')
    }
    const activeWorkspaceId = await readActiveWorkspaceId(orca)
    return sendNotesToTarget({
      target: payload.target,
      notesText: payload.notesText,
      subject: typeof payload.subject === 'string' ? payload.subject : 'Markdown review notes',
      activeWorkspaceId,
      signal: context.signal
    })
  })

  orca.panels.handle(RPC_METHODS.imageResolve, async (input, context) => {
    const payload = input as
      | {
          docKey?: string
          rawSrc?: string
          relativeSrcList?: string[]
          docPrefix?: string
          docLength?: number
        }
      | undefined
    const rawSrc = typeof payload?.rawSrc === 'string' ? payload.rawSrc : ''
    if (!rawSrc) {
      return { found: false }
    }
    const workspacePaths = await readLocalWorkspacePaths(orca)
    const result = await resolveAndBufferLocalImage({
      docKey: typeof payload?.docKey === 'string' ? payload.docKey : '',
      rawSrc,
      relativeSrcList: Array.isArray(payload?.relativeSrcList)
        ? payload.relativeSrcList.filter((item): item is string => typeof item === 'string')
        : [],
      docPrefix: typeof payload?.docPrefix === 'string' ? payload.docPrefix : '',
      docLength: typeof payload?.docLength === 'number' && Number.isFinite(payload.docLength) ? payload.docLength : 0,
      workspacePaths,
      signal: context.signal
    })
    if (!result.found) {
      return { found: false }
    }
    return {
      found: true,
      imageId: result.imageId ?? null,
      mimeType: result.mimeType,
      inlineBase64: result.inlineBase64 ?? null,
      totalChunks: result.totalChunks,
      totalBytes: result.totalBytes
    }
  })

  orca.panels.handle(RPC_METHODS.imageReadChunk, (input) => {
    const payload = input as { imageId?: string; index?: number } | undefined
    const imageId = typeof payload?.imageId === 'string' ? payload.imageId : ''
    const index = typeof payload?.index === 'number' ? payload.index : -1
    return readLocalImageChunk(imageId, index)
  })

  orca.panels.handle(RPC_METHODS.imageCleanup, (input) => {
    const payload = input as { imageId?: string } | undefined
    if (typeof payload?.imageId === 'string') {
      cleanupLocalImageTransfer(payload.imageId)
    }
    return { ok: true }
  })
}
