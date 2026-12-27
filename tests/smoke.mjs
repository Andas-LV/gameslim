// Opens the packaged app and walks the user's path: node tests/smoke.mjs <executable> <screenshot dir>
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'

const [exe, shots] = process.argv.slice(2)
mkdirSync(shots, { recursive: true })
const work = mkdtempSync(join(process.env.SMOKE_DIR ?? tmpdir(), 'smoke-'))
const game = join(work, 'Test Game')
mkdirSync(game)
const data = Buffer.from(Array.from({ length: 1_500_000 }, (_, i) => `entity ${i % 977} pos ${(i * 7919) % 100003}\n`).join(''))
for (let i = 0; i < 4; i++) writeFileSync(join(game, `level${i}.dat`), data)

const linux = process.platform === 'linux'
const app = await _electron.launch({
  executablePath: resolve(exe),
  args: [`--user-data-dir=${mkdtempSync(join(tmpdir(), 'profile-'))}`, ...(linux ? ['--no-sandbox'] : [])]
})
const page = await app.firstWindow()
page.setDefaultTimeout(60_000)
const problems = []
page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
page.on('pageerror', (e) => problems.push(String(e)))
const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) })
const add = async (path) => {
  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, path)
  await page.locator('.foot .secondary').first().click()
  await page.locator('.ask .primary').click()
}
const report = async (step) => console.log(step, '|', (await page.locator('.verdict').innerText()).trim(), '|', (await page.locator('.figures').innerText()).replace(/\s+/g, ' '))
try {
  await page.waitForSelector('.foot')
  if (process.env.SMOKE_UNSUPPORTED_DIR) {
    const other = mkdtempSync(join(process.env.SMOKE_UNSUPPORTED_DIR, 'plain-'))
    writeFileSync(join(other, 'a.dat'), data)
    await add(other)
    await page.waitForSelector('.ask h2 + p')
    await page.waitForFunction(() => !document.querySelector('.ask .primary') && document.querySelector('.ask'))
    console.log('unsupported disk |', (await page.locator('.ask').innerText()).replace(/\s+/g, ' '))
    await shot('0-unsupported')
  }
  await add(game)
  await page.waitForSelector('.modes')
  await report('checked')
  await shot('1-checked')
  await page.locator('.actions .primary').click()
  await page.locator('.actions .secondary').nth(1).waitFor()
  await report('compressed')
  await shot('2-compressed')
  for (let i = 0; i < 4; i++) assert(readFileSync(join(game, `level${i}.dat`)).equals(data), 'content changed')
  await page.locator('.actions .secondary').last().click()
  await page.locator('.actions .primary').waitFor()
  await report('restored')
  for (let i = 0; i < 4; i++) assert(readFileSync(join(game, `level${i}.dat`)).equals(data), 'content changed')
  assert.deepEqual(problems, [])
} catch (e) {
  await shot('error')
  throw e
} finally {
  await app.close()
}
