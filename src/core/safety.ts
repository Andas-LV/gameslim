import { homedir } from 'node:os'
import { parse, posix, relative, resolve, win32 } from 'node:path'
import { powershell, run } from './exec'

const inside = (parent: string, target: string) => {
  const rel = relative(parent, target)
  return rel === '' || (!rel.startsWith('..') && !posix.isAbsolute(rel) && !win32.isAbsolute(rel))
}

/** Folders where compression could hurt the system, or is far wider than one game. */
export function isProtected(folder: string): boolean {
  const dir = resolve(folder)
  if (dir === parse(dir).root) return true
  const win = process.platform === 'win32'
  const env = process.env
  const systemTrees = win
    ? [env.SystemRoot ?? 'C:\\Windows']
    : ['/System', '/Library', '/usr', '/bin', '/sbin', '/etc', '/boot', '/dev', '/proc', '/sys', '/lib', '/lib64']
  if (systemTrees.some((t) => inside(t, dir))) return true
  // These are fine as parents of a game, but never as the target itself (nor is anything above them).
  const roots = win
    ? [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, env.APPDATA, env.LOCALAPPDATA, homedir()]
    : [homedir(), '/Applications', '/opt', '/var', '/home', '/Users', '/mnt', '/media', '/run/media', '/Volumes']
  return roots.some((r) => !!r && inside(dir, r))
}

/** True when a program from this folder is running: its files are locked and must be left alone. */
export async function isRunning(folder: string): Promise<boolean> {
  const win = process.platform === 'win32'
  const { stdout } = win
    ? await powershell('Get-Process | ForEach-Object { $_.Path } | Where-Object { $_ } | Sort-Object -Unique')
    : await run('ps', ['-axo', 'command='])
  const base = resolve(folder) + (win ? '\\' : '/')
  return win
    ? stdout.split(/\r?\n/).some((p) => p.toLowerCase().startsWith(base.toLowerCase()))
    : stdout.split('\n').some((p) => p.startsWith(base))
}
