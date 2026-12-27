import { lstat, open, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'

export interface FileInfo { path: string; size: number; onDisk: number }
export interface Scan { files: FileInfo[]; logical: number; onDisk: number; directStorage: boolean; leftovers: string[] }

export const TEMP_SUFFIX = '.gameslim-tmp'
/** Smaller files already fit in one disk cluster. */
export const MIN_SIZE = 4097

/** Formats that are compressed by design; a second pass only costs time. */
const PACKED = new Set(
  '.7z .aac .avi .bik .bk2 .br .cab .flac .gif .gz .jpeg .jpg .lz4 .m4a .m4v .mkv .mov .mp3 .mp4 .ogg .ogv .opus .png .rar .usm .webm .webp .wem .wmv .xz .zip .zst'.split(' ')
)

export const isEligible = (f: FileInfo) => f.size >= MIN_SIZE && !PACKED.has(extname(f.path).toLowerCase())

export async function sizeOnDisk(path: string): Promise<number> {
  return (await lstat(path)).blocks * 512
}

/** Lists real files only: links are skipped so nothing outside the folder is ever touched. */
export async function scan(root: string, signal?: AbortSignal): Promise<Scan> {
  const result: Scan = { files: [], logical: 0, onDisk: 0, directStorage: false, leftovers: [] }
  const queue = [root]
  while (queue.length) {
    signal?.throwIfAborted()
    const dir = queue.pop()!
    const entries = await readdir(dir, { withFileTypes: true }).catch((e) => {
      if (dir === root) throw e
      return []
    })
    const files: string[] = []
    for (const e of entries) {
      const path = join(dir, e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) queue.push(path)
      else if (e.isFile()) {
        if (e.name.endsWith(TEMP_SUFFIX)) result.leftovers.push(path)
        else files.push(path)
        if (e.name.toLowerCase() === 'dstorage.dll') result.directStorage = true
      }
    }
    for (let i = 0; i < files.length; i += 64) {
      const stats = await Promise.all(files.slice(i, i + 64).map(async (path) => ({ path, s: await lstat(path).catch(() => null) })))
      for (const { path, s } of stats) {
        if (!s) continue
        const info = { path, size: s.size, onDisk: s.blocks * 512 }
        result.files.push(info)
        result.logical += info.size
        result.onDisk += info.onDisk
      }
    }
  }
  return result
}

const CHUNK = 1024 * 1024
export const SAMPLE_CHUNKS = 256

/**
 * Copies evenly spread 1 MB pieces into `target`. The files are treated as one long stream, so every
 * byte has the same chance to be picked and many small files weigh as much as one big file.
 */
export async function takeSample(
  files: FileInfo[], target: string, onProgress: (done: number, total: number) => void,
  signal?: AbortSignal, random: () => number = Math.random
): Promise<number> {
  const total = files.reduce((n, f) => n + f.size, 0)
  const all = total <= SAMPLE_CHUNKS * CHUNK
  const count = all ? Math.ceil(total / CHUNK) : SAMPLE_CHUNKS
  const step = total / count
  const out = await open(target, 'w')
  const buf = Buffer.allocUnsafe(CHUNK)
  let written = 0
  let index = 0
  let fileStart = 0
  try {
    for (let i = 0; i < count; i++) {
      signal?.throwIfAborted()
      let pos = all ? i * CHUNK : Math.floor(i * step + random() * (step - CHUNK))
      let want = Math.min(CHUNK, total - pos)
      while (index < files.length && pos >= fileStart + files[index]!.size) fileStart += files[index++]!.size
      let j = index
      let start = fileStart
      while (want > 0 && j < files.length) {
        const file = files[j]!
        const n = Math.min(want, start + file.size - pos)
        const handle = await open(file.path, 'r').catch(() => null)
        if (handle) {
          try {
            const { bytesRead } = await handle.read(buf, 0, n, pos - start)
            await out.write(buf, 0, bytesRead)
            written += bytesRead
          } finally {
            await handle.close()
          }
        }
        pos += n
        want -= n
        start += file.size
        j++
      }
      onProgress(i + 1, count)
    }
  } finally {
    await out.close()
  }
  return written
}
