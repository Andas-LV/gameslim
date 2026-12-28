import { createApp } from 'vue'
import App from './App.vue'
import './style.css'

document.documentElement.classList.toggle('opaque', navigator.userAgent.includes('Linux'))
createApp(App).mount('#app')
