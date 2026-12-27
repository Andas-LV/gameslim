import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { analyze, processGame } from '../src/core/engine'
import { scan } from '../src/core/scan'
import type { ModeId } from '../src/shared/types'

/** Text-like, random and tiny files, with names that tend to break command lines. */
export async function makeGame(root: string) {
  const text = (mb: number) => Buffer.from(Array.from({ length: mb * 16384 }, (_, i) => `entity ${i % 977} pos ${(i * 7919) % 100003} material stone_${i % 31}\n`.padEnd(64)).join(''))
  await mkdir(join(root, 'Данные & (test) $x', 'deep dir'), { recursive: true })
  const small = text(1)
  await writeFile(join(root, 'world.dat'), text(90))
  await writeFile(join(root, 'random.bin'), randomBytes(20 * 2 ** 20))
  await writeFile(join(root, 'movie.mp4'), text(2))
  await writeFile(join(root, 'empty.txt'), '')
  for (let i = 0; i < 150; i++) await writeFile(join(root, 'Данные & (test) $x', 'deep dir', `карта ${i} 'q' %PATH%.txt`), small.subarray(0, 3000 + i * 400))
}

export async function fingerprint(root: string) {
  const out: Record<string, string> = {}
  for (const f of (await scan(root)).files) out[f.path] = createHash('sha256').update(await readFile(f.path)).digest('hex')
  return out
}

/** Full cycle used by the tests and on real macOS / Btrfs machines. */
export async function cycle(root: string) {
  const game = { path: root, buildId: '1' }
  const never = new AbortController().signal
  const original = await fingerprint(root)
  const analysis = await analyze(game, () => {}, never)
  const steps = []
  for (const mode of analysis.support.modes as ModeId[]) {
    const run = await processGame(game, mode, () => {}, never)
    steps.push({ mode, estimate: analysis.estimates[mode]!, run, same: same(original, await fingerprint(root)) })
  }
  const restore = await processGame(game, null, () => {}, never)
  return { analysis, steps, restore, restoredSame: same(original, await fingerprint(root)) }
}
const same = (a: object, b: object) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())
