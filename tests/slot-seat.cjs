// Regression test for "the plugin is installed but nothing shows up".
//
// Two independent ways the entry used to vanish, both purely source-visible:
//
// 1. `conversation.input.model` is a `single` slot and the renderer takes the
//    LOWEST priority. Stock registers 0, dsh-experimental-liveshare registers
//    -10. A positive number never wins, so the seat never rendered.
// 2. Stock `model-selection` already declares `…label` and `…options`. Declaring
//    them a second time throws `slot "…" is already declared`, which aborts the
//    whole `register` — taking the settings section down with it.
//
// The guard for (2) is a `ctx.slots.spec()` probe; `slot-seat` also asserts the
// child-slot renders stay behind their ownership flags.
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const src = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

let failures = 0
const check = (name, ok, detail = '') => {
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? `  (${detail})` : ''))
  if (!ok) failures++
}

// --- 1. priority must be negative to win a `single` slot --------------------
const pri = /const SEAT_PRIORITY\s*=\s*(-?\d+(?:\.\d+)?)/.exec(src)
check('seat priority is declared', pri !== null)
const priValue = pri ? Number(pri[1]) : NaN
check('seat priority beats stock (0) and liveshare (-10)', priValue < -10, `SEAT_PRIORITY=${priValue}`)

// --- 2. children are probed, never declared blind ---------------------------
check('a spec() probe helper exists', /const ownsChild = \(key\) =>/.test(src))
check('the probe reads ctx.slots.spec', /ctx\.slots\.spec\?\.\(key\) === undefined/.test(src))
check('label ownership is probed', /const ownsLabel = ownsChild\('conversation\.input\.model\.label'\)/.test(src))
check('options ownership is probed', /const ownsOptions = ownsChild\('conversation\.input\.model\.options'\)/.test(src))
check('registration passes the probed children map', /\n\s+children,\n/.test(src))
check('no hard-coded children literal is left in the register call',
  !/register\(\{\s*\n\s*name: 'conversation\.input\.model',\s*\n\s*id: 'subagent-model-seat',\s*\n\s*priority: SEAT_PRIORITY,\s*\n\s*children: \{/.test(src))

// --- 3. renderSlot calls stay behind the ownership flags -------------------
check('options render is gated on ownership',
  /owns\.options && typeof renderSlot === 'function'\s*\n\s*\? renderSlot\('conversation\.input\.model\.options'/.test(src))
check('label render is gated on ownership',
  /if \(owns\.label && typeof renderSlot === 'function'\)/.test(src))
check('ownership flags reach the component', /ownedChildren: \{ label: ownsLabel, options: ownsOptions \}/.test(src))
check('component consumes them with a permissive default',
  /const owns = ownedChildren \?\? \{ label: true, options: true \}/.test(src))

// --- 4. the settings section is registered in the same apply ---------------
check('settings section entry is still registered', /name: 'settings\.section',\s*\n\s*id: 'subagent-model-seat'/.test(src))

console.log(failures === 0
  ? '\nSLOT SEAT + CHILD OWNERSHIP PASSED'
  : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
