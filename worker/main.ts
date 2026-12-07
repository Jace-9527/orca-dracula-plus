import { randomUUID } from 'node:crypto'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { renderHtmlToVectorPdf } from './chrome-pdf'
import { listSendTargets, sendNotesToTarget, type SendTargetRequest } from './orca-agents'

/** Maximum number of concurrent PDF transfer sessions kept in worker memory. */
const MAX_ACTIVE_SESSIONS = 4

/** Session expiration window in milliseconds to prevent stale buffers from leaking memory. */
const SESSION_TTL_MS = 120_000

/** Maximum cumulative HTML payload size accepted per PDF export session (32 MiB). */
const MAX_HTML_BYTES = 32 * 1024 * 1024

/** Base64 chunk length returned per `pdf.readChunk` call (safely below Orca's 64 KiB bridge limit). */
const PDF_BASE64_CHUNK_CHARS = 36_000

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
  notesSend: 'notes.send'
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
 * Activates the Dracula Plus worker and registers HTML-to-vector-PDF and review-notes RPC handlers.
 *
 * @param {OrcaWorkerApi} orca - Orca plugin worker API handle.
 */
export default function activate(orca: OrcaWorkerApi): void {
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
}
