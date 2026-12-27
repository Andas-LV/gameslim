import { mkdtemp, rm, statfs } from 'node:fs/promises'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Analysis, LastRun, ModeId, Progress } from '../shared/types'
import { backend } from './backend'
import { run } from './exec'
import { AppError } from './errors'
import { isRunning } from './safety'
import { isEligible, scan, sizeOnDisk, takeSample, type FileInfo, type Scan } from './scan'

type Report = (p: Pick<Progress, 'phase' | 'done' | 'total' | 'freed'>) => void

export interface Target { path: string; buildId: string | null }

const sum = (files: FileInfo[], key: 'size' | 'onDisk') => files.reduce((n, f) => n + f[key], 0)
const freeSpace = async (path: string) => {
  const s = await statfs(path)
  return s.bavail * s.bsize
}

async function scanGame(path: string, signal: AbortSignal): Promise<Scan> {
  const found = await scan(path, signal).catch((e) => {
    if (signal.aborted) throw e
    throw new AppError('not-found')
  })
  if (!found.files.length) throw new AppError('empty')
  return found
}

/** Predicts the result on a small copied sample. The game itself is only read. */
export async function analyze(game: Target, report: Report, signal: AbortSignal): Promise<Analysis> {
  report({ phase: 'scan', done: 0, total: 0, freed: 0 })
  const found = await scanGame(game.path, signal)
  const support = await backend.support(game.path)
  const result: Analysis = {
    at: Date.now(),
    buildId: game.buildId,
    files: found.files.length,
    logical: found.logical,
    onDisk: found.onDisk,
    onDiskKnown: backend.measuresDisk,
    estimates: {},
    directStorage: found.directStorage,
    support
  }
  if (!support.ok) return result

  const eligible = found.files.filter(isEligible)
  const rest = found.logical - sum(eligible, 'size')
  const dir = await mkdtemp(join(tmpdir(), 'gameslim-'))
  try {
    const sample = join(dir, 'sample.bin')
    const size = await takeSample(eligible, sample, (done, total) => report({ phase: 'sample', done, total, freed: 0 }), signal)
    for (const [i, mode] of support.modes.entries()) {
      signal.throwIfAborted()
      report({ phase: 'measure', done: i, total: support.modes.length, freed: 0 })
      const ratio = size ? Math.min(1, (await backend.measure(sample, mode)) / size) : 1
      result.estimates[mode] = Math.round(rest + sum(eligible, 'size') * ratio)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  return result
}

/** Groups files so one tool launch handles many small files but progress still moves on big ones. */
export function batches(files: FileInfo[]): FileInfo[][] {
  const out: FileInfo[][] = []
  let bytes = Infinity
  let chars = 0
  for (const f of files) {
    // Windows allows about 32,000 characters in one command line.
    if (bytes + f.size > 64 * 2 ** 20 || chars + f.path.length > 20_000 || out[out.length - 1]!.length >= 100) {
      out.push([])
      bytes = 0
      chars = 0
    }
    out[out.length - 1]!.push(f)
    bytes += f.size
    chars += f.path.length + 3
  }
  return out
}

/**
 * Compresses or restores every file. Aborting never interrupts a tool half way:
 * running batches finish, the remaining ones do not start.
 */
export async function processGame(game: Target, mode: ModeId | null, report: Report, signal: AbortSignal): Promise<LastRun> {
  report({ phase: 'scan', done: 0, total: 0, freed: 0 })
  const support = await backend.support(game.path).catch(() => { throw new AppError('not-found') })
  if (!support.ok || (mode && !support.modes.includes(mode))) throw new AppError('unsupported')
  if (await isRunning(game.path)) throw new AppError('running')
  const found = await scanGame(game.path, signal)
  // Copies left by a crash; the originals next to them are intact.
  for (const file of found.leftovers) await rm(file, { force: true })

  const restoring = mode === null
  const files = found.files.filter((f) => (restoring ? !backend.measuresDisk || f.onDisk < f.size : isEligible(f)))
  const workers = Math.max(1, Math.min(3, Math.floor(availableParallelism() / 3)))
  const largest = files.reduce((n, f) => Math.max(n, f.size), 0)
  const growth = restoring ? (backend.measuresDisk ? sum(files, 'size') - sum(files, 'onDisk') : found.logical) : 0
  const needed = growth + (backend.rewritesFiles || restoring ? largest * workers : 0)
  if (needed && (await freeSpace(game.path)) < needed + 2 ** 30) throw new AppError('no-space')

  // Pending writes would distort the free space reading on file systems where it is our only measure.
  const flush = () => (backend.measuresDisk ? null : run('sync', []))
  await flush()
  const freeBefore = await freeSpace(game.path)
  const total = sum(files, 'size')
  const queue = batches(files)
  let done = 0
  let freed = 0
  let failed = 0
  report({ phase: 'work', done, total, freed })
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (queue.length && !signal.aborted) {
        const batch = queue.shift()!
        failed += restoring ? await backend.restore(batch) : await backend.compress(batch, mode)
        for (const f of batch) {
          done += f.size
          if (backend.measuresDisk) freed += f.onDisk - (await sizeOnDisk(f.path).catch(() => f.onDisk))
        }
        report({ phase: 'work', done, total, freed })
      }
    })
  )
  // Btrfs does not reveal compressed sizes, so the change in free space is the closest answer.
  await flush()
  if (!backend.measuresDisk) freed = (await freeSpace(game.path)) - freeBefore
  return {
    at: Date.now(),
    buildId: game.buildId,
    mode,
    action: restoring ? 'restore' : 'compress',
    before: found.onDisk,
    after: found.onDisk - freed,
    stopped: signal.aborted,
    failed
  }
}
