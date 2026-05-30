import { app, BrowserWindow, shell, Tray, Menu, nativeImage, ipcMain, dialog } from 'electron'
import { join } from 'path'
import { HermesServerManager } from './hermes-server'
import { HermesGatewayManager } from './hermes-gateway'
import { UpdateManager } from './updater'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let hermesServer: HermesServerManager
let gatewayManager: HermesGatewayManager
let updater: UpdateManager
let isQuitting = false

const APP_PORT = 8648
const APP_URL = `http://localhost:${APP_PORT}`

function createLoadingWindow(): BrowserWindow {
  mainWindow = new BrowserWindow({
    width: 520,
    height: 420,
    resizable: false,
    center: true,
    skipTaskbar: false,
    icon: join(__dirname, '../../resources/icon.ico'),
    backgroundColor: '#1a1a2e',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.loadFile(join(__dirname, '../renderer/index.html'))

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  return mainWindow
}

function switchToAppView(): void {
  if (!mainWindow) return

  mainWindow.setResizable(true)
  mainWindow.setMinimumSize(800, 600)
  mainWindow.setSize(1280, 800)
  mainWindow.center()

  mainWindow.loadURL(APP_URL)

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
}

function send(channel: string, msg: string): void {
  mainWindow?.webContents.send(channel, msg)
}

function createTray(): void {
  const iconPath = join(__dirname, '../../resources/icon.ico')
  let icon: nativeImage
  try {
    icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) throw new Error('empty')
  } catch {
    icon = nativeImage.createEmpty()
  }

  tray = new Tray(icon.isEmpty() ? icon : icon.resize({ width: 16, height: 16 }))
  tray.setToolTip('Hermes WebUI')

  function rebuildMenu() {
    const gwStatus = gatewayManager.getStatus()
    const srvStatus = hermesServer.getStatus()
    const webUIVersion = hermesServer.getVersion()

    const contextMenu = Menu.buildFromTemplate([
      {
        label: '显示窗口',
        click: () => { mainWindow?.show(); mainWindow?.focus() }
      },
      { type: 'separator' },
      {
        label: `WebUI 版本: v${webUIVersion || '未知'}`,
        enabled: false
      },
      {
        label: `网关: ${gwStatus.running ? '运行中' : gwStatus.cliFound ? '已停止' : '未安装'}`,
        enabled: false
      },
      {
        label: `服务端: ${srvStatus.running ? '运行中' : '已停止'}`,
        enabled: false
      },
      { type: 'separator' },
      {
        label: '重启网关',
        enabled: gwStatus.cliFound,
        click: async () => {
          await gatewayManager.stop()
          await gatewayManager.start()
          rebuildMenu()
        }
      },
      {
        label: '重启服务端',
        click: async () => {
          await hermesServer.restart()
          rebuildMenu()
        }
      },
      {
        label: '检查更新',
        click: async () => {
          const result = await updater.checkAndUpdate(true)
          if (result.updated) {
            dialog.showMessageBox(mainWindow!, {
              type: 'info',
              title: '更新完成',
              message: `Hermes WebUI 已更新至 v${result.newVersion}`,
              buttons: ['确定']
            })
            await hermesServer.restart()
            switchToAppView()
          } else {
            dialog.showMessageBox(mainWindow!, {
              type: 'info',
              title: '无更新',
              message: result.error
                ? `检查更新失败: ${result.error}`
                : `已是最新版本 (v${result.currentVersion})`,
              buttons: ['确定']
            })
          }
          rebuildMenu()
        }
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => { isQuitting = true; app.quit() }
      }
    ])

    tray?.setContextMenu(contextMenu)
  }

  tray.on('double-click', () => {
    mainWindow?.show()
    mainWindow?.focus()
  })

  gatewayManager.on('status', () => rebuildMenu())
  hermesServer.on('status', () => rebuildMenu())

  rebuildMenu()
}

function setupIPC(): void {
  ipcMain.on('minimize-window', () => mainWindow?.minimize())
  ipcMain.on('close-window', () => mainWindow?.hide())
  ipcMain.handle('get-server-status', () => hermesServer.getStatus())
  ipcMain.handle('get-gateway-status', () => gatewayManager.getStatus())
  ipcMain.handle('get-update-status', () => updater.getLastCheckResult())
}

app.whenReady().then(async () => {
  createLoadingWindow()
  setupIPC()

  gatewayManager = new HermesGatewayManager()
  hermesServer = new HermesServerManager(APP_PORT)
  updater = new UpdateManager()

  gatewayManager.on('status', (msg: string) => send('gateway-status', msg))
  hermesServer.on('status', (msg: string) => send('server-status', msg))
  updater.on('status', (msg: string) => send('update-status', msg))

  createTray()

  try {
    // Step 1: Try to start gateway (non-blocking, app works without it)
    send('gateway-status', '正在检查网关...')
    try {
      await gatewayManager.start()
    } catch (gwErr: any) {
      send('gateway-status', `网关不可用: ${gwErr.message}`)
    }

    // Step 2: Check for web-ui updates
    send('update-status', '正在检查更新...')
    try {
      const updateResult = await updater.checkAndUpdate(false)
      if (updateResult.updated) {
        send('update-status', `已更新至 v${updateResult.newVersion}`)
      } else if (updateResult.error) {
        send('update-status', `检查更新失败: ${updateResult.error}`)
      } else {
        send('update-status', `v${updateResult.currentVersion} (最新版本)`)
      }
    } catch (updateErr: any) {
      send('update-status', `更新检查跳过: ${updateErr.message}`)
    }

    // Step 3: Start web-ui server (always runs, independent of gateway)
    send('server-status', '正在启动 Hermes WebUI 服务端...')
    await hermesServer.start()

    send('server-status', '正在加载界面...')
    await new Promise(resolve => setTimeout(resolve, 600))

    // Step 4: Switch to app view
    switchToAppView()
  } catch (err: any) {
    send('server-status', `错误: ${err.message}`)
  }
})

app.on('before-quit', async () => {
  isQuitting = true
  gatewayManager?.stopMonitoring()
  if (hermesServer) await hermesServer.stop()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  mainWindow?.show()
})