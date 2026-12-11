// Cordis inject contract test.
//
// Cordis resolves `ctx.<service>` through a proxy that throws
// `cannot get property "<name>" without inject` when a service was not
// declared. Remote namespaces are declared per namespace (`remote.session`,
// `remote.subagents`, ...), so declaring the bare `remote` is NOT enough.
//
// This test statically scans client.js for `remote.<ns>.<method>` usages and
// asserts every namespace appears in the client plugin's `inject` array.
// Regression: v1.5.3 shipped without `remote.subagents`, so every broadcast
// prompt failed at runtime with `cannot get property "remote.subagents"`.
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const src = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

const failures = []
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures.push(`${label}\n    actual:   ${JSON.stringify(actual)}\n    expected: ${JSON.stringify(expected)}`)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
}

// ---- the declared inject list ---------------------------------------------
const injectMatch = /inject:\s*\[([^\]]*)\]/.exec(src)
if (injectMatch === null) {
  console.error('FAIL  client.js: no inject array found')
  process.exit(1)
}
const declared = injectMatch[1]
  .split(',')
  .map(part => part.trim().replace(/^['"]|['"]$/g, ''))
  .filter(Boolean)

// ---- remote namespaces the code actually touches --------------------------
const used = new Set()
for (const match of src.matchAll(/\bremote\.([A-Za-z_$][\w$]*)\s*\./g)) used.add(match[1])
// `remote.$on` / `remote.$mount` are methods on the base service, not namespaces.
for (const match of src.matchAll(/\bremote\.([A-Za-z_$][\w$]*)\s*\(/g)) used.add(match[1])
used.delete('$on')
used.delete('$mount')
used.delete('$off')

const missing = [...used].filter(ns => !declared.includes(`remote.${ns}`))
console.log('INFO  remote namespaces used: ' + [...used].sort().join(', '))
console.log('INFO  declared inject: ' + declared.join(', '))

check('every remote.<namespace> used by client.js is injected', [...new Set(missing)].sort(), [])
check('base remote service is injected', declared.includes('remote'), true)
check('sessions service is injected', declared.includes('sessions'), true)
check('slots service is injected', declared.includes('slots'), true)

// ---- host route path stays in sync ---------------------------------------
const host = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8')
const hostPath = /export const SELECT_PATH = '([^']+)'/.exec(host)
check('host SELECT_PATH is declared', hostPath !== null, true)
if (hostPath !== null) {
  check('client posts to the host SELECT_PATH', src.includes(hostPath[1]), true)
}

if (failures.length > 0) {
  console.error(`\nINJECT CONTRACT FAILED (${failures.length})\n` + failures.join('\n'))
  process.exit(1)
}
console.log('\nINJECT CONTRACT PASSED')
