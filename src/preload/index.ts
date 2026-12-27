import { contextBridge, ipcRenderer } from 'electron'
import type { Api, Progress } from '../shared/types'

const api: Api = {
  load: () => ipcRenderer.invoke('load'),
  addFolder: () => ipcRenderer.invoke('addFolder'),
  forgetFolder: (id) => ipcRenderer.invoke('forgetFolder', id),
  analyze: (id) => ipcRenderer.invoke('analyze', id),
  compress: (id, mode) => ipcRenderer.invoke('compress', id, mode),
  restore: (id) => ipcRenderer.invoke('restore', id),
  stop: () => ipcRenderer.invoke('stop'),
  openFolder: (id) => ipcRenderer.invoke('openFolder', id),
  setLang: (lang) => ipcRenderer.invoke('setLang', lang),
  onProgress: (cb) => {
    const listener = (_: unknown, p: Progress) => cb(p)
    ipcRenderer.on('progress', listener)
    return () => ipcRenderer.off('progress', listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
