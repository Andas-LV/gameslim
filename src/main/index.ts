import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, Menu, app, dialog, ipcMain, net, powerSaveBlocker, protocol, shell } from 'electron'
import { analyze, processGame } from '../core/engine'
import { AppError } from '../core/errors'
import { epicGames, folderGame, steamGames, type FoundGame } from '../core/library'
import { isProtected } from '../core/safety'
import type { Game, ModeId, Platform, Progress, Result, Snapshot } from '../shared/types'
import { Store } from './store'

protocol.registerSchemesAsPrivileged([{ scheme: 'cover', privileges: { standard: true, secure: true } }])

const store = new Store(join(app.getPath('userData'), 'gameslim.json'))
/** The window only ever sends an id from this list, never a path. */
const games = new Map<string, FoundGame>()
let window: BrowserWindow | null = null
let job: { abort: AbortController; last: Progress } | null = null
let closeWhenDone = false

const toGame = ({ coverFile, ...game }: FoundGame): Game => ({ ...game, coverUrl: coverFile ? `cover://${game.id}/` : null })

function find(id: unknown): FoundGame {
  const game = typeof id === 'string' ? games.get(id) : undefined
  if (!game) throw new AppError('not-found')
  return game
}

async function refresh() {
  const found = [...(await steamGames()), ...(await epicGames())]
  for (const path of store.data.folders) {
    const game = await folderGame(path)
    if (game && !found.some((g) => g.path.toLowerCase() === game.path.toLowerCase())) found.push(game)
  }
  games.clear()
  for (const g of found) games.set(g.id, g)
}

function send(p: Progress) {
  if (window && !window.isDestroyed()) {
    window.webContents.send('progress', p)
    window.setProgressBar(p.total ? p.done / p.total : 2)
  }
}

async function runJob<T>(id: string, kind: Progress['kind'], work: (report: (p: Pick<Progress, 'phase' | 'done' | 'total' | 'freed'>) => void, signal: AbortSignal) => Promise<T>): Promise<T> {
  if (job) throw new AppError('busy')
  const abort = new AbortController()
  const current = (job = { abort, last: { gameId: id, kind, phase: 'scan', done: 0, total: 0, freed: 0, stopping: false } as Progress })
  const awake = powerSaveBlocker.start('prevent-app-suspension')
  try {
    return await work((p) => {
      current.last = { ...current.last, ...p, stopping: abort.signal.aborted }
      send(current.last)
    }, abort.signal)
  } catch (e) {
    throw abort.signal.aborted && !(e instanceof AppError) ? new AppError('cancelled') : e
  } finally {
    job = null
    powerSaveBlocker.stop(awake)
    if (window && !window.isDestroyed()) window.setProgressBar(-1)
    if (closeWhenDone) setImmediate(() => app.quit())
  }
}

async function change(id: string, mode: ModeId | null) {
  const game = find(id)
  const run = await runJob(id, mode ? 'compress' : 'restore', (report, signal) => processGame(game, mode, report, signal))
  const record = (store.data.records[id] ??= {})
  if (record.analysis) {
    if (!record.analysis.onDiskKnown) {
      const freed = run.before - run.after
      run.before = record.analysis.onDisk
      run.after = run.before - freed
    }
    record.analysis.onDisk = run.after
  }
  record.lastRun = run
  await store.save()
  return record
}

function handle<T>(channel: string, fn: (...args: any[]) => Promise<T>) {
  ipcMain.handle(channel, async (_event, ...args): Promise<Result<T>> => {
    try {
      return { ok: true, value: await fn(...args) }
    } catch (e) {
      if (e instanceof AppError) return { ok: false, code: e.code }
      console.error(channel, e)
      return { ok: false, code: 'unknown', detail: e instanceof Error ? e.message : String(e) }
    }
  })
}

handle('load', async (): Promise<Snapshot> => {
  if (!job) await refresh()
  return { platform: process.platform as Platform, games: [...games.values()].map(toGame), records: store.data.records, lang: store.data.lang }
})

handle('addFolder', async () => {
  const picked = await dialog.showOpenDialog(window!, { properties: ['openDirectory'] })
  const path = picked.filePaths[0]
  if (picked.canceled || !path) return null
  const game = await folderGame(path)
  if (!game) throw new AppError('not-found')
  // Checked on the resolved path, so a link to a system folder does not slip through.
  if (isProtected(game.path)) throw new AppError('protected-folder')
  const known = [...games.values()].find((g) => g.path.toLowerCase() === game.path.toLowerCase())
  if (known) return toGame(known)
  games.set(game.id, game)
  store.data.folders.push(game.path)
  await store.save()
  return toGame(game)
})

handle('forgetFolder', async (id: string) => {
  const game = find(id)
  if (job?.last.gameId === id) throw new AppError('busy')
  if (game.source === 'folder') {
    store.data.folders = store.data.folders.filter((f) => f !== game.path)
    delete store.data.records[id]
    games.delete(id)
    await store.save()
  }
  return null
})

handle('analyze', async (id: string) => {
  const game = find(id)
  const analysis = await runJob(id, 'analyze', (report, signal) => analyze(game, report, signal))
  const record = (store.data.records[id] ??= {})
  const { lastRun } = record
  if (!analysis.onDiskKnown && lastRun?.action === 'compress' && lastRun.buildId === analysis.buildId) analysis.onDisk = lastRun.after
  record.analysis = analysis
  await store.save()
  return record
})

handle('compress', async (id: string, mode: unknown) => {
  if (mode !== 'fast' && mode !== 'balanced' && mode !== 'max') throw new AppError('unsupported')
  return change(id, mode)
})
handle('restore', (id: string) => change(id, null))

handle('stop', async () => {
  if (job) {
    job.abort.abort()
    send((job.last = { ...job.last, stopping: true }))
  }
  return null
})

handle('openFolder', async (id: string) => {
  await shell.openPath(find(id).path)
  return null
})

handle('setLang', async (lang: unknown) => {
  if (lang === 'ru' || lang === 'en') {
    store.data.lang = lang
    await store.save()
  }
  return null
})

function createWindow() {
  window = new BrowserWindow({
    width: 1120, height: 760, minWidth: 900, minHeight: 600,
    show: false,
    backgroundColor: '#e9edf0',
    webPreferences: { preload: join(import.meta.dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true }
  })
  window.once('ready-to-show', () => window?.show())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (e) => e.preventDefault())
  window.on('close', (e) => {
    // Let running tools finish and clean up their temporary files; quitting follows on its own.
    if (job) {
      e.preventDefault()
      closeWhenDone = true
      job.abort.abort()
      send((job.last = { ...job.last, stopping: true }))
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  void app.whenReady().then(async () => {
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
    protocol.handle('cover', (request) => {
      const file = games.get(new URL(request.url).hostname)?.coverFile
      return file && existsSync(file) ? net.fetch(pathToFileURL(file).toString()) : new Response(null, { status: 404 })
    })
    await store.read()
    createWindow()
  })
  app.on('window-all-closed', () => app.quit())
}
