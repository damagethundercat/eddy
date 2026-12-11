// Creates the local CA and one leaf certificate (SAN: every host the router may intercept) with the
// openssl that ships with Git for Windows. Run once; re-run with --force to replace.
// --renew-leaf replaces only the leaf, signed by the existing CA: the CA the OS trusts stays.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ensureDirs, paths } from '../src/config.js'

const HOSTS = ['api.anthropic.com', 'claude.ai']
const force = process.argv.includes('--force')
const renewLeaf = process.argv.includes('--renew-leaf')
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
const leafOnly = [paths.leafKey, paths.leafCert]
const destinations = [paths.caKey, paths.caCert, paths.leafKey, paths.leafCert]
if (renewLeaf && ![paths.caKey, paths.caCert].every(file => fs.existsSync(file))) throw new Error('No CA to sign a new leaf with; run eddy install')
if (!force && !renewLeaf && destinations.every(file => fs.existsSync(file))) {
  console.log(`certificates already exist in ${paths.certs} (use --force to replace)`)
  process.exit(0)
}
if (!force && !renewLeaf && destinations.some(file => fs.existsSync(file))) {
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
  const [caKey, ca, leafKey, leaf] = renewLeaf
    ? [paths.caKey, paths.caCert, ...leafOnly.map(file => path.join(tmp, path.basename(file)))]
    : destinations.map(file => path.join(tmp, path.basename(file)))
  if (!renewLeaf) {
    run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '3650',
      '-keyout', caKey, '-out', ca, '-config', caExt])
  }
  const csr = path.join(tmp, 'leaf.csr')
  run(['req', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-keyout', leafKey, '-out', csr,
    '-subj', `/CN=${HOSTS[0]}`])
  run(['x509', '-req', '-in', csr, '-CA', ca, '-CAkey', caKey, '-CAserial', path.join(tmp, 'ca.srl'), '-CAcreateserial',
    '-out', leaf, '-days', '365', '-sha256', '-extfile', ext])
  for (const file of renewLeaf ? leafOnly : destinations) fs.renameSync(path.join(tmp, path.basename(file)), file)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log(renewLeaf ? `renewed ${paths.leafCert}` : `created ${paths.caCert} and ${paths.leafCert} for ${HOSTS.join(', ')}`)
