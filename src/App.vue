<script setup lang="ts">
import { onMounted, watchEffect } from 'vue'
import { api } from './api'
import GameDetail from './GameDetail.vue'
import GameRow from './GameRow.vue'
import { lang, size, t } from './i18n'
import { addFolder, checkAll, compressPicked, load, pickedSaving, selected, state, totals, visible, type Filter } from './store'

const filters: Filter[] = ['all', 'worth', 'compressed']
const setLang = () => {
  lang.value = lang.value === 'ru' ? 'en' : 'ru'
  void api.setLang(lang.value)
}
watchEffect(() => { document.documentElement.lang = lang.value })
onMounted(load)
</script>

<template>
  <div class="shell">
    <aside class="side">
      <div class="totals">
        <img class="logo" src="/logo.png" alt="GameSlim" />
        <button class="lang" @click="setLang">{{ lang === 'ru' ? 'EN' : 'RU' }}</button>
        <p class="total-label">{{ t.canFree }}</p>
        <p class="total">{{ size(totals.can) }}</p>
        <p class="total-sub">{{ t.checkedOf(totals.checked, state.games.length) }}<template v-if="totals.freed"> · {{ t.alreadyFreed }}: {{ size(totals.freed) }}</template></p>
      </div>
      <div class="tools">
        <input v-model="state.search" type="search" :placeholder="t.search" :aria-label="t.search" />
        <select v-model="state.sort" aria-label="Sort">
          <option value="size">{{ t.sortSize }}</option>
          <option value="saving">{{ t.sortSaving }}</option>
          <option value="name">{{ t.sortName }}</option>
        </select>
        <div class="tabs" role="group">
          <button v-for="f in filters" :key="f" :aria-pressed="state.filter === f" @click="state.filter = f">{{ t[f] }}</button>
        </div>
      </div>
      <ul class="games">
        <GameRow v-for="g in visible" :key="g.id" :game="g" />
        <li v-if="!state.loaded" class="blank">{{ t.loading }}</li>
        <li v-else-if="!state.games.length" class="blank"><strong>{{ t.noGames }}</strong><br />{{ t.noGamesHint }}</li>
        <li v-else-if="!visible.length" class="blank">{{ t.noMatch }}</li>
      </ul>
      <div v-if="state.picked.length" class="foot picked">
        <span>{{ t.selected(state.picked.length) }}<br /><b>≈ {{ size(pickedSaving) }}</b></span>
        <button class="link" @click="state.picked = []">{{ t.clear }}</button>
        <button class="primary" @click="compressPicked">{{ t.compressSelected }}</button>
      </div>
      <div v-else class="foot">
        <button class="secondary" @click="addFolder">{{ t.addFolder }}</button>
        <button class="secondary" :disabled="!state.games.length || totals.checked === state.games.length" @click="checkAll">{{ t.checkAll }}</button>
      </div>
    </aside>
    <main>
      <p v-if="state.notice" class="note bad notice" role="alert">{{ t.errors[state.notice] }} <button class="link" @click="state.notice = null">OK</button></p>
      <GameDetail v-if="selected" :key="selected.id" :game="selected" />
      <p v-else-if="state.loaded" class="blank">{{ state.games.length ? t.pick : t.noGamesHint }}</p>
    </main>
  </div>
</template>
