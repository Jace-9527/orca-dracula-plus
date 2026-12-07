import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Environment variable allowing users to override the Orca CLI binary path. */
export const ORCA_CLI_ENV_VAR = 'ORCA_CLI_PATH'

/** Candidate locations of the official Orca CLI binary across macOS/Linux/PATH. */
const ORCA_CLI_CANDIDATES: readonly string[] = [
  '/Applications/Orca.app/Contents/Resources/bin/orca',
  '/usr/local/bin/orca',
  '/opt/homebrew/bin/orca',
  'orca'
]

/** Timeout in milliseconds for Orca CLI read/list commands. */
const ORCA_CLI_READ_TIMEOUT_MS = 10_000

/** Timeout in milliseconds for Orca CLI send/launch commands. */
const ORCA_CLI_SEND_TIMEOUT_MS = 20_000

/** Maximum stdout/stderr buffer size in bytes for Orca CLI calls. */
const ORCA_CLI_MAX_OUTPUT_BYTES = 4 * 1024 * 1024

/** Maximum number of existing agent sessions displayed in the send dropdown. */
const MAX_LISTED_SESSIONS = 20

/** Sender identifier passed to `orca orchestration send` when delivering review notes. */
const NOTE_SENDER_HANDLE = 'dracula-preview'

export interface ExistingAgentTarget {
  /** Target delivery channel kind: Orca native chat session or live terminal agent. */
  kind: 'chat' | 'terminal'
  /** Unique target handle (`orcaSessionId` for chat, terminal handle for terminal). */
  id: string
  /** Human-readable chat or terminal title. */
  title: string
  /** Agent provider identifier (e.g. `antigravity`, `claude`, `codex`). */
  agent: string
  /** Current agent status (`working`, `done`, `waiting`, `blocked`, etc.). */
  state: string
  /** Workspace ID that owns this session, if reported by Orca. */
  worktreeId: string | null
  /** Short workspace/repo label for disambiguating cross-workspace chats. */
  workspaceLabel: string
  /** True when this session belongs to the currently focused Orca workspace. */
  inActiveWorkspace: boolean
  /** Last activity epoch timestamp in milliseconds. */
  updatedAt: number | null
}

export interface InstalledAgentOption {
  /** Agent identifier accepted by `orca agent launch --agent`. */
  id: string
  /** Human-readable agent name. */
  name: string
  /** Whether this agent is the user's default in Orca. */
  isDefault: boolean
}

export interface SendTargetsPayload {
  /** Focused workspace ID resolved from Orca host context, or null. */
  activeWorkspaceId: string | null
  /** Existing chat/terminal targets ordered with the active workspace first. */
  sessions: ExistingAgentTarget[]
  /** Installed agent CLIs/chats available to launch as a new agent. */
  installedAgents: InstalledAgentOption[]
}

export type SendTargetRequest =
  | { kind: 'chat'; id: string }
  | { kind: 'terminal'; id: string }
  | { kind: 'new-agent'; agent: string }

/**
 * Resolves the official Orca CLI binary path on this host.
 *
 * @returns {string} Executable path or command name.
 */
export function resolveOrcaCliPath(): string {
  const envPath = (process.env[ORCA_CLI_ENV_VAR] ?? '').trim()
  if (envPath && existsSync(envPath)) {
    return envPath
  }
  for (const candidate of ORCA_CLI_CANDIDATES) {
    if (candidate === 'orca' || existsSync(candidate)) {
      return candidate
    }
  }
  return 'orca'
}

/**
 * Runs an Orca CLI command and parses its `--json` output envelope.
 *
 * @param {string[]} args - CLI arguments (must include `--json`).
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options] - Execution limits.
 * @returns {Promise<Record<string, unknown>>} Parsed `result` object from the CLI envelope.
 */
async function runOrcaJsonCommand(
  args: string[],
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<Record<string, unknown>> {
  const cli = resolveOrcaCliPath()
  const { stdout } = await execFileAsync(cli, args, {
    timeout: options.timeoutMs ?? ORCA_CLI_READ_TIMEOUT_MS,
    maxBuffer: ORCA_CLI_MAX_OUTPUT_BYTES,
    signal: options.signal
  })

  const parsed = JSON.parse(stdout) as {
    ok?: boolean
    result?: Record<string, unknown>
    error?: { message?: string }
  }
  if (!parsed?.ok) {
    throw new Error(parsed?.error?.message || 'Orca CLI command returned an error')
  }
  return parsed.result ?? {}
}

/**
 * Runs an Orca CLI command while streaming `stdinText` to standard input (used for `--body-file -`).
 *
 * @param {string[]} args - CLI arguments.
 * @param {string} stdinText - UTF-8 text piped to stdin.
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options] - Execution limits.
 * @returns {Promise<Record<string, unknown>>} Parsed `result` object from the CLI envelope.
 */
function runOrcaJsonCommandWithStdin(
  args: string[],
  stdinText: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<Record<string, unknown>> {
  const cli = resolveOrcaCliPath()
  const timeoutMs = options.timeoutMs ?? ORCA_CLI_SEND_TIMEOUT_MS

  return new Promise((resolve, reject) => {
    const child = spawn(cli, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      signal: options.signal
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGTERM')
      reject(new Error('Orca CLI send timed out'))
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk))

    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim()
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim()

      try {
        const parsed = JSON.parse(stdout) as {
          ok?: boolean
          result?: Record<string, unknown>
          error?: { message?: string }
        }
        if (parsed?.ok) {
          resolve(parsed.result ?? {})
          return
        }
        reject(new Error(parsed?.error?.message || stderr || `Orca CLI exited with code ${code}`))
      } catch {
        if (code === 0) {
          resolve({})
          return
        }
        reject(new Error(stderr || stdout || `Orca CLI exited with code ${code}`))
      }
    })

    child.stdin.end(stdinText, 'utf8')
  })
}

/**
 * Normalizes and sorts raw `orca agent list --json` entries so active workspace sessions
 * appear first (newest first), matching Orca's native "发送注释至" menu ordering.
 *
 * @param {unknown[]} rawAgents - Raw `agents` array returned by `orca agent list --json`.
 * @param {string | null} activeWorkspaceId - Focused workspace ID, if known.
 * @returns {ExistingAgentTarget[]} Sorted list of selectable existing targets.
 */
export function normalizeAgentTargets(
  rawAgents: unknown[],
  activeWorkspaceId: string | null
): ExistingAgentTarget[] {
  const targets: ExistingAgentTarget[] = []

  for (const item of rawAgents) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const kind = rec.kind === 'terminal' ? 'terminal' : 'chat'
    const id =
      kind === 'chat'
        ? typeof rec.orcaSessionId === 'string'
          ? rec.orcaSessionId
          : ''
        : typeof rec.terminalHandle === 'string'
          ? rec.terminalHandle
          : typeof rec.terminalId === 'string'
            ? rec.terminalId
            : typeof rec.handle === 'string'
              ? rec.handle
              : ''
    if (!id) continue

    const worktreeId = typeof rec.worktreeId === 'string' ? rec.worktreeId : null
    const repo = typeof rec.repo === 'string' ? rec.repo : ''
    const workspace = typeof rec.workspace === 'string' ? rec.workspace : ''
    const workspaceLabel = [repo, workspace].filter(Boolean).join(' · ')
    const title =
      typeof rec.title === 'string' && rec.title.trim()
        ? rec.title.trim()
        : workspaceLabel || id
    const agent = typeof rec.agent === 'string' && rec.agent ? rec.agent : 'agent'
    const state = typeof rec.state === 'string' && rec.state ? rec.state : 'idle'
    const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : null

    const inActiveWorkspace =
      Boolean(activeWorkspaceId) &&
      worktreeId !== null &&
      (worktreeId === activeWorkspaceId || worktreeId.startsWith(`${activeWorkspaceId}::`))

    targets.push({
      kind,
      id,
      title,
      agent,
      state,
      worktreeId,
      workspaceLabel,
      inActiveWorkspace,
      updatedAt
    })
  }

  targets.sort((a, b) => {
    if (a.inActiveWorkspace !== b.inActiveWorkspace) {
      return a.inActiveWorkspace ? -1 : 1
    }
    return (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
  })

  return targets.slice(0, MAX_LISTED_SESSIONS)
}

/**
 * Fetches existing Orca chat/terminal agents and installed new-agent options in parallel.
 *
 * @param {string | null} activeWorkspaceId - Focused workspace ID from `workspace.readContext`.
 * @param {AbortSignal} [signal] - Optional abort signal.
 * @returns {Promise<SendTargetsPayload>} Structured targets for the preview dropdown.
 */
export async function listSendTargets(
  activeWorkspaceId: string | null,
  signal?: AbortSignal
): Promise<SendTargetsPayload> {
  const [agentsResult, installedResult] = await Promise.all([
    runOrcaJsonCommand(['agent', 'list', '--json'], { signal }).catch(() => ({ agents: [] })),
    runOrcaJsonCommand(['agent', 'installed', '--json'], { signal }).catch(() => ({ agents: [] }))
  ])

  const rawSessions = Array.isArray(agentsResult.agents) ? agentsResult.agents : []
  const sessions = normalizeAgentTargets(rawSessions, activeWorkspaceId)

  const rawInstalled = Array.isArray(installedResult.agents) ? installedResult.agents : []
  const installedAgents: InstalledAgentOption[] = rawInstalled
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => ({
      id: typeof entry.id === 'string' ? entry.id : '',
      name: typeof entry.name === 'string' ? entry.name : String(entry.id ?? ''),
      isDefault: entry.default === true
    }))
    .filter((entry) => Boolean(entry.id))
    .sort((a, b) => (a.isDefault === b.isDefault ? a.name.localeCompare(b.name) : a.isDefault ? -1 : 1))

  return {
    activeWorkspaceId,
    sessions,
    installedAgents
  }
}

/**
 * Delivers formatted Markdown review notes to an existing Orca chat, live terminal, or newly launched agent.
 *
 * @param {{
 *   target: SendTargetRequest,
 *   notesText: string,
 *   subject: string,
 *   activeWorkspaceId: string | null,
 *   signal?: AbortSignal
 * }} params - Target descriptor, formatted notes text, subject line, and workspace context.
 * @returns {Promise<{ delivered: true }>} Confirmation once Orca accepts the delivery.
 */
export async function sendNotesToTarget({
  target,
  notesText,
  subject,
  activeWorkspaceId,
  signal
}: {
  target: SendTargetRequest
  notesText: string
  subject: string
  activeWorkspaceId: string | null
  signal?: AbortSignal
}): Promise<{ delivered: true }> {
  if (!notesText.trim()) {
    throw new Error('No notes to send')
  }

  if (target.kind === 'chat') {
    const cleanSubject = subject.trim() || 'Markdown review notes'
    await runOrcaJsonCommandWithStdin(
      [
        'orchestration',
        'send',
        '--to',
        `orca_session_id:${target.id}`,
        '--from',
        NOTE_SENDER_HANDLE,
        '--subject',
        cleanSubject,
        '--type',
        'status',
        '--body-file',
        '-',
        '--json'
      ],
      notesText,
      { signal }
    )
    return { delivered: true }
  }

  if (target.kind === 'terminal') {
    await runOrcaJsonCommand(
      ['terminal', 'send', '--terminal', target.id, '--text', notesText, '--enter', '--json'],
      { timeoutMs: ORCA_CLI_SEND_TIMEOUT_MS, signal }
    )
    return { delivered: true }
  }

  const launchArgs = ['agent', 'launch', '--agent', target.agent, '--prompt', notesText, '--focus', '--json']
  if (activeWorkspaceId) {
    launchArgs.splice(4, 0, '--worktree', `id:${activeWorkspaceId}`)
  } else {
    launchArgs.splice(4, 0, '--worktree', 'active')
  }

  await runOrcaJsonCommand(launchArgs, { timeoutMs: ORCA_CLI_SEND_TIMEOUT_MS, signal })
  return { delivered: true }
}
