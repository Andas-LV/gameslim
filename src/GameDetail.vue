<script setup lang="ts">
import { computed } from 'vue'
import { api, coverUrl } from './api'
import type { Game, ModeId } from './types'
import { lang, size, t } from './i18n'
import { enqueue, forget, freed, isCompressed, isUpdated, isWorth, modeFor, saving, state, stop } from './store'

const props = defineProps<{ game: Game }>()
const id = computed(() => props.game.id)
const analysis = computed(() => state.records[id.value]?.analysis)
const lastRun = computed(() => state.records[id.value]?.lastRun)
const progress = computed(() => (state.running?.id === id.value ? state.progress : null))
const busy = computed(() => state.running?.id === id.value)
const waiting = computed(() => state.queue.some((q) => q.id === id.value))
const working = computed(() => busy.value && state.running?.kind !== 'analyze')
const mode = computed(() => modeFor(id.value))
const compressed = computed(() => isCompressed(id.value))
const updated = computed(() => isUpdated(props.game))
const worth = computed(() => isWorth(id.value))
const share = computed(() => (analysis.value ? saving(id.value) / analysis.value.onDisk : 0))
const error = computed(() => state.errors[id.value])

/** Bar parts in percent of the game's full size. */
const bar = computed(() => {
  const a = analysis.value
  if (!a?.logical) return { now: 100, soon: 0 }
  const onDisk = working.value ? a.onDisk - (progress.value?.freed ?? 0) : a.onDisk
  const soon = working.value ? 0 : saving(id.value)
  const pct = (n: number) => Math.min(100, Math.max(0, (n / a.logical) * 100))
  return { now: pct(onDisk - soon), soon: pct(soon) }
})
const verdict = computed(() => {
  const s = size(saving(id.value))
  if (compressed.value) {
    const f = size(freed(id.value))
    return { tone: 'good', title: lastRun.value?.stopped ? t.value.verdictStopped(f) : t.value.verdictDone(f), text: worth.value ? t.value.moreText(s) : '' }
  }
  if (!worth.value) return { tone: 'flat', title: t.value.verdictNone, text: t.value.verdictNoneText }
  return share.value >= 0.15
    ? { tone: 'good', title: t.value.verdictGreat(s), text: '' }
    : { tone: 'some', title: t.value.verdictSome(s), text: '' }
})
const phaseText = computed(() => {
  const p = progress.value
  if (p?.stopping) return t.value.stopping
  if (!p || p.phase === 'scan') return t.value.phaseScan
  if (p.phase === 'sample') return t.value.phaseSample
  if (p.phase === 'measure') return t.value.phaseMeasure
  return p.kind === 'restore' ? t.value.restoring : t.value.compressing
})
const percent = computed(() => (progress.value?.total ? Math.floor((progress.value.done / progress.value.total) * 100) : null))
const percentOf = (m: ModeId) => Math.round((saving(id.value, m) / (analysis.value?.onDisk || 1)) * 100)
const modeLabel = (m: ModeId) => (analysis.value?.support.modes.length === 1 ? [t.value.singleMode, t.value.singleModeText] : t.value.modes[m])
const compressLabel = computed(() => (compressed.value ? t.value.compressAgain : worth.value ? t.value.compress : t.value.compressAnyway))
const check = () => enqueue({ id: id.value, kind: 'analyze' })
const open = () => api.openFolder(id.value)
</script>

<template>
  <article class="detail">
    <header class="head">
      <img v-if="game.hasCover" :src="coverUrl(game.id)" alt="" />
      <div class="head-text">
        <h1>{{ game.name }}</h1>
        <p class="path" :title="game.path">{{ game.path }}</p>
        <div class="links">
          <button class="link" @click="open">{{ t.openFolder }}</button>
          <button v-if="analysis" class="link" :disabled="busy || waiting" @click="check">{{ t.recheck }}</button>
          <button v-if="game.source === 'folder'" class="link" :disabled="busy || waiting" @click="forget(id)">{{ t.forget }}</button>
        </div>
      </div>
    </header>

    <p v-if="error" class="note bad" role="alert">{{ t.errors[error] }}</p>
    <p v-if="game.updating" class="note">{{ t.updating }}</p>

    <section v-if="!analysis && !busy" class="ask">
      <h2>{{ t.checkTitle }}</h2>
      <p>{{ t.checkText }}</p>
      <button class="primary" :disabled="waiting" @click="check">{{ waiting ? t.queued : t.check }}</button>
    </section>

    <section v-else-if="analysis && !analysis.support.ok && !busy" class="ask">
      <template v-if="analysis.support.reason === 'missing-tool'"><h2>{{ t.toolTitle }}</h2><p>{{ t.toolText }}</p></template>
      <template v-else><h2>{{ t.fsTitle }}</h2><p>{{ t.fsText[state.platform](analysis.support.fs) }}</p></template>
    </section>

    <template v-if="analysis?.support.ok">
      <section class="result">
        <h2 v-if="!working" :class="['verdict', verdict.tone]">{{ verdict.title }}</h2>
        <h2 v-else class="verdict">{{ phaseText }}<span v-if="percent !== null" class="num"> {{ percent }}%</span></h2>
        <p v-if="!working && verdict.text" class="sub">{{ verdict.text }}</p>
        <p v-if="working" class="sub">{{ t.keepClosed }}</p>

        <div class="bar" aria-hidden="true"><div class="bar-now" :style="{ width: bar.now + '%' }"></div><div class="bar-soon" :style="{ width: bar.soon + '%' }"></div></div>
        <dl class="figures">
          <div><dt>{{ t.onDisk }}</dt><dd>{{ size(analysis.onDisk - (working ? (progress?.freed ?? 0) : 0)) }}</dd></div>
          <template v-if="!working">
            <div><dt>{{ t.willBe }}</dt><dd>≈ {{ size(analysis.onDisk - saving(id)) }}</dd></div>
            <div class="gain"><dt>{{ t.free }}</dt><dd>≈ {{ size(saving(id)) }}</dd></div>
          </template>
          <div v-else class="gain"><dt>{{ t.freed }}</dt><dd>{{ (progress?.freed ?? 0) < 0 ? '+' : '' }}{{ size(progress?.freed ?? 0) }}</dd></div>
          <div class="files"><dd>{{ t.files(analysis.files.toLocaleString(lang)) }}</dd></div>
        </dl>
      </section>

      <fieldset v-if="!busy" class="modes" :disabled="waiting">
        <legend>{{ t.modeTitle }}</legend>
        <label v-for="m in analysis.support.modes" :key="m" :class="{ on: mode === m }">
          <input v-model="state.mode" type="radio" name="mode" :value="m" :checked="mode === m" />
          <span class="mode-name">{{ modeLabel(m)[0] }}</span>
          <span class="mode-gain">−{{ size(saving(id, m)) }}<small> {{ percentOf(m) }}%</small></span>
          <span class="mode-text">{{ modeLabel(m)[1] }}</span>
        </label>
      </fieldset>

      <template v-if="!busy">
        <p v-if="updated" class="note">{{ t.updated }}</p>
        <p v-if="analysis.directStorage" class="note">{{ t.directStorage }}</p>
        <p v-if="lastRun?.failed" class="note">{{ t.failed(lastRun.failed) }}</p>
        <div class="actions">
          <button :class="worth ? 'primary' : 'secondary'" :disabled="waiting" @click="enqueue({ id, kind: 'compress', mode })">{{ waiting ? t.queued : compressLabel }}</button>
          <button v-if="compressed" class="secondary" :disabled="waiting" @click="enqueue({ id, kind: 'restore' })">{{ t.restore }}</button>
          <span class="hint">{{ t.approx }}</span>
        </div>
      </template>
    </template>

    <section v-if="busy" class="live" aria-live="polite">
      <template v-if="!working">
        <p>{{ phaseText }}<span v-if="percent !== null && progress?.phase === 'sample'" class="num"> {{ percent }}%</span></p>
      </template>
      <progress :value="percent ?? undefined" max="100"></progress>
      <button class="secondary" :disabled="progress?.stopping" @click="stop">{{ t.stop }}</button>
    </section>
  </article>
</template>
