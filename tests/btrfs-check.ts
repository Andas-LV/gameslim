// Runs the real cycle on a Btrfs folder: node btrfs-check.mjs /mnt/btrfs/game
import { cycle, makeGame } from './scenario'
const root = process.argv[2]!
await makeGame(root)
const r = await cycle(root)
const mb = (n: number) => Math.round(n / 2 ** 20)
console.log(JSON.stringify({ fs: r.analysis.support, logical: mb(r.analysis.logical), steps: r.steps.map((s) => ({ mode: s.mode, estimate: mb(s.estimate), after: mb(s.run.after), failed: s.run.failed, same: s.same })), restoredSame: r.restoredSame, restoreFailed: r.restore.failed, restoreAfter: mb(r.restore.after) }))
