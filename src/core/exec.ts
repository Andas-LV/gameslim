import { spawn } from 'node:child_process'

/** Runs a system tool without a shell, so file names are never interpreted as commands. */
export function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      // btrfs lives in sbin, which desktop sessions often leave out of PATH.
      env: process.platform === 'win32' ? process.env : { ...process.env, PATH: `${process.env.PATH ?? ''}:/usr/sbin:/sbin` }
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))
    child.on('error', reject)
    child.on('close', (code) =>
      resolve({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    )
  })
}

export const powershell = (script: string) =>
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`])
