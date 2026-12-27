import { computed, reactive } from 'vue'
import type { ErrorCode, Game, GameRecord, ModeId, Platform, Progress, Result } from '../../shared/types'
import { lang } from './i18n'

export type Filter = 'all' | 'worth' | 'compressed'
export type Sort = 'size' | 'saving' | 'name'
type Task = { id: string; kind: 'analyze' } | { id: string; kind: 'compress'; mode: ModeId } | { id: string; kind: 'restore' }

export const state = reactive({
  loaded: false,
  platform: 'win32' as Platform,
  games: [] as Game[],
  records: {} as Record<string, GameRecord>,
  selectedId: null as string | null,
  picked: [] as string[],
  mode: 'balanced' as ModeId,
  progress: null as Progress | null,
  queue: [] as Task[],
  running: null as Task | null,
  errors: {} as Record<string, ErrorCode>,
  notice: null as ErrorCode | null,
  search: '',
  filter: 'all' as Filter,
  sort: 'size' as Sort
})

const WORTH = 0.05

export const modeFor = (id: string): ModeId => {
  const modes = state.records[id]?.analysis?.support.modes ?? []
  return modes.includes(state.mode) ? state.mode : (modes[0] ?? state.mode)
}
export const saving = (id: string, mode = modeFor(id)): number => {
  const a = state.records[id]?.analysis
  const estimate = a?.estimates[mode]
  return a && estimate !== undefined ? Math.max(0, a.onDisk - estimate) : 0
}
/** Space already given back. */
export const freed = (id: string): number => {
  const a = state.records[id]?.analysis
  return a ? Math.max(0, a.logical - a.onDisk) : 0
}
export const isCompressed = (id: string): boolean => {
  const a = state.records[id]?.analysis
  return !!a && freed(id) > a.logical * 0.01
}
export const isWorth = (id: string): boolean => {
  const a = state.records[id]?.analysis
  return !!a && saving(id) >= a.onDisk * WORTH && saving(id) > 50 * 2 ** 20
}
export const isUpdated = (g: Game): boolean => {
  const run = state.records[g.id]?.lastRun
  return run?.action === 'compress' && !!g.buildId && run.buildId !== g.buildId
}
export const currentSize = (g: Game): number => state.records[g.id]?.analysis?.onDisk ?? g.declaredSize ?? 0

export const selected = computed(() => state.games.find((g) => g.id === state.selectedId) ?? null)
export const visible = computed(() => {
  const q = state.search.trim().toLowerCase()
  return state.games
    .filter((g) => g.name.toLowerCase().includes(q))
    .filter((g) => state.filter === 'all' || (state.filter === 'worth' ? isWorth(g.id) : isCompressed(g.id)))
    .sort((a, b) =>
      state.sort === 'name' ? a.name.localeCompare(b.name)
        : state.sort === 'saving' ? saving(b.id) - saving(a.id) || currentSize(b) - currentSize(a)
          : currentSize(b) - currentSize(a)
    )
})
export const totals = computed(() => ({
  can: state.games.reduce((n, g) => n + (isWorth(g.id) ? saving(g.id) : 0), 0),
  freed: state.games.reduce((n, g) => n + (isCompressed(g.id) ? freed(g.id) : 0), 0),
  checked: state.games.filter((g) => state.records[g.id]?.analysis).length
}))
export const pickedSaving = computed(() => state.picked.reduce((n, id) => n + saving(id), 0))

export async function load() {
  const r = await window.api.load()
  if (r.ok) {
    state.platform = r.value.platform
    state.games = r.value.games
    state.records = r.value.records
    if (r.value.lang) lang.value = r.value.lang
    state.selectedId = visible.value[0]?.id ?? null
  } else state.notice = r.code
  state.loaded = true
}

let pumping = false
async function pump() {
  if (pumping) return
  pumping = true
  while (state.queue.length) {
    const task = (state.running = state.queue.shift()!)
    delete state.errors[task.id]
    const r: Result<GameRecord> =
      task.kind === 'analyze' ? await window.api.analyze(task.id)
        : task.kind === 'compress' ? await window.api.compress(task.id, task.mode)
          : await window.api.restore(task.id)
    if (r.ok) state.records[task.id] = r.value
    else state.errors[task.id] = r.code
    state.progress = null
    state.running = null
  }
  pumping = false
}

export function enqueue(...tasks: Task[]) {
  const busy = new Set([...state.queue.map((t) => t.id), state.running?.id])
  state.queue.push(...tasks.filter((t) => !busy.has(t.id)))
  void pump()
}
export const checkAll = () => {
  enqueue(...state.games.filter((g) => !state.records[g.id]?.analysis).map((g) => ({ id: g.id, kind: 'analyze' as const })))
}
export const compressPicked = () => {
  enqueue(...state.picked.map((id) => ({ id, kind: 'compress' as const, mode: modeFor(id) })))
  state.picked = []
}
export async function stop() {
  state.queue = []
  await window.api.stop()
}
export async function addFolder() {
  const r = await window.api.addFolder()
  if (!r.ok) return void (state.notice = r.code)
  const game = r.value
  if (!game) return
  if (!state.games.some((g) => g.id === game.id)) state.games.push(game)
  Object.assign(state, { filter: 'all', search: '', selectedId: game.id })
}
export async function forget(id: string) {
  const r = await window.api.forgetFolder(id)
  if (!r.ok) return void (state.notice = r.code)
  state.games = state.games.filter((g) => g.id !== id)
  state.picked = state.picked.filter((p) => p !== id)
  delete state.records[id]
  state.selectedId = visible.value[0]?.id ?? null
}

window.api.onProgress((p) => {
  if (state.running?.id === p.gameId) state.progress = p
})
