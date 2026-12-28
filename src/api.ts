import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { ErrorCode, Game, GameRecord, ModeId, Progress, Result, Snapshot } from './types'

async function call<T>(command: string, args?: Record<string, unknown>): Promise<Result<T>> {
  try {
    return { ok: true, value: await invoke<T>(command, args) }
  } catch (e) {
    const { code = 'unknown', detail } = (e ?? {}) as { code?: ErrorCode; detail?: string }
    console.warn(command, e)
    return { ok: false, code, detail }
  }
}

export const api = {
  load: () => call<Snapshot>('load'),
  addFolder: () => call<Game | null>('add_folder'),
  forgetFolder: (id: string) => call<null>('forget_folder', { id }),
  analyze: (id: string) => call<GameRecord>('analyze', { id }),
  compress: (id: string, mode: ModeId) => call<GameRecord>('compress', { id, mode }),
  restore: (id: string) => call<GameRecord>('restore', { id }),
  stop: () => call<null>('stop'),
  openFolder: (id: string) => call<null>('open_folder', { id }),
  setLang: (lang: 'ru' | 'en') => call<null>('set_lang', { lang }),
  onProgress: (cb: (p: Progress) => void) => listen<Progress>('progress', (e) => cb(e.payload))
}

export const coverUrl = (id: string) => convertFileSrc(id, 'cover')
