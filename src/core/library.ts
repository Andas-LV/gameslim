import { createHash } from 'node:crypto'
import { existsSync, realpath as realpathCb } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { Game } from '../shared/types'
import { run } from './exec'
import { child, parseVdf, text } from './vdf'

export interface FoundGame extends Omit<Game, 'coverUrl'> {
  coverFile: string | null
}

const isTool = (appid: string, name: string) =>
  appid === '228980' || /^(Proton\b|Steam Linux Runtime|Steamworks )/i.test(name)

const readText = (file: string) => readFile(file, 'utf8').catch(() => null)
const list = (dir: string) => readdir(dir).catch(() => [] as string[])
const realPath = (p: string) => new Promise<string>((done) => realpathCb.native(p, (e, real) => done(e ? p : real)))
const isDir = (p: string) => stat(p).then((s) => s.isDirectory(), () => false)

async function steamRoots(): Promise<string[]> {
  const home = homedir()
  if (process.platform === 'win32') {
    const reg = await run('reg.exe', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']).catch(() => null)
    const path = reg?.stdout.match(/SteamPath\s+REG_SZ\s+(.+)/)?.[1]?.trim()
    return [path, 'C:\\Program Files (x86)\\Steam'].filter((p): p is string => !!p)
  }
  if (process.platform === 'darwin') return [join(home, 'Library/Application Support/Steam')]
  return ['.local/share/Steam', '.steam/steam', '.var/app/com.valvesoftware.Steam/.local/share/Steam'].map((p) => join(home, p))
}

async function findCover(root: string, appid: string): Promise<string | null> {
  const cache = join(root, 'appcache', 'librarycache')
  const dir = join(cache, appid)
  const direct = [join(dir, 'library_600x900.jpg'), join(cache, `${appid}_library_600x900.jpg`)]
  // Newer Steam clients put each image in a folder named after its hash.
  const nested = (await list(dir)).flatMap((d) => [join(dir, d, 'library_600x900.jpg'), join(dir, d, 'library_capsule.jpg')])
  return [...direct, ...nested].find((f) => existsSync(f)) ?? null
}

export async function steamGames(roots?: string[]): Promise<FoundGame[]> {
  const games = new Map<string, FoundGame>()
  for (const given of roots ?? (await steamRoots())) {
    // The registry stores this path in lower case; the native call returns the real spelling.
    const root = await realPath(given)
    const vdf = await readText(join(root, 'steamapps', 'libraryfolders.vdf'))
    const folders = vdf ? child(parseVdf(vdf), 'libraryfolders') : undefined
    const libs = new Set([root])
    for (const entry of Object.values(folders ?? {})) {
      const path = typeof entry === 'string' ? undefined : text(entry, 'path')
      if (path) libs.add(path)
    }
    for (const lib of libs) {
      const apps = join(lib, 'steamapps')
      for (const file of (await list(apps)).filter((f) => /^appmanifest_\d+\.acf$/.test(f))) {
        const state = child(parseVdf((await readText(join(apps, file))) ?? ''), 'AppState')
        const appid = text(state, 'appid')
        const name = text(state, 'name')
        const dir = text(state, 'installdir')
        if (!appid || !name || !dir || isTool(appid, name) || games.has(appid)) continue
        const path = join(apps, 'common', dir)
        if (!(await isDir(path))) continue
        games.set(appid, {
          id: `steam-${appid}`,
          name,
          source: 'steam',
          path,
          buildId: text(state, 'buildid') ?? null,
          declaredSize: Number(text(state, 'SizeOnDisk')) || null,
          updating: text(state, 'StateFlags') !== '4',
          coverFile: await findCover(root, appid)
        })
      }
    }
  }
  return [...games.values()]
}

export async function epicGames(): Promise<FoundGame[]> {
  const dir =
    process.platform === 'win32'
      ? join(process.env.ProgramData ?? 'C:\\ProgramData', 'Epic/EpicGamesLauncher/Data/Manifests')
      : process.platform === 'darwin'
        ? join(homedir(), 'Library/Application Support/Epic/EpicGamesLauncher/Data/Manifests')
        : null
  if (!dir) return []
  const games: FoundGame[] = []
  for (const file of (await list(dir)).filter((f) => f.endsWith('.item'))) {
    try {
      const m = JSON.parse((await readText(join(dir, file))) ?? '') as Record<string, unknown>
      if (typeof m.InstallLocation !== 'string' || typeof m.DisplayName !== 'string' || !(await isDir(m.InstallLocation))) continue
      games.push({
        id: `epic-${String(m.AppName)}`,
        name: m.DisplayName,
        source: 'epic',
        path: m.InstallLocation,
        buildId: typeof m.AppVersionString === 'string' ? m.AppVersionString : null,
        declaredSize: Number(m.InstallSize) || null,
        updating: false,
        coverFile: null
      })
    } catch {
      // One damaged manifest must not hide the other games.
    }
  }
  return games
}

export async function folderGame(path: string): Promise<FoundGame | null> {
  if (!(await isDir(path))) return null
  const real = await realpath(path)
  return {
    id: `folder-${createHash('sha1').update(real).digest('hex').slice(0, 12)}`,
    name: basename(real),
    source: 'folder',
    path: real,
    buildId: null,
    declaredSize: null,
    updating: false,
    coverFile: null
  }
}
