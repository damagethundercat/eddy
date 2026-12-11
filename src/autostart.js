// Starts Eddy's supervisor when the person logs in. Claude Desktop sends nothing while its pinned
// proxy is down, so a Desktop connection needs Eddy running from login on.
//   macOS    a LaunchAgent (~/Library/LaunchAgents) running the supervisor as the job itself.
//   Windows  a scheduled task at logon for the current user, run hidden through conhost.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { paths } from './config.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const supervisor = path.join(root, 'src', 'supervisor.js')
export const TASK = 'EddyRouter'
export const LABEL = 'dev.eddy.router'
const plistFile = () => path.join(os.homedir(), 'Library', 'LaunchAgents', LABEL + '.plist')

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The LaunchAgent. PATH holds Node's and Codex's folders: launchd starts jobs with a bare PATH. */
export function plist({ node = process.execPath, codex = null, home = paths.home } = {}) {
  const dirs = [path.dirname(node), ...(codex ? [path.dirname(codex)] : []), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
  const env = { PATH: [...new Set(dirs)].join(':'), EDDY_HOME: home }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(node)}</string><string>${xml(supervisor)}</string></array>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>StandardErrorPath</key><string>${xml(path.join(paths.logs, 'launchd.log'))}</string>
</dict>
</plist>
`
}

function ps(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).trim()
}
const quote = (s) => String(s).replace(/'/g, "''")

export function enable({ codex = null } = {}) {
  if (process.platform === 'darwin') {
    const file = plistFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, plist({ codex }))
    const domain = `gui/${process.getuid()}`
    try { execFileSync('/bin/launchctl', ['bootout', `${domain}/${LABEL}`], { stdio: 'ignore' }) } catch {}
    // Loading runs it once now; a supervisor already running makes the new one exit at once.
    execFileSync('/bin/launchctl', ['bootstrap', domain, file], { stdio: 'ignore' })
    return { autostart: file }
  }
  if (process.platform === 'win32') {
    ps([
      `$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ('--headless "' + '${quote(process.execPath)}' + '" "' + '${quote(supervisor)}' + '"')`,
      `$t = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME`,
      `$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0 -StartWhenAvailable -MultipleInstances IgnoreNew`,
      `$p = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited`,
      `Register-ScheduledTask -TaskName ${TASK} -Action $a -Trigger $t -Settings $s -Principal $p -Force | Out-Null`,
    ].join('; '))
    return { autostart: TASK }
  }
  throw new Error('Autostart is supported on Windows and macOS only')
}

export function disable() {
  if (process.platform === 'darwin') {
    try { execFileSync('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`], { stdio: 'ignore' }) } catch {}
    const existed = fs.existsSync(plistFile())
    fs.rmSync(plistFile(), { force: true })
    return existed
  }
  if (process.platform === 'win32') {
    try { ps(`Unregister-ScheduledTask -TaskName ${TASK} -Confirm:$false -ErrorAction Stop`); return true } catch { return false }
  }
  return false
}

export function enabled() {
  if (process.platform === 'darwin') return fs.existsSync(plistFile())
  if (process.platform === 'win32') {
    try { ps(`Get-ScheduledTask -TaskName ${TASK} -ErrorAction Stop | Out-Null`); return true } catch { return false }
  }
  return false
}
