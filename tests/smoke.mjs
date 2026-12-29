// Opens the built app and walks the user's path: node tests/smoke.mjs <executable> <screenshot dir>
// Windows talks to WebView2 directly, Linux goes through tauri-driver.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const [exeArg, shots] = process.argv.slice(2)
const exe = resolve(exeArg)
mkdirSync(shots, { recursive: true })

const data = Buffer.from(Array.from({ length: 1_500_000 }, (_, i) => `entity ${i % 977} pos ${(i * 7919) % 100003}\n`).join(''))
// SMOKE_STEAM names Steam libraries prepared for the test: the first gets the game, the others one more each.
// The app then finds the games itself and keeps its settings where it does for everyone, so never use it on your own computer.
const steam = process.env.SMOKE_STEAM?.split(';')
const work = mkdtempSync(join(process.env.SMOKE_DIR ?? tmpdir(), 'smoke-'))
const game = steam ? join(steam[0], 'steamapps', 'common', 'Test Game') : join(work, 'Test Game')
mkdirSync(game, { recursive: true })
steam?.forEach((library, i) => {
  const name = i ? `Other Game ${i}` : 'Test Game'
  mkdirSync(join(library, 'steamapps', 'common', name), { recursive: true })
  writeFileSync(join(library, 'steamapps', `appmanifest_${900001 + i}.acf`), `"AppState"\n{\n\t"appid"\t"${900001 + i}"\n\t"name"\t"${name}"\n\t"StateFlags"\t"4"\n\t"installdir"\t"${name}"\n\t"buildid"\t"1"\n}\n`)
})
for (let i = 0; i < 4; i++) writeFileSync(join(game, `level${i}.dat`), data)
const folders = steam ? [] : [game]
if (process.env.SMOKE_UNSUPPORTED_DIR) {
  const plain = mkdtempSync(join(process.env.SMOKE_UNSUPPORTED_DIR, 'Plain Disk-'))
  writeFileSync(join(plain, 'a.dat'), data)
  folders.push(plain)
}
// The folder dialog belongs to the system, so the folders are listed in the settings instead.
const settings = mkdtempSync(join(tmpdir(), 'gameslim-data-'))
writeFileSync(join(settings, 'gameslim.json'), JSON.stringify({ folders, lang: process.env.SMOKE_LANG ?? 'en' }))
const env = steam ? process.env : { ...process.env, GAMESLIM_DATA_DIR: settings }

async function windows() {
  const { chromium } = await import('playwright-core')
  const port = 9333
  const app = spawn(exe, { env: { ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, ...(!steam && { WEBVIEW2_USER_DATA_FOLDER: join(settings, 'webview') }) }, stdio: 'inherit' })
  let browser
  for (let i = 0; !browser; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(async (e) => { if (i > 60) throw e; await sleep(500) })
  }
  // The port can open before the window does.
  let page
  for (let i = 0; !(page = browser.contexts()[0]?.pages()[0]); i++) {
    if (i > 60) throw new Error('the window did not open')
    await sleep(500)
  }
  // It starts blank and then moves to the app, which would break a script running at that moment.
  await page.waitForURL(/tauri\.localhost/)
  if (process.env.SMOKE_DARK) await page.emulateMedia({ colorScheme: 'dark' })
  return {
    run: (js) => page.evaluate(js),
    shot: (name) => page.screenshot({ path: join(shots, `${name}.png`) }),
    close: async () => { await browser.close(); app.kill() }
  }
}

async function linux() {
  const driver = spawn('tauri-driver', [], { env, stdio: 'inherit' })
  const send = async (method, path, body) => {
    const r = await (await fetch(`http://127.0.0.1:4444${path}`, { method, body: body && JSON.stringify(body) })).json()
    if (r.value?.error) throw new Error(`${r.value.error}: ${r.value.message}`)
    return r.value
  }
  let session
  for (let i = 0; !session; i++) {
    session = await send('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: exe } } } }).catch(async (e) => { if (i > 30) throw e; await sleep(1000) })
  }
  const base = `/session/${session.sessionId}`
  return {
    run: (js) => send('POST', `${base}/execute/sync`, { script: `return ${js}`, args: [] }),
    shot: async (name) => writeFileSync(join(shots, `${name}.png`), Buffer.from(await send('GET', `${base}/screenshot`), 'base64')),
    close: async () => { await send('DELETE', base).catch(() => {}); driver.kill() }
  }
}

const app = await (process.platform === 'win32' ? windows() : linux())
const until = async (what, js, seconds = 60) => {
  for (let i = 0; i < seconds * 5; i++) {
    if (await app.run(js)) return
    await sleep(200)
  }
  throw new Error(`waited for: ${what}`)
}
const has = (css) => `!!document.querySelector(${JSON.stringify(css)})`
const click = (css) => app.run(`(document.querySelector(${JSON.stringify(css)}).click(), true)`)
const text = async (css) => (await app.run(`document.querySelector(${JSON.stringify(css)}).innerText`)).replace(/\s+/g, ' ').trim()
const open = async (name) => {
  await until(name, `[...document.querySelectorAll('.row-main')].some((r) => r.innerText.includes(${JSON.stringify(name)}))`)
  await app.run(`([...document.querySelectorAll('.row-main')].find((r) => r.innerText.includes(${JSON.stringify(name)})).click(), true)`)
}
// The bar moves for a moment after a change.
const report = async (step) => {
  await sleep(700)
  console.log(step, '|', await text('.verdict'), '|', await text('.figures'))
}
const unchanged = () => { for (let i = 0; i < 4; i++) assert(readFileSync(join(game, `level${i}.dat`)).equals(data), 'content changed') }

try {
  await until('the list of games', has('.row-name'))
  console.log('games |', await app.run(`[...document.querySelectorAll('.row-name')].map((n) => n.innerText).join(', ')`))
  if (steam) {
    for (let i = 1; i < steam.length; i++) await open(`Other Game ${i}`)
    await open('Test Game')
    assert.equal((await text('.path')).toLowerCase(), game.toLowerCase())
    await until('the cover', `document.querySelector('.head img')?.naturalWidth > 0`, 10)
    console.log('steam |', await text('.path'))
  }
  // Real games are only read here.
  for (const name of process.env.SMOKE_READ?.split(';') ?? []) {
    await open(name)
    await until('covers', `[...document.images].every((i) => i.complete && i.naturalWidth > 0)`, 10)
    await click('.ask .primary')
    await until('estimate', has('.modes'))
    await report(name)
    await app.shot(name)
  }
  if (folders[1]) {
    await open('Plain Disk')
    await click('.ask .primary')
    await until('explanation', `!document.querySelector('.live') && !document.querySelector('.ask .primary') && !!document.querySelector('.ask h2')`)
    console.log('unsupported disk |', await text('.ask'))
    await app.shot('unsupported')
  }
  await open('Test Game')
  await click('.ask .primary')
  await until('estimate', has('.modes'))
  await report('checked')
  await app.shot('checked')
  await click('.actions .primary')
  await until('compressed', has('.actions .secondary + .secondary'))
  await report('compressed')
  await app.shot('compressed')
  unchanged()
  await click('.actions .secondary + .secondary')
  await until('restored', has('.actions .primary'))
  await report('restored')
  unchanged()
} catch (e) {
  await app.shot('error').catch(() => {})
  throw e
} finally {
  await app.close()
  await sleep(1000)
  // The web view can hold its files for a while after the app is gone; that says nothing about the app.
  for (const dir of [work, settings, ...folders.slice(1)]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }) } catch (e) { console.warn('left behind:', e.message) }
  }
}
