import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LABEL, plist } from '../src/autostart.js'

test('the LaunchAgent runs the supervisor with Node and Codex on PATH', () => {
  const xml = plist({ node: '/Users/a/.nvm/versions/node/v24.1.0/bin/node', codex: '/Users/a/.nvm/versions/node/v24.1.0/bin/codex', home: '/Users/a/.eddy' })
  assert.match(xml, new RegExp(`<key>Label</key><string>${LABEL.replace(/\./g, '\\.')}</string>`))
  assert.match(xml, /<string>\/Users\/a\/\.nvm\/versions\/node\/v24\.1\.0\/bin\/node<\/string><string>[^<]*supervisor\.js<\/string>/)
  assert.match(xml, /<key>PATH<\/key><string>\/Users\/a\/\.nvm\/versions\/node\/v24\.1\.0\/bin:\/usr\/local\/bin/)
  assert.match(xml, /<key>EDDY_HOME<\/key><string>\/Users\/a\/\.eddy<\/string>/)
  assert.match(xml, /<key>RunAtLoad<\/key><true\/>/)
  assert.doesNotMatch(xml, /KeepAlive/, 'eddy stop stays stopped until the next login')
})

test('paths with markup characters are escaped', () => {
  assert.match(plist({ node: '/a&b/node', home: '/h' }), /\/a&amp;b\/node/)
})
