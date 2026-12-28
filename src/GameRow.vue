<script setup lang="ts">
import { computed } from 'vue'
import { coverUrl } from './api'
import type { Game } from './types'
import { size, t } from './i18n'
import { currentSize, freed, isCompressed, isWorth, saving, state } from './store'

const props = defineProps<{ game: Game }>()
const analysis = computed(() => state.records[props.game.id]?.analysis)
const canPick = computed(() => isWorth(props.game.id) && state.running?.id !== props.game.id && !state.queue.some((q) => q.id === props.game.id))
const status = computed(() => {
  const { id } = props.game
  if (state.running?.id === id) return { text: state.running.kind === 'analyze' ? t.value.checking : t.value.working, tone: 'live' }
  if (state.queue.some((q) => q.id === id)) return { text: t.value.queued, tone: '' }
  if (!analysis.value) return { text: t.value.notChecked, tone: '' }
  if (isCompressed(id)) return { text: t.value.freedShort(size(freed(id))), tone: 'done' }
  if (!analysis.value.support.ok) return { text: t.value.notSupported, tone: '' }
  return isWorth(id) ? { text: t.value.saves(size(saving(id))), tone: 'gain' } : { text: t.value.packed, tone: '' }
})
</script>

<template>
  <li class="row" :class="{ active: state.selectedId === game.id }">
    <button class="row-main" :aria-current="state.selectedId === game.id" @click="state.selectedId = game.id">
      <img v-if="game.hasCover" :src="coverUrl(game.id)" alt="" />
      <span v-else class="no-cover" aria-hidden="true">{{ game.name.slice(0, 1).toUpperCase() }}</span>
      <span class="row-text">
        <span class="row-name">{{ game.name }}</span>
        <span class="row-meta"><span v-if="currentSize(game)">{{ size(currentSize(game)) }}</span><span :class="['status', status.tone]">{{ status.text }}</span></span>
      </span>
    </button>
    <input v-if="canPick" v-model="state.picked" type="checkbox" :value="game.id" :aria-label="`${t.select}: ${game.name}`" />
  </li>
</template>
