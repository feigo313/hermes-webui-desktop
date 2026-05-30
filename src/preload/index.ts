import { contextBridge, ipcRenderer } from 'electron'

const api = {
  minimizeWindow: () => ipcRenderer.send('minimize-window'),
  closeWindow: () => ipcRenderer.send('close-window'),
  getServerStatus: () => ipcRenderer.invoke('get-server-status'),
  getGatewayStatus: () => ipcRenderer.invoke('get-gateway-status'),
  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  onServerStatus: (callback: (msg: string) => void) => {
    ipcRenderer.on('server-status', (_, msg) => callback(msg))
  },
  onGatewayStatus: (callback: (msg: string) => void) => {
    ipcRenderer.on('gateway-status', (_, msg) => callback(msg))
  },
  onUpdateStatus: (callback: (msg: string) => void) => {
    ipcRenderer.on('update-status', (_, msg) => callback(msg))
  }
}

contextBridge.exposeInMainWorld('hermesApp', api)

export type HermesAppAPI = typeof api
