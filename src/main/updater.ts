import { app } from 'electron'
import { EventEmitter } from 'events'
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, createWriteStream } from 'fs'
import { join, dirname } from 'path'
import https from 'https'
import { execSync } from 'child_process'
import { pipeline } from 'stream'
import { promisify } from 'util'

const streamPipeline = promisify(pipeline)

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string
  updated: boolean
  newVersion?: string
  error?: string
}

export class UpdateManager extends EventEmitter {
  private lastResult: UpdateCheckResult | null = null

  private emitStatus(msg: string): void { this.emit('status', msg) }

  private getBundledDir(): string {
    const exeDir = dirname(process.execPath)
    const unpacked = join(exeDir, 'resources', 'app.asar.unpacked', 'resources', 'web-ui', 'dist')
    if (existsSync(unpacked)) return unpacked
    const packaged = join(exeDir, 'resources', 'web-ui', 'dist')
    if (existsSync(packaged)) return packaged
    const dev = join(app.getAppPath(), 'resources', 'web-ui', 'dist')
    if (existsSync(dev)) return dev
    return ''
  }

  getCurrentVersion(): string | null {
    try {
      const dir = this.getBundledDir()
      const vFile = join(dir, 'server', 'version.json')
      if (existsSync(vFile)) return JSON.parse(readFileSync(vFile, 'utf-8')).version || null
    } catch {}
    return null
  }

  private fetchLatestVersion(): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = https.get('https://registry.npmjs.org/hermes-web-ui/latest', {
        headers: { 'Accept': 'application/json' }
      }, (res) => {
        let data = ''
        res.on('data', chunk => data += chunk)
        res.on('end', () => {
          try { resolve(JSON.parse(data).version) }
          catch { reject(new Error('解析 npm 注册表响应失败')) }
        })
      })
      req.on('error', reject)
      req.setTimeout(10000, () => { req.destroy(); reject(new Error('npm 注册表请求超时')) })
    })
  }

  private fetchTarballUrl(version: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = https.get(`https://registry.npmjs.org/hermes-web-ui/${version}`, {
        headers: { 'Accept': 'application/json' }
      }, (res) => {
        let data = ''
        res.on('data', chunk => data += chunk)
        res.on('end', () => {
          try { resolve(JSON.parse(data).dist.tarball) }
          catch { reject(new Error('解析下载链接失败')) }
        })
      })
      req.on('error', reject)
      req.setTimeout(10000, () => { req.destroy(); reject(new Error('注册表请求超时')) })
    })
  }

  private downloadFile(url: string, destPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const followRedirect = (u: string, depth: number = 0) => {
        if (depth > 5) return reject(new Error('重定向次数过多'))
        https.get(u, (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            followRedirect(res.headers.location, depth + 1)
            return
          }
          if (res.statusCode !== 200) return reject(new Error(`下载失败: HTTP ${res.statusCode}`))
          const ws = createWriteStream(destPath)
          res.pipe(ws)
          ws.on('finish', () => ws.close(() => resolve()))
          ws.on('error', reject)
        }).on('error', reject)
      }
      followRedirect(url)
    })
  }

  private compareVersions(a: string, b: string): number {
    const pa = a.split('.').map(Number)
    const pb = b.split('.').map(Number)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const na = pa[i] || 0, nb = pb[i] || 0
      if (na > nb) return 1; if (na < nb) return -1
    }
    return 0
  }

  private extractTarball(tgzPath: string, destDir: string): void {
    execSync(`tar -xzf "${tgzPath}" -C "${destDir}" --strip-components=1 package/dist`, {
      windowsHide: true, timeout: 60000
    })
  }

  private writeVersion(distDir: string, version: string): void {
    const serverDir = join(distDir, 'server')
    mkdirSync(serverDir, { recursive: true })
    writeFileSync(join(serverDir, 'version.json'), JSON.stringify({ version }), 'utf-8')
  }

  async checkAndUpdate(force: boolean = false): Promise<UpdateCheckResult> {
    const currentVersion = this.getCurrentVersion()

    if (!currentVersion) {
      this.emitStatus('未找到 hermes-web-ui，正在下载...')
      return this.performInstall()
    }

    this.emitStatus(`当前版本: v${currentVersion}，正在检查更新...`)

    try {
      const latestVersion = await this.fetchLatestVersion()

      if (this.compareVersions(latestVersion, currentVersion) <= 0) {
        const result: UpdateCheckResult = { currentVersion, latestVersion, updated: false }
        this.lastResult = result
        return result
      }

      this.emitStatus(`发现新版本: v${latestVersion}，正在下载...`)
      return this.performUpdate(currentVersion, latestVersion)
    } catch (err: any) {
      const result: UpdateCheckResult = { currentVersion, latestVersion: '未知', updated: false, error: err.message }
      this.lastResult = result
      return result
    }
  }

  private async performInstall(): Promise<UpdateCheckResult> {
    const result: UpdateCheckResult = { currentVersion: '无', latestVersion: '未知', updated: false }
    try {
      const latestVersion = await this.fetchLatestVersion()
      result.latestVersion = latestVersion

      const tarballUrl = await this.fetchTarballUrl(latestVersion)
      const tgzPath = join(app.getPath('temp'), `hermes-web-ui-${latestVersion}.tgz`)

      this.emitStatus(`正在下载 hermes-web-ui v${latestVersion}...`)
      await this.downloadFile(tarballUrl, tgzPath)

      const distDir = this.getBundledDir() || join(dirname(process.execPath), 'resources', 'web-ui', 'dist')
      const tempDistDir = distDir + '-update'

      this.emitStatus('正在解压...')
      mkdirSync(tempDistDir, { recursive: true })
      this.extractTarball(tgzPath, tempDistDir)
      this.writeVersion(tempDistDir, latestVersion)

      if (existsSync(distDir)) rmSync(distDir, { recursive: true, force: true })
      renameSync(tempDistDir, distDir)

      try { rmSync(tgzPath, { force: true }) } catch {}

      result.currentVersion = latestVersion
      result.updated = true
      result.newVersion = latestVersion
      this.emitStatus(`已安装 v${latestVersion}`)
    } catch (err: any) {
      result.error = err.message
      this.emitStatus(`安装失败: ${err.message}`)
    }
    this.lastResult = result
    return result
  }

  private async performUpdate(currentVersion: string, latestVersion: string): Promise<UpdateCheckResult> {
    const result: UpdateCheckResult = { currentVersion, latestVersion, updated: false }
    try {
      const tarballUrl = await this.fetchTarballUrl(latestVersion)
      const tgzPath = join(app.getPath('temp'), `hermes-web-ui-${latestVersion}.tgz`)

      this.emitStatus(`正在下载 v${latestVersion}...`)
      await this.downloadFile(tarballUrl, tgzPath)

      const distDir = this.getBundledDir()
      const tempDistDir = distDir + '-update'

      this.emitStatus('正在解压更新...')
      if (existsSync(tempDistDir)) rmSync(tempDistDir, { recursive: true, force: true })
      mkdirSync(tempDistDir, { recursive: true })
      this.extractTarball(tgzPath, tempDistDir)
      this.writeVersion(tempDistDir, latestVersion)

      const backupDir = distDir + '-old'
      renameSync(distDir, backupDir)
      renameSync(tempDistDir, distDir)

      try { rmSync(backupDir, { recursive: true, force: true }) } catch {}
      try { rmSync(tgzPath, { force: true }) } catch {}

      result.updated = true
      result.newVersion = latestVersion
      this.emitStatus(`已更新至 v${latestVersion}`)
    } catch (err: any) {
      result.error = err.message
      this.emitStatus(`更新失败: ${err.message}`)
    }
    this.lastResult = result
    return result
  }

  getLastCheckResult(): UpdateCheckResult | null { return this.lastResult }
}