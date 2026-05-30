import { spawn, execSync, execFileSync } from 'child_process'
import { EventEmitter } from 'events'
import { existsSync } from 'fs'
import { join, delimiter, dirname } from 'path'
import { dialog, shell } from 'electron'

export interface GatewayStatus {
  running: boolean
  pid: number | null
  profile: string
  cliFound: boolean
}

export class HermesGatewayManager extends EventEmitter {
  private _status: GatewayStatus = { running: false, pid: null, profile: 'default', cliFound: false }
  private checkInterval: ReturnType<typeof setInterval> | null = null

  constructor() {
    super()
  }

  getStatus(): GatewayStatus { return { ...this._status } }
  private emitStatus(msg: string): void { this.emit('status', msg) }

  private getHermesBin(): string | null {
    const candidates = [
      join(process.env.LOCALAPPDATA || '', 'hermes', 'hermes-agent', 'venv', 'Scripts', 'hermes.exe'),
    ]
    for (const candidate of candidates) {
      if (candidate !== 'hermes' && existsSync(candidate)) return candidate
    }
    try {
      const result = execFileSync('where', ['hermes'], {
        encoding: 'utf-8', windowsHide: true, timeout: 5000
      }).trim()
      if (result) return result.split('\n')[0].trim()
    } catch {}
    return null
  }

  private getEnv(): NodeJS.ProcessEnv {
    const bin = this.getHermesBin()
    return {
      ...process.env,
      PATH: [
        bin ? dirname(bin) : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'hermes', 'hermes-agent', 'venv', 'Scripts') : '',
        process.env.PATH
      ].filter(Boolean).join(delimiter)
    }
  }

  async checkStatus(): Promise<GatewayStatus> {
    const hermesBin = this.getHermesBin()
    if (!hermesBin) {
      this._status = { running: false, pid: null, profile: 'default', cliFound: false }
      return { ...this._status }
    }

    this._status.cliFound = true

    try {
      const output = execFileSync(hermesBin, ['gateway', 'status'], {
        encoding: 'utf-8', windowsHide: true, timeout: 15000, env: this.getEnv()
      })
      const running = output.includes('Gateway process running')
      let pid: number | null = null
      const pidMatch = output.match(/PID:\s*(\d+)/)
      if (pidMatch) pid = parseInt(pidMatch[1], 10)
      this._status = { running, pid, profile: 'default', cliFound: true }
    } catch {
      this._status = { running: false, pid: null, profile: 'default', cliFound: true }
    }
    return { ...this._status }
  }

  async promptInstall(): Promise<boolean> {
    const result = await dialog.showMessageBox({
      type: 'warning',
      title: '需要安装 Hermes CLI',
      message: 'Hermes CLI (hermes-agent) 尚未安装。',
      detail: 'Hermes 网关需要 hermes-agent Python 包。\n\n' +
              '请在终端中运行以下命令进行安装：\n\n' +
              'pip install hermes-agent\n\n' +
              '或访问 Hermes 官网获取安装说明。',
      buttons: ['打开安装指南', '我已安装', '跳过'],
      defaultId: 0,
      cancelId: 2
    })

    if (result.response === 0) {
      shell.openExternal('https://pypi.org/project/hermes-agent/')
      return false
    }
    if (result.response === 1) {
      const status = await this.checkStatus()
      if (!status.cliFound) {
        await dialog.showMessageBox({
          type: 'error',
          title: '仍未检测到',
          message: '仍未检测到 Hermes CLI，请确保已安装并添加到系统 PATH 中。',
          buttons: ['确定']
        })
        return false
      }
      return true
    }
    return false
  }

  async start(): Promise<void> {
    const status = await this.checkStatus()

    if (!status.cliFound) {
      this.emitStatus('未找到 Hermes CLI')
      throw new Error('Hermes CLI (hermes-agent) 未安装')
    }

    if (status.running) {
      this.emitStatus(`网关已在运行中 (PID: ${status.pid})`)
      return
    }

    this.emitStatus('正在启动 Hermes 网关...')
    const hermesBin = this.getHermesBin()!

    try {
      execFileSync(hermesBin, ['gateway', 'start'], {
        encoding: 'utf-8', windowsHide: true, timeout: 30000, env: this.getEnv()
      })
      this.emitStatus('网关启动指令已发送')

      const maxWait = 30000
      const startTime = Date.now()
      while (Date.now() - startTime < maxWait) {
        const s = await this.checkStatus()
        if (s.running) {
          this.emitStatus(`网关已启动 (PID: ${s.pid})`)
          return
        }
        await new Promise(resolve => setTimeout(resolve, 1000))
      }
      throw new Error('网关启动超时')
    } catch (err: any) {
      this.emitStatus(`网关启动失败: ${err.message}`)
      throw err
    }
  }

  async stop(): Promise<void> {
    const status = await this.checkStatus()
    if (!status.running) {
      this.emitStatus('网关未在运行')
      return
    }
    this.emitStatus('正在停止网关...')
    try {
      execFileSync(this.getHermesBin()!, ['gateway', 'stop'], {
        encoding: 'utf-8', windowsHide: true, timeout: 15000, env: this.getEnv()
      })
      this._status = { running: false, pid: null, profile: 'default', cliFound: true }
      this.emitStatus('网关已停止')
    } catch (err: any) {
      this.emitStatus(`网关停止失败: ${err.message}`)
    }
  }

  startMonitoring(intervalMs: number = 10000): void {
    if (this.checkInterval) return
    this.checkInterval = setInterval(async () => { await this.checkStatus() }, intervalMs)
  }

  stopMonitoring(): void {
    if (this.checkInterval) { clearInterval(this.checkInterval); this.checkInterval = null }
  }
}