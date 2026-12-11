// Human-readable router log and a structured record for each model call.
import fs from 'node:fs'
import { paths } from './config.js'

const ROUTER_LOG_MAX = 5 * 1024 * 1024
const REQUEST_LOG_MAX = 50 * 1024 * 1024
const KEEP = 3

function rotate(file, max) {
  try {
    if (fs.statSync(file).size < max) return
  } catch {
    return
  }
  for (let i = KEEP - 1; i >= 1; i--) {
    try { fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`) } catch {}
  }
  try { fs.renameSync(file, `${file}.1`) } catch {}
}

const pad = (n) => String(n).padStart(2, '0')
export function stamp(date = new Date()) {
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

let routerWrites = 0
export function line(text) {
  if (++routerWrites % 200 === 0) rotate(paths.routerLog, ROUTER_LOG_MAX)
  try { fs.appendFileSync(paths.routerLog, `${stamp()} ${text}\n`) } catch {}
}

let requestWrites = 0
export function logRequest(entry) {
  if (++requestWrites % 500 === 0) rotate(paths.requestLog, REQUEST_LOG_MAX)
  try { fs.appendFileSync(paths.requestLog, JSON.stringify(entry) + '\n') } catch {}
}
