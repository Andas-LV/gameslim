import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { zstdCompress } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { backend, btrfsEstimate, replaceWithCopy } from '../src/core/backend'
import { batches, processGame } from '../src/core/engine'
import { steamGames } from '../src/core/library'
import { isProtected, isRunning } from '../src/core/safety'
import { scan, takeSample } from '../src/core/scan'
import { child, parseVdf, text } from '../src/core/vdf'
import { cycle, fingerprint, makeGame } from './scenario'

let dir: string
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'gameslim-test-')) })
afterAll(() => rm(dir, { recursive: true, force: true }))

// Btrfs results come from free disk space, so nothing else may write there meanwhile.
describe('compression cycle on this system', { concurrent: backend.measuresDisk }, () => {
  it('estimates, compresses and restores without changing a byte', async (ctx) => {
    if (!(await backend.support(dir)).ok) return ctx.skip()
    const root = join(dir, 'game')
    await makeGame(root)
    const r = await cycle(root)
    for (const s of r.steps) {
      expect(s.same, `${s.mode} keeps content`).toBe(true)
      expect(s.run.failed).toBe(0)
      expect(s.run.after).toBeLessThan(r.analysis.logical * 0.7)
      expect(Math.abs(s.estimate - s.run.after) / r.analysis.logical, `${s.mode} estimate`).toBeLessThan(0.05)
    }
    expect(r.restoredSame).toBe(true)
    expect(r.restore.failed).toBe(0)
    if (backend.measuresDisk) expect(r.restore.after).toBeGreaterThanOrEqual(r.analysis.logical)
  }, 120_000)

  it('starts nothing after a stop request', async (ctx) => {
    if (!(await backend.support(dir)).ok) return ctx.skip()
    const root = join(dir, 'stopped')
    await makeGame(root)
    const before = await fingerprint(root)
    const abort = new AbortController()
    const run = await processGame({ path: root, buildId: null }, 'max', (p) => p.phase === 'work' && abort.abort(), abort.signal)
    expect(run.stopped).toBe(true)
    if (backend.measuresDisk) expect(run.before - run.after).toBe(0)
    expect(await fingerprint(root)).toEqual(before)
  }, 60_000)
})

describe('replaceWithCopy', () => {
  it('keeps the original when the copy differs or fails', async () => {
    const file = join(dir, 'save.dat')
    await writeFile(file, 'precious')
    expect(await replaceWithCopy(file, (_, to) => writeFile(to, 'corrupt!'), false)).toBe(false)
    expect(await replaceWithCopy(file, () => Promise.reject(new Error('disk full')), false)).toBe(false)
    expect(await readFile(file, 'utf8')).toBe('precious')
    expect((await readdir(dir)).filter((f) => f.endsWith('.gameslim-tmp'))).toEqual([])
  })
})

describe('scan and sample', () => {
  it('does not follow links out of the folder', async () => {
    const root = join(dir, 'links')
    await mkdir(root)
    await mkdir(join(dir, 'outside'))
    await writeFile(join(dir, 'outside', 'private.txt'), 'x')
    await symlink(join(dir, 'outside'), join(root, 'link'), 'junction')
    expect((await scan(root)).files).toEqual([])
  })
  it('copies small folders completely, across file borders', async () => {
    const files = await Promise.all(['a', 'b', 'c'].map(async (c, i) => {
      const path = join(dir, `s-${c}`)
      const size = 700_000 + i
      await writeFile(path, c.repeat(size))
      return { path, size, onDisk: size }
    }))
    const target = join(dir, 'sample')
    expect(await takeSample(files, target, () => {})).toBe(2_100_003)
    expect(await readFile(target, 'utf8')).toBe('a'.repeat(700_000) + 'b'.repeat(700_001) + 'c'.repeat(700_002))
  })
  it('keeps command lines within the Windows limit', () => {
    const files = Array.from({ length: 1000 }, (_, i) => ({ path: 'C:\\' + 'x'.repeat(240) + i, size: 10, onDisk: 10 }))
    const all = batches(files)
    expect(all.flat()).toHaveLength(1000)
    for (const b of all) expect(b.map((f) => `"${f.path}"`).join(' ').length).toBeLessThan(31_000)
  })
  // zstd is built into Electron and Node 22.15+.
  it.skipIf(!zstdCompress)('estimates Btrfs sizes', async () => {
    expect(await btrfsEstimate(Buffer.alloc(1 << 20))).toBe(8 * 4096)
  })
})

describe('safety', () => {
  it('refuses system and catch-all folders', () => {
    const system = process.platform === 'win32' ? ['C:\\Windows\\System32', 'C:\\Program Files'] : ['/usr/lib', '/']
    for (const p of [homedir(), parse(homedir()).root, ...system]) expect(isProtected(p), p).toBe(true)
    expect(isProtected(join(homedir(), 'Games', 'Doom'))).toBe(false)
  })
  it('notices a program running from the folder', async () => {
    expect(await isRunning(parse(process.execPath).dir)).toBe(true)
    expect(await isRunning(dir)).toBe(false)
  }, 30_000) // starts PowerShell twice, slow on a busy machine
})

describe('Steam library', () => {
  it('reads manifests and hides tools', async () => {
    const root = join(dir, 'steam')
    const apps = join(root, 'steamapps')
    await mkdir(join(apps, 'common', 'Doom'), { recursive: true })
    await mkdir(join(apps, 'common', 'Shared'), { recursive: true })
    await writeFile(join(apps, 'appmanifest_10.acf'), '"AppState"\n{\n"appid" "10"\n"name" "Doom™ \\"X\\""\n"installdir" "Doom"\n"StateFlags" "4"\n"buildid" "7"\n"SizeOnDisk" "99"\n}')
    await writeFile(join(apps, 'appmanifest_228980.acf'), '"AppState" { "appid" "228980" "name" "Steamworks Common Redistributables" "installdir" "Shared" }')
    expect(await steamGames([root])).toMatchObject([{ id: 'steam-10', name: 'Doom™ "X"', buildId: '7', declaredSize: 99, updating: false }])
  })
  it('unescapes Windows paths', () => {
    expect(text(child(parseVdf('"libraryfolders" { "0" { "path" "G:\\\\Program Files\\\\Steam" } }')['libraryfolders'] as never, '0'), 'path')).toBe('G:\\Program Files\\Steam')
  })
})
