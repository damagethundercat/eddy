// Creates the local CA and one leaf certificate (SAN: every host the router may intercept) with the
// openssl that ships with Git for Windows. Run once; re-run with --force to replace.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ensureDirs, paths } from '../src/config.js'

const HOSTS = ['api.anthropic.com', 'claude.ai']
const force = process.argv.includes('--force')
process.umask(0o077)

function openssl() {
  const candidates = [
    process.env.OPENSSL,
    'C:/Program Files/Git/usr/bin/openssl.exe',
    'C:/Program Files/Git/mingw64/bin/openssl.exe',
    'openssl',
  ].filter(Boolean)
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['version'], { stdio: 'ignore' })
      return bin
    } catch {}
  }
  throw new Error('openssl not found (set OPENSSL=<path>)')
}

ensureDirs()
const destinations = [paths.caKey, paths.caCert, paths.leafKey, paths.leafCert]
if (!force && destinations.every(file => fs.existsSync(file))) {
  console.log(`certificates already exist in ${paths.certs} (use --force to replace)`)
  process.exit(0)
}
if (!force && destinations.some(file => fs.existsSync(file))) {
  throw new Error('The certificate set is incomplete. Restore the existing files or use a new Eddy profile.')
}

const bin = openssl()
const run = (args) => execFileSync(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] })
const tmp = fs.mkdtempSync(path.join(paths.certs, '.generate-'))
const ext = path.join(tmp, 'leaf.ext')
fs.writeFileSync(ext, [
  'basicConstraints=CA:FALSE',
  'keyUsage=digitalSignature,keyEncipherment',
  'extendedKeyUsage=serverAuth',
  `subjectAltName=${HOSTS.map((h) => `DNS:${h}`).join(',')}`,
].join('\n'))
const caExt = path.join(tmp, 'ca.ext')
fs.writeFileSync(caExt, [
  '[req]', 'distinguished_name=dn', 'x509_extensions=v3_ca', 'prompt=no',
  '[dn]', 'CN=Eddy local CA',
  '[v3_ca]', 'basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign,cRLSign', 'subjectKeyIdentifier=hash',
].join('\n'))

try {
  const [caKey, ca, leafKey, leaf] = destinations.map(file => path.join(tmp, path.basename(file)))
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '3650',
    '-keyout', caKey, '-out', ca, '-config', caExt])
  const csr = path.join(tmp, 'leaf.csr')
  run(['req', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-keyout', leafKey, '-out', csr,
    '-subj', `/CN=${HOSTS[0]}`])
  run(['x509', '-req', '-in', csr, '-CA', ca, '-CAkey', caKey, '-CAcreateserial',
    '-out', leaf, '-days', '365', '-sha256', '-extfile', ext])
  for (const file of destinations) fs.renameSync(path.join(tmp, path.basename(file)), file)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log(`created ${paths.caCert} and ${paths.leafCert} for ${HOSTS.join(', ')}`)
