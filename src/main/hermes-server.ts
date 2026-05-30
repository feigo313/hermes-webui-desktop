import { app } from 'electron'
import { spawn, execFileSync } from 'child_process'
import { EventEmitter } from 'events'
import { existsSync, readFileSync } from 'fs'
import { join, delimiter, dirname } from 'path'
import { homedir } from 'os'
import http from 'http'
import net from 'net'

export interface ServerStatus {
  running: boolean
  port: number
  version: string | null
  pid: number | null
}

export class HermesServerManager extends EventEmitter {
  private port: number
  private childProcess: ReturnType<typeof spawn> | null = null
  private _status: ServerStatus = { running: false, port: 0, version: null, pid: null }

  constructor(port: number = 8648) {
    super()
    this.port = port
  }

  getStatus(): ServerStatus { return { ...this._status } }
  private emitStatus(msg: string): void { this.emit('status', msg) }

  getBundledDir(): string {
    const exeDir = dirname(process.execPath)
    const unpacked = join(exeDir, 'resources', 'app.asar.unpacked', 'resources', 'web-ui', 'dist')
    if (existsSync(unpacked)) return unpacked
    const packaged = join(exeDir, 'resources', 'web-ui', 'dist')
    if (existsSync(packaged)) return packaged
    const dev = join(app.getAppPath(), 'resources', 'web-ui', 'dist')
    if (existsSync(dev)) return dev
    return ''
  }

  private getNodeModulesDir(): string {
    const distDir = this.getBundledDir()
    if (!distDir) return ''
    const parentDir = dirname(distDir)
    const nmDir = join(parentDir, 'node_modules')
    if (existsSync(nmDir)) return nmDir
    return ''
  }

  getBundledVersion(): string | null {
    try {
      const vFile = join(this.getBundledDir(), 'server', 'version.json')
      if (existsSync(vFile)) return JSON.parse(readFileSync(vFile, 'utf-8')).version || null
    } catch {}
    return null
  }

  private getPackageDir(): string {
    const bundled = this.getBundledDir()
    if (bundled && existsSync(join(bundled, 'server', 'index.js'))) return bundled

    try {
      const npmBin = process.platform === 'win32'
        ? join(dirname(process.execPath), 'npm.cmd')
        : join(dirname(process.execPath), 'npm')
      const prefix = execFileSync(npmBin, ['prefix', '-g'], {
        encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe']
      }).trim()
      const dir = join(prefix, 'node_modules', 'hermes-web-ui')
      if (existsSync(dir)) return dir
    } catch {}

    const fallback = join(homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', 'hermes-web-ui')
    if (existsSync(fallback)) return fallback

    throw new Error('未找到 hermes-web-ui，内置 WebUI 可能已损坏。')
  }

  private getSystemNode(): string {
    try {
      const out = execFileSync('where', ['node'], { encoding: 'utf-8', windowsHide: true, timeout: 5000 })
      const first = out.trim().split('\n')[0].trim()
      if (first && existsSync(first)) return first
    } catch {}
    const candidates = [
      join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
      join(process.env.LOCALAPPDATA || '', 'Programs', 'nodejs', 'node.exe'),
    ]
    for (const c of candidates) {
      if (existsSync(c)) return c
    }
    throw new Error('未找到 Node.js，请安装 Node.js 以运行 Hermes WebUI。')
  }

  private async isPortInUse(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const server = net.createServer()
      server.once('error', () => resolve(true))
      server.once('listening', () => { server.close(); resolve(false) })
      server.listen(port, '127.0.0.1')
    })
  }

  private async waitForPort(port: number, timeout: number = 30000): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      const ok = await new Promise<boolean>((resolve) => {
        const req = http.get(`http://127.0.0.1:${port}`, (res) => {
          res.resume(); resolve(true)
        })
        req.on('error', () => resolve(false))
        req.setTimeout(1500, () => { req.destroy(); resolve(false) })
      })
      if (ok) return
      await new Promise(r => setTimeout(r, 500))
    }
    throw new Error(`端口 ${port} 在 ${timeout}ms 内未就绪`)
  }

  getVersion(): string | null {
    try {
      const pkgDir = this.getPackageDir()
      const vFile = join(pkgDir, 'server', 'version.json')
      if (existsSync(vFile)) return JSON.parse(readFileSync(vFile, 'utf-8')).version || null
      const pkgJson = join(pkgDir, 'package.json')
      if (existsSync(pkgJson)) return JSON.parse(readFileSync(pkgJson, 'utf-8')).version || null
    } catch {}
    return null
  }

  async start(): Promise<void> {
    if (await this.isPortInUse(this.port)) {
      this._status = { running: true, port: this.port, version: this.getVersion(), pid: null }
      this.emitStatus('服务端已在运行中，已连接')
      return
    }

    this.emitStatus('正在启动 hermes-web-ui 服务端...')

    const pkgDir = this.getPackageDir()
    const serverEntry = join(pkgDir, 'server', 'index.js')
    if (!existsSync(serverEntry)) throw new Error(`服务端入口未找到: ${serverEntry}`)

    const nodeExe = this.getSystemNode()

    const nodeModulesDir = this.getNodeModulesDir()
    const env: Record<string, string | undefined> = {
      ...process.env,
      PORT: String(this.port),
      NODE_ENV: 'production'
    }
    if (nodeModulesDir) {
      const existing = env.NODE_PATH || ''
      env.NODE_PATH = existing ? `${nodeModulesDir}${delimiter}${existing}` : nodeModulesDir
    }

    const child = spawn(nodeExe, [serverEntry], {
      env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: false
    })

    this.childProcess = child
    this._status.pid = child.pid || null

    child.stdout?.on('data', (d: Buffer) => {
      const msg = d.toString().trim()
      if (msg) this.emitStatus(msg.length > 80 ? msg.slice(0, 80) + '...' : msg)
    })
    child.stderr?.on('data', (d: Buffer) => {
      const msg = d.toString().trim()
      if (msg) this.emitStatus(msg.length > 80 ? msg.slice(0, 80) + '...' : msg)
    })
    child.on('exit', (code) => {
      this.childProcess = null
      this._status = { running: false, port: this.port, version: null, pid: null }
      if (code !== 0 && code !== null) this.emitStatus(`服务端已退出 (${code})`)
    })
    child.on('error', (err) => this.emitStatus(`服务端错误: ${err.message}`))

    await this.waitForPort(this.port, 30000)

    this._status = { running: true, port: this.port, version: this.getVersion(), pid: child.pid || null }
    this.emitStatus('服务端已启动')
  }

  async stop(): Promise<void> {
    if (this.childProcess && !this.childProcess.killed) {
      this.emitStatus('正在停止服务端...')
      this.childProcess.kill()
      await new Promise<void>((resolve) => {
        if (!this.childProcess) return resolve()
        this.childProcess.on('exit', () => resolve())
        setTimeout(() => {
          if (this.childProcess && !this.childProcess.killed) this.childProcess.kill('SIGKILL')
          resolve()
        }, 5000)
      })
    }
    this._status = { running: false, port: this.port, version: null, pid: null }
    this.emitStatus('服务端已停止')
  }

  async restart(): Promise<void> {
    await this.stop()
    await new Promise(r => setTimeout(r, 1000))
    await this.start()
  }
}