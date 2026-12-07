// Regression test for the "pick a model without applying -> white screen" bug.
//
// Root cause: EffortField had `if (efforts.length === 0) return null` BEFORE a
// `useEffect(...)`. With no model picked, efforts=[] so the early return skipped
// the effect hook (4 hooks). Picking a model made efforts non-empty, so the next
// render ran 5 hooks. React throws "Rendered fewer hooks than expected" and
// unmounts the whole settings panel -> blank screen.
//
// A stub hooks runtime cannot detect hook-count changes, so this test scans the
// source statically: for every top-level function, no `useXxx(...)` call is
// allowed to appear after the first top-level `return`.
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const lines = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8').split('\n')

const hookCall = /\buse[A-Z][A-Za-z0-9]*\s*\(/
// Top-level statement indent inside a `function Name(` block is 6 spaces.
const topReturn = /^ {6}(?:if \([^)]*\)[^\n]*\breturn\b|return\b)/

const functions = []
for (let i = 0; i < lines.length; i++) {
  const m = /^ {4}function ([A-Za-z0-9_]+)\(/.exec(lines[i])
  if (!m) continue
  let end = i + 1
  while (end < lines.length && !/^ {4}\}/.test(lines[end])) end++
  functions.push({ name: m[1], start: i, end })
}

let failures = 0
for (const fn of functions) {
  let firstReturn = null
  for (let i = fn.start + 1; i < fn.end; i++) {
    if (topReturn.test(lines[i])) { firstReturn = i; break }
  }
  if (firstReturn === null) continue
  for (let i = firstReturn + 1; i < fn.end; i++) {
    if ((/^ {6}/.test(lines[i]) || /^ {4}/.test(lines[i])) && hookCall.test(lines[i])) {
      console.log(`FAIL  ${fn.name}: hook call at line ${i + 1} is after first top-level return at line ${firstReturn + 1}`)
      failures++
    }
  }
}

// Positive control: the specific line that caused the crash must be after all hooks.
const effort = functions.find(f => f.name === 'EffortField')
if (!effort) {
  console.log('FAIL  EffortField not found')
  failures++
} else {
  const linesOf = effort
  let lastHook = -1
  let guard = -1
  for (let i = effort.start + 1; i < effort.end; i++) {
    if (hookCall.test(lines[i])) lastHook = i
    if (/^ {6}if \(efforts\.length === 0\) return null/.test(lines[i])) guard = i
  }
  const ok = guard !== -1 && lastHook !== -1 && guard > lastHook
  console.log(`${ok ? 'PASS' : 'FAIL'}  EffortField empty-efforts guard sits after every hook call`)
  if (!ok) failures++
}

if (failures > 0) {
  console.log(`\nHOOK-ORDER REGRESSION FAILED (${failures})`)
  process.exitCode = 1
} else {
  console.log('\nHOOK-ORDER REGRESSION PASSED')
}
