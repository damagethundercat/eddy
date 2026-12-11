import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/gen-certs.js', import.meta.url))

test('renewing the leaf keeps the trusted CA and signs the new leaf with it', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'eddy-certs-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const env = { ...process.env, EDDY_HOME: home }
  const gen = (...args) => execFileSync(process.execPath, [script, ...args], { env, stdio: 'ignore' })
  const read = (name) => new X509Certificate(fs.readFileSync(path.join(home, 'certs', name)))
  gen()
  const ca = read('ca.pem')
  const leaf = read('leaf.pem')
  gen('--renew-leaf')
  const renewedCa = read('ca.pem')
  const renewed = read('leaf.pem')
  assert.equal(renewedCa.fingerprint256, ca.fingerprint256, 'the CA the OS trusts is untouched')
  assert.notEqual(renewed.serialNumber, leaf.serialNumber)
  assert.ok(renewed.verify(ca.publicKey), 'the new leaf is signed by the same CA')
  assert.match(renewed.subjectAltName, /api\.anthropic\.com/)
})
