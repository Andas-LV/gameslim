import { open, readFile, rename, rm, stat, statfs } from 'node:fs/promises'
import { parse } from 'node:path'
import { constants, zstdCompress } from 'node:zlib'
import { promisify } from 'node:util'
import type { ModeId, Support } from '../shared/types'
import { powershell, run } from './exec'
import { TEMP_SUFFIX, sizeOnDisk, type FileInfo } from './scan'

export interface Backend {
  /** Whether lstat reports the compressed size. */
  measuresDisk: boolean
  /** Extra free space needed on the game's disk while working. */
  rewritesFiles: boolean
  support(path: string): Promise<Support>
  /** Size on disk that the sample file would take in this mode. */
  measure(sample: string, mode: ModeId): Promise<number>
  /** Both return how many files could not be processed. */
  compress(files: FileInfo[], mode: ModeId): Promise<number>
  restore(files: FileInfo[]): Promise<number>
}

/* ---------- Windows: NTFS "CompactOS" compression through the built-in compact.exe ---------- */

const WIN_ALGO: Record<ModeId, string> = { fast: 'xpress8k', balanced: 'xpress16k', max: 'lzx' }
const driveFormats = new Map<string, string>()

const windows: Backend = {
  measuresDisk: true,
  rewritesFiles: false,
  async support(path) {
    const drive = parse(path).root
    let fs = driveFormats.get(drive)
    if (fs === undefined) {
      const letter = /^[a-z]:/i.exec(drive)?.[0]
      fs = letter ? (await powershell(`([IO.DriveInfo]'${letter}').DriveFormat`)).stdout.trim() : 'network'
      driveFormats.set(drive, fs)
    }
    const ok = fs === 'NTFS'
    return { ok, fs, reason: ok ? null : 'filesystem', modes: ok ? ['fast', 'balanced', 'max'] : [] }
  },
  async measure(sample, mode) {
    await run('compact.exe', ['/c', '/f', `/exe:${WIN_ALGO[mode]}`, sample])
    return sizeOnDisk(sample)
  },
  async compress(files, mode) {
    const { code } = await run('compact.exe', ['/c', '/a', '/i', '/f', `/exe:${WIN_ALGO[mode]}`, ...files.map((f) => f.path)])
    return code === 0 ? 0 : countLocked(files)
  },
  async restore(files) {
    await run('compact.exe', ['/u', '/a', '/i', '/exe', ...files.map((f) => f.path)])
    let failed = 0
    for (const f of files) if ((await sizeOnDisk(f.path).catch(() => 0)) < f.size) failed++
    return failed
  }
}

async function countLocked(files: FileInfo[]): Promise<number> {
  let failed = 0
  for (const f of files) {
    const handle = await open(f.path, 'r+').catch(() => null)
    if (handle) await handle.close()
    else failed++
  }
  return failed
}

/* ---------- Shared by macOS and Linux: replace a file with a verified copy ---------- */

async function sameContent(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([open(a, 'r'), open(b, 'r')])
  try {
    const p = Buffer.allocUnsafe(1 << 20)
    const q = Buffer.allocUnsafe(1 << 20)
    for (;;) {
      const [m, n] = await Promise.all([x.read(p, 0, p.length), y.read(q, 0, q.length)])
      if (m.bytesRead !== n.bytesRead || p.compare(q, 0, n.bytesRead, 0, m.bytesRead) !== 0) return false
      if (m.bytesRead === 0) return true
    }
  } finally {
    await Promise.all([x.close(), y.close()])
  }
}

/** The original stays untouched until the copy is proven identical; rename then swaps them atomically. */
export async function replaceWithCopy(path: string, copy: (from: string, to: string) => Promise<unknown>, onlyIfSmaller: boolean): Promise<boolean> {
  const temp = path + TEMP_SUFFIX
  try {
    const before = await stat(path)
    await copy(path, temp)
    if (onlyIfSmaller && (await sizeOnDisk(temp)) >= before.blocks * 512) return true
    if (!(await sameContent(path, temp))) return false
    const after = await stat(path)
    if (after.mtimeMs !== before.mtimeMs || after.size !== before.size) return false
    await rename(temp, path)
    return true
  } catch {
    return false
  } finally {
    await rm(temp, { force: true })
  }
}

async function replaceAll(files: FileInfo[], copy: (from: string, to: string) => Promise<unknown>, onlyIfSmaller: boolean) {
  let failed = 0
  for (const f of files) if (!(await replaceWithCopy(f.path, copy, onlyIfSmaller))) failed++
  return failed
}

const tool = async (cmd: string, args: string[]) => {
  const { code, stderr } = await run(cmd, args)
  if (code !== 0) throw new Error(stderr || `${cmd} exited with ${code}`)
}

/* ---------- macOS: APFS/HFS+ transparent compression through the built-in ditto ---------- */

const mac: Backend = {
  measuresDisk: true,
  rewritesFiles: true,
  async support(path) {
    const { stdout } = await run('stat', ['-f', '%Sd', path])
    const mounts = (await run('mount', [])).stdout
    const line = mounts.split('\n').find((l) => l.startsWith(`/dev/${stdout.trim()} `))
    const fs = line?.match(/\((\w+)/)?.[1] ?? 'unknown'
    const ok = fs === 'apfs' || fs === 'hfs'
    return { ok, fs: fs.toUpperCase(), reason: ok ? null : 'filesystem', modes: ok ? ['max'] : [] }
  },
  async measure(sample) {
    const packed = `${sample}.packed`
    try {
      await tool('ditto', ['--hfsCompression', sample, packed])
      return await sizeOnDisk(packed)
    } finally {
      await rm(packed, { force: true })
    }
  },
  compress: (files) => replaceAll(files, (a, b) => tool('ditto', ['--hfsCompression', a, b]), true),
  restore: (files) => replaceAll(files, (a, b) => tool('ditto', ['--nohfsCompression', '--nopreserveHFSCompression', a, b]), false)
}

/* ---------- Linux: Btrfs zstd compression ---------- */

const BTRFS_MAGIC = 0x9123683e
const FS_NAMES: Record<number, string> = { [BTRFS_MAGIC]: 'Btrfs', 0xef53: 'ext4', 0x58465342: 'XFS', 0x5346544e: 'NTFS', 0x7366746e: 'NTFS', 0x2011bab0: 'exFAT', 0xf2f52010: 'F2FS' }

/** Btrfs packs 128 KB at a time and keeps the original when packing does not help. */
export async function btrfsEstimate(data: Buffer): Promise<number> {
  const BLOCK = 128 * 1024
  const SECTOR = 4096
  const zstd = promisify(zstdCompress)
  let total = 0
  for (let i = 0; i < data.length; i += BLOCK) {
    const raw = data.subarray(i, i + BLOCK)
    const packed = await zstd(raw, { params: { [constants.ZSTD_c_compressionLevel]: 3 } })
    const round = (n: number) => Math.ceil(n / SECTOR) * SECTOR
    total += Math.min(round(raw.length), round(packed.length))
  }
  return total
}

const linux: Backend = {
  measuresDisk: false,
  rewritesFiles: false,
  async support(path) {
    const type = (await statfs(path)).type
    const fs = FS_NAMES[type] ?? `0x${type.toString(16)}`
    if (type !== BTRFS_MAGIC) return { ok: false, fs, reason: 'filesystem', modes: [] }
    const ready = await run('btrfs', ['--version']).then((r) => r.code === 0, () => false)
    return { ok: ready, fs, reason: ready ? null : 'missing-tool', modes: ready ? ['max'] : [] }
  },
  measure: async (sample) => btrfsEstimate(await readFile(sample)),
  async compress(files) {
    const { code } = await run('btrfs', ['filesystem', 'defragment', '-f', '-czstd', ...files.map((f) => f.path)])
    return code === 0 ? 0 : countLocked(files)
  },
  restore: (files) => replaceAll(files, (a, b) => tool('cp', ['-p', '--reflink=never', a, b]), false)
}

export const backend: Backend = process.platform === 'win32' ? windows : process.platform === 'darwin' ? mac : linux
