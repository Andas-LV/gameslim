export type ModeId = 'fast' | 'balanced' | 'max'
export type Platform = 'win32' | 'darwin' | 'linux'
export type Source = 'steam' | 'epic' | 'folder'

export interface Game {
  id: string
  name: string
  source: Source
  path: string
  /** Changes when the store updates the game, which undoes compression of the changed files. */
  buildId: string | null
  /** Size the store reports; shown until the folder has been measured. */
  declaredSize: number | null
  updating: boolean
  coverUrl: string | null
}

export interface Analysis {
  at: number
  buildId: string | null
  files: number
  logical: number
  onDisk: number
  /** Btrfs hides the compressed size from ordinary programs. */
  onDiskKnown: boolean
  /** Predicted size on disk for each mode this system offers. */
  estimates: Partial<Record<ModeId, number>>
  directStorage: boolean
  support: Support
}

export interface LastRun {
  at: number
  buildId: string | null
  mode: ModeId | null
  action: 'compress' | 'restore'
  before: number
  after: number
  stopped: boolean
  failed: number
}

export interface GameRecord {
  analysis?: Analysis
  lastRun?: LastRun
}

export interface Support {
  ok: boolean
  fs: string
  reason: 'filesystem' | 'missing-tool' | null
  modes: ModeId[]
}

export interface Progress {
  gameId: string
  kind: 'analyze' | 'compress' | 'restore'
  phase: 'scan' | 'sample' | 'measure' | 'work'
  done: number
  total: number
  /** Bytes given back so far (negative while restoring). */
  freed: number
  stopping: boolean
}

export type ErrorCode =
  | 'busy' | 'running' | 'not-found' | 'unsupported' | 'empty'
  | 'protected-folder' | 'no-space' | 'cancelled' | 'unknown'

export type Result<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; detail?: string }

export interface Snapshot {
  platform: Platform
  games: Game[]
  records: Record<string, GameRecord>
  lang: 'ru' | 'en' | null
}

export interface Api {
  load(): Promise<Result<Snapshot>>
  addFolder(): Promise<Result<Game | null>>
  forgetFolder(id: string): Promise<Result<null>>
  analyze(id: string): Promise<Result<GameRecord>>
  compress(id: string, mode: ModeId): Promise<Result<GameRecord>>
  restore(id: string): Promise<Result<GameRecord>>
  stop(): Promise<Result<null>>
  openFolder(id: string): Promise<Result<null>>
  setLang(lang: 'ru' | 'en'): Promise<Result<null>>
  onProgress(cb: (p: Progress) => void): () => void
}
