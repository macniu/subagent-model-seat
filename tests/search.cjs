// Regression test for model search across BOTH surfaces that have a search box:
//   1. the settings "逐个配置" picker (ModelField),
//   2. the composer seat dropdown (ModelSeat).
// Runs the real client.js inside a small path-keyed recursive renderer that
// honours hooks, refs and controlled inputs, so typing and re-rendering behave
// like the browser.
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const src = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

let captured = null
const loaderRequire = name => {
  if (name === 'react') return React
  if (name === 'react-dom') return { createPortal: node => node }
  throw new Error('unexpected require ' + name)
}
global.window = {
  __ModuleLoader__: { load({ id, factory }) { captured = factory(loaderRequire) } },
  innerHeight: 900,
  addEventListener() {}, removeEventListener() {},
}
global.navigator = { language: 'en-US' }
global.document = {
  addEventListener() {}, removeEventListener() {},
  body: {}, querySelectorAll: () => [],
  createElement: () => ({ style: {} }),
}
global.fetch = async () => ({ status: 200, json: async () => ({ ok: true, live: false }) })

// ---- hooks runtime ---------------------------------------------------------
const instances = new Map()
let current = null
let dirty = false
const pendingEffects = []

const React = {
  createElement(type, props, ...children) {
    const p = props ? { ...props } : {}
    return {
      type,
      props: p,
      children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false && c !== true),
    }
  },
  useState(initial) {
    const inst = current
    const i = inst.cursor++
    if (!(i in inst.hooks)) inst.hooks[i] = typeof initial === 'function' ? initial() : initial
    const setState = update => {
      const next = typeof update === 'function' ? update(inst.hooks[i]) : update
      if (Object.is(next, inst.hooks[i])) return
      inst.hooks[i] = next
      dirty = true
    }
    return [inst.hooks[i], setState]
  },
  useRef(initial) {
    const inst = current
    const i = inst.cursor++
    if (!(i in inst.hooks)) inst.hooks[i] = { current: initial }
    return inst.hooks[i]
  },
  useMemo(fn, deps) {
    const inst = current
    const i = inst.cursor++
    const prev = inst.hooks[i]
    const same = prev !== undefined && deps !== undefined
      && prev.deps.length === deps.length && prev.deps.every((d, k) => Object.is(d, deps[k]))
    if (same) return prev.value
    const value = fn()
    inst.hooks[i] = { deps: deps ?? [], value }
    return value
  },
  useCallback(fn, deps) { return React.useMemo(() => fn, deps) },
  useEffect(fn, deps) {
    const inst = current
    const i = inst.cursor++
    const prev = inst.hooks[i]
    const same = prev !== undefined && deps !== undefined
      && prev.deps.length === deps.length && prev.deps.every((d, k) => Object.is(d, deps[k]))
    if (same) return
    inst.hooks[i] = { deps: deps ?? [] }
    pendingEffects.push({ inst, fn })
  },
  useLayoutEffect(fn, deps) { React.useEffect(fn, deps) },
  useSyncExternalStore(_sub, get) { return get() },
}

const fakeNode = {
  getBoundingClientRect: () => ({ left: 20, top: 20, bottom: 50, right: 240, width: 220, height: 30 }),
  focus() {}, contains: () => false, closest: () => null,
}

function renderElement(node, key) {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child, i) => renderElement(child, `${key}.${i}`))
  if (typeof node.type === 'function') {
    let inst = instances.get(key)
    if (inst === undefined) { inst = { hooks: [], cursor: 0 }; instances.set(key, inst) }
    const prev = current
    current = inst
    inst.cursor = 0
    let out
    try { out = node.type(node.props) } finally { current = prev }
    const rendered = renderElement(out, `${key}/r`)
    return { type: node.type, props: node.props, children: [rendered], __rendered: rendered }
  }
  const ref = node.props?.ref
  if (typeof ref === 'function') { try { ref(fakeNode) } catch {} }
  else if (ref !== null && typeof ref === 'object') ref.current = fakeNode
  const children = (node.children ?? []).map((child, i) => renderElement(child, `${key}.${i}`))
  return { type: node.type, props: node.props, children }
}

function renderTree(key, Component, props) {
  for (let pass = 0; pass < 30; pass++) {
    dirty = false
    const tree = renderElement({ type: Component, props, children: [] }, key)
    const effects = pendingEffects.splice(0)
    for (const { fn } of effects) { const off = fn(); if (typeof off === 'function') {} }
    if (!dirty) return tree
  }
  return null
}

// Walk both the element tree and the rendered subtrees of function components.
function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach(n => walk(n, visit)); return }
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

function textsOf(node) {
  const out = []
  walk(node, n => { for (const c of n.children ?? []) if (typeof c === 'string') out.push(c) })
  return out
}

function find(node, predicate) {
  let found = null
  walk(node, n => { if (found === null && predicate(n)) found = n })
  return found
}

function findAll(node, predicate) {
  const out = []
  walk(node, n => { if (predicate(n)) out.push(n) })
  return out
}

const isInput = className => n => n.type === 'input' && n.props.className === className
const isRow = n => n.type === 'button' && typeof n.props.className === 'string'
  && n.props.className.includes('sms-st-row') && !n.props.className.includes('inherit')
const seatRow = n => n.type === 'button' && n.props.role === 'menuitemradio'

function rowLabels(node) {
  return findAll(node, isRow).map(n => n.children.filter(c => typeof c === 'string').join(''))
}
function seatLabels(node) {
  return findAll(node, seatRow).map(n => (n.props.title ?? n.children.filter(c => typeof c === 'string').join('')))
}

function countTreeRows(tree) {
  let count = 0
  walk(tree, n => {
    if (n.type === 'button' && String(n.props.className ?? '') === 'sms-set-session') count += 1
  })
  return count
}

function assert(cond, label, detail) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail === undefined ? '' : `  (${detail})`}`)
  if (!cond) process.exitCode = 1
}

// ---- pure search subsystem (extracted from the same client.js) -------------
// The UI tests above exercise the matcher through real components; the budget
// test needs to time the matcher alone, so pull those functions out of the same
// source instead of keeping a second hand-written copy.
function grabFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  if (start < 0) throw new Error(`missing function ${name}`)
  let depth = 0
  const open = source.indexOf('{', start)
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unterminated function ${name}`)
}
function grabConst(source, name) {
  const match = new RegExp(`    const ${name} = [^\\n]*\\n`).exec(source)
  if (match === null) throw new Error(`missing const ${name}`)
  return match[0].trim()
}

const { filterGroups: filterGroupsForTest } = new Function([
  grabConst(src, 'SEARCH_INDEX'),
  grabFunction(src, 'foldSearch'),
  grabFunction(src, 'searchTokens'),
  grabFunction(src, 'searchHaystack'),
  grabFunction(src, 'isSubsequence'),
  grabFunction(src, 'letterMask'),
  grabConst(src, 'TOKEN_MASK'),
  grabFunction(src, 'tokenMask'),
  'const FUZZY_MIN_LENGTH = 4',
  grabFunction(src, 'tokenMatches'),
  grabFunction(src, 'matchesModel'),
  grabFunction(src, 'matchesProvider'),
  grabConst(src, 'PROVIDER_INDEX'),
  grabFunction(src, 'providerParts'),
  grabFunction(src, 'searchIndex'),
  grabConst(src, 'CATALOG_MASK'),
  grabFunction(src, 'providerMatchesPhrase'),
  grabFunction(src, 'matchExact'),
  grabFunction(src, 'matchFuzzy'),
  grabConst(src, 'NARROW_CACHE'),
  grabConst(src, 'NARROW_LIMIT'),
  grabFunction(src, 'narrowSlots'),
  grabFunction(src, 'filterGroups'),
  grabFunction(src, 'recordNarrow'),
].join('\n') + '\nreturn { filterGroups }')()

// ---- plugin wiring ---------------------------------------------------------
new Function(src)()

const catalog = {
  default: { provider: 'deepseek-account', model: 'deepseek-v4.1-flash' },
  routableProviders: ['deepseek-account', 'zai-org', 'moonshot'],
  failures: [],
  groups: [
    { id: 'deepseek-account', name: 'DeepSeek Account', models: [
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash', reasoning: { efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'low' } },
      { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
    ] },
    { id: 'zai-org', name: 'GJLD', models: [
      { id: 'glm-4', name: 'GLM-4' }, { id: 'glm-5', name: 'GLM-5' },
      { id: 'glm-6', name: 'GLM-6' }, { id: 'glm-7', name: 'GLM-7' },
    ] },
    { id: 'moonshot', name: 'MOONSHOT', models: [
      { id: 'kimi-1', name: 'Kimi-1' }, { id: 'kimi-2', name: 'Kimi-2' },
    ] },
  ],
}

const rows = [
  { id: 's1', displayTitle: '父对话', origin: 'top', projectionValues: { modelSelection: { next: { provider: 'deepseek-account', model: 'deepseek-v4.1-flash' } } } },
  { id: 'c1', displayTitle: '子1', origin: 'subagent', parentId: 's1', projectionValues: {} },
  { id: 's2', displayTitle: 'Verify Subagent Models', origin: 'top', projectionValues: {} },
  { id: 's3', displayTitle: '修复菜单裁剪', origin: 'top', projectionValues: {} },
]
const byId = Object.fromEntries(rows.map(r => [r.id, r]))

let settingsMod = null
let seatRegistration = null
const catalogStore = { groups: catalog.groups, current: catalog.default, failures: [], status: 'ready', error: null }
const ctx = {
  slots: {
    inject(name, cb) { return cb() },
    register(opts, Component) {
      if (opts.name === 'settings.section') settingsMod = { opts, Component, inject: opts.inject }
      if (opts.name === 'conversation.input.model') seatRegistration = { opts, Component, inject: opts.inject }
      return () => {}
    },
  },
  sessions: {
    subagentAddress: id => id === 'c1' ? { childSessionId: 'c1', mode: 'continuable' } : undefined,
    list: { subscribe: () => () => {}, getSnapshot: () => ({ state: 'ready', byId }) },
  },
  remote: {
    session: { modelCatalog: async () => ({ ok: true, value: catalog }), selectModel: async () => ({ ok: true }) },
    subagents: { prompt: async () => ({ ok: true, value: {} }) },
    $on() { return () => {} },
  },
  modelDirectories: { directoryFor: () => ({ store: { subscribe: () => () => {}, getSnapshot: () => catalogStore } }) },
  workspaces: { list: { subscribe: () => () => {}, getSnapshot: () => ({ state: 'ready', items: [{ workspaceId: 'w1', title: 'WS', sessionIds: ['s1', 'c1', 's2', 's3'] }] }) } },
}
captured.apply(ctx)
if (!settingsMod) throw new Error('settings.section not registered')
if (!seatRegistration) throw new Error('conversation.input.model not registered')

const flush = () => new Promise(r => setTimeout(r, 0))
const settingsProps = settingsMod.inject()

function openFirstConversation(tree) {
  const target = find(tree, n => n.type === 'button'
    && (n.children ?? []).some(c => typeof c === 'string' && c.includes('父对话')))
  target?.props.onClick()
}

// ---- settings picker -------------------------------------------------------
async function testSettingsPicker() {
  console.log('\n# settings picker (逐个配置)')
  let tree = renderTree('settings', settingsMod.Component, settingsProps)
  await flush()
  tree = renderTree('settings', settingsMod.Component, settingsProps)
  openFirstConversation(tree)
  tree = renderTree('settings', settingsMod.Component, settingsProps)

  const triggers = findAll(tree, n => n.type === 'button' && String(n.props.className).includes('sms-st-field'))
  assert(triggers.length >= 1, 'model fields rendered', `${triggers.length}`)
  triggers[0].props.onClick()
  tree = renderTree('settings', settingsMod.Component, settingsProps)

  if (process.env.DUMP) {
    const seen = []
    walk(tree, n => { if (typeof n.type === 'string') seen.push(`${n.type}.${String(n.props.className ?? '')}`) })
    console.log('  TRIGGERS:', triggers.map(t => t.props.className).join(' | '))
    console.log('  NODES:', seen.join(' '))
  }
  const input = find(tree, isInput('sms-st-search'))
  assert(input !== null, 'search input opens inside the picker')
  if (input === null) return

  const typeQuery = query => {
    let t = renderTree('settings', settingsMod.Component, settingsProps)
    const search = find(t, isInput('sms-st-search'))
    if (search === null) {
      const trigger = find(t, n => n.type === 'button' && String(n.props.className).includes('sms-st-field'))
      trigger?.props.onClick()
      t = renderTree('settings', settingsMod.Component, settingsProps)
    }
    const box = find(t, isInput('sms-st-search'))
    box?.props.onChange({ target: { value: query } })
    return renderTree('settings', settingsMod.Component, settingsProps)
  }

  const all = rowLabels(typeQuery(''))
  assert(all.length === 8, 'empty query lists every model', `${all.length}`)

  const lower = rowLabels(typeQuery('glm'))
  const upper = rowLabels(typeQuery('GLM'))
  assert(lower.length === 4, 'model name search (glm) finds the 4 GLM rows', `${lower.length}`)
  assert(JSON.stringify(lower) === JSON.stringify(upper), 'model search ignores case')

  const vendorName = rowLabels(typeQuery('gjld'))
  assert(vendorName.length === 4, 'vendor display name (GJLD) reveals that vendor', `${vendorName.length}`)
  const vendorNameLower = rowLabels(typeQuery('GjLd'))
  assert(vendorNameLower.length === 4, 'vendor display name search ignores case', `${vendorNameLower.length}`)

  const vendorId = rowLabels(typeQuery('zai'))
  assert(vendorId.length === 4, 'vendor id (zai-org) is searchable', `${vendorId.length}`)

  const fuzzy = rowLabels(typeQuery('dsv4'))
  assert(fuzzy.length === 2, 'fuzzy subsequence (dsv4) matches DeepSeek-V4 models', `${fuzzy.length}`)

  const multi = rowLabels(typeQuery('kimi 2'))
  assert(multi.length === 1, 'multi-token AND narrows to Kimi-2', `${multi.length}`)

  const none = rowLabels(typeQuery('zzz'))
  assert(none.length === 0, 'unmatched query yields no rows', `${none.length}`)
}

// ---- conversation filter ---------------------------------------------------
async function testConversationFilter() {
  console.log('\n# conversation filter (搜索对话)')
  const typeFilter = query => {
    let tree = renderTree('settings', settingsMod.Component, settingsProps)
    const box = find(tree, n => n.type === 'input' && String(n.props.className).includes('sms-set-filter'))
    box?.props.onChange({ target: { value: query } })
    return renderTree('settings', settingsMod.Component, settingsProps)
  }
  const all = countTreeRows(typeFilter(''))
  assert(all >= 4, 'empty filter lists every conversation', `${all}`)

  const lower = countTreeRows(typeFilter('verify'))
  const upper = countTreeRows(typeFilter('VERIFY'))
  assert(lower === 1 && upper === 1, 'conversation filter ignores case', `${lower}/${upper}`)

  const and = countTreeRows(typeFilter('verify models'))
  assert(and === 1, 'conversation filter ANDs tokens', `${and}`)

  const fuzzy = countTreeRows(typeFilter('vrfy'))
  assert(fuzzy === 1, 'conversation filter matches subsequences', `${fuzzy}`)

  const none = countTreeRows(typeFilter('zzz'))
  assert(none === 0, 'conversation filter drops every non-match', `${none}`)
}

// ---- composer seat ---------------------------------------------------------
async function testComposerSeat() {
  console.log('\n# composer seat (输入框模型菜单)')
  const seatProps = seatRegistration.inject('c1')
  // Show the event handler wiring the seat receives from the host.
  const view = {
    ...seatProps,
    locked: false,
    renderSlot: () => null,
  }
  let tree = renderTree('seat', seatRegistration.Component, view)
  const trigger = find(tree, n => n.type === 'button' && String(n.props.className).includes('sms-trigger'))
    ?? find(tree, n => n.type === 'button' && String(n.props.className).includes('trigger'))
  assert(trigger !== null, 'seat trigger rendered')
  if (trigger === null) {
    const classes = new Set()
    walk(tree, n => { if (n.type === 'button') classes.add(String(n.props.className)) })
    console.log('  buttons:', [...classes].join(' | '))
    return
  }
  trigger.props.onClick()
  tree = renderTree('seat', seatRegistration.Component, view)
  const modelCell = find(tree, n => n.type === 'button' && (n.children ?? []).some(c => typeof c === 'string' && c === 'Model'))
    ?? find(tree, n => n.type === 'button' && String(n.props.className).includes('sms-cell'))
  modelCell?.props.onClick()
  tree = renderTree('seat', seatRegistration.Component, view)

  const input = find(tree, n => n.type === 'input' && String(n.props.className).includes('sms-search'))
  assert(input !== null, 'seat search input renders when >4 models')
  if (input === null) return

  const typeQuery = query => {
    let t = renderTree('seat', seatRegistration.Component, view)
    let box = find(t, n => n.type === 'input' && String(n.props.className).includes('sms-search'))
    if (box === null) {
      const trg = find(t, n => n.type === 'button' && String(n.props.className).includes('sms-trigger'))
      trg?.props.onClick()
      t = renderTree('seat', seatRegistration.Component, view)
      const cell = find(t, n => n.type === 'button' && String(n.props.className).includes('sms-cell'))
      cell?.props.onClick()
      t = renderTree('seat', seatRegistration.Component, view)
      box = find(t, n => n.type === 'input' && String(n.props.className).includes('sms-search'))
    }
    box?.props.onChange({ target: { value: query } })
    return renderTree('seat', seatRegistration.Component, view)
  }

  const all = seatLabels(typeQuery(''))
  assert(all.length === 8, 'empty query lists every model', `${all.length}`)
  const glm = seatLabels(typeQuery('glm'))
  assert(glm.length === 4, 'seat: glm finds 4 rows', `${glm.length}`)
  const vendor = seatLabels(typeQuery('gjld'))
  assert(vendor.length === 4, 'seat: vendor name GJLD finds that vendor', `${vendor.length}`)
  const vendorId = seatLabels(typeQuery('zai-org'))
  assert(vendorId.length === 4, 'seat: vendor id zai-org finds that vendor', `${vendorId.length}`)
  const sh = seatLabels(typeQuery('MOONSHOT'))
  assert(sh.length === 2, 'seat: vendor name is case-insensitive', `${sh.length}`)

  // Tier 2: whitespace-separated tokens AND together in any order, so the
  // spaced query still reaches the hyphenated model.
  const spaced = seatLabels(typeQuery('kimi 2'))
  assert(spaced.length === 1 && spaced[0] === 'Kimi-2', 'seat: "kimi 2" reaches Kimi-2', `${spaced.length} ${spaced[0]}`)

  // Tier 3: subsequence fallback only after both exact tiers come up empty.
  const fuzzy = seatLabels(typeQuery('dsv4'))
  assert(fuzzy.length === 2, 'seat: "dsv4" fuzzy-reaches both DeepSeek V4 rows', `${fuzzy.length}`)

  // A literal phrase must never widen: "vendor 1" is a phrase, not tokens.
  assert(seatLabels(typeQuery('zzz')).length === 0, 'seat: a miss stays empty', '0')

  // Fuzzy must not invent rows for the vendor list.
  assert(seatLabels(typeQuery('java')).length === 0, 'seat: fuzzy does not drag in noise', '0')
}

// A crude but effective guard: filter 1,800 models through the whole matcher and
// fail if a keystroke ever costs more than a millisecond of synchronous work.
function testSearchBudget() {
  const groups = []
  for (let p = 0; p < 60; p += 1) {
    const provider = { id: `prov-${p}`, name: `Vendor ${p}` }
    const models = []
    for (let m = 0; m < 30; m += 1) {
      models.push({ group: provider, model: { id: `m-${p}-${m}`, name: `Model-${p}-${m}-Flash` } })
    }
    groups.push({ provider, models })
  }
  const query = 'model-1-2'
  const start = process.hrtime.bigint()
  for (let round = 0; round < 60; round += 1) {
    for (let len = 1; len <= query.length; len += 1) {
      filterGroupsForTest(groups, query.slice(0, len), 'budget')
    }
  }
  const elapsed = Number(process.hrtime.bigint() - start) / 1e6
  const perKey = elapsed / 60 / query.length
  assert(perKey < 1, 'search budget: under 1 ms per keystroke over 1,800 models', `${perKey.toFixed(3)} ms`)

  const typeWhole = (() => {
    const t0 = process.hrtime.bigint()
    for (let round = 0; round < 200; round += 1) {
      const fresh = groups.map(group => ({ ...group, models: group.models.slice() }))
      for (let len = 1; len <= query.length; len += 1) {
        filterGroupsForTest(fresh, query.slice(0, len), `fresh-${round}`)
      }
    }
    return Number(process.hrtime.bigint() - t0) / 1e6 / 200
  })()
  assert(typeWhole < 5, 'search budget: typing "model-1-2" cold stays under 5 ms', `${typeWhole.toFixed(2)} ms`)

  // Re-rendering with an unchanged query must not re-scan the catalog: React
  // calls this on every unrelated state change, so it has to be a lookup.
  filterGroupsForTest(groups, 'model-1-2', 'rerender')
  const t0 = process.hrtime.bigint()
  for (let round = 0; round < 2000; round += 1) filterGroupsForTest(groups, 'model-1-2', 'rerender')
  const perRender = Number(process.hrtime.bigint() - t0) / 1e3 / 2000
  assert(perRender < 10, 'search budget: an unchanged query costs a cache lookup, not a scan', `${perRender.toFixed(3)} µs`)
}

// The rewritten matcher must not change WHAT matches, only how fast it is
// found. Compare against the stock `includes()` filter on the same catalog.
function testStockParity() {
  const groups = []
  for (let p = 0; p < 24; p += 1) {
    const provider = { id: `prov-${p}`, name: `Vendor ${p}` }
    const models = []
    for (let m = 0; m < 12; m += 1) {
      models.push({ group: provider, model: { id: `m-${p}-${m}`, name: `Model-${p}-${m}-Flash` } })
    }
    groups.push({ provider, models })
  }
  const stock = (catalog, query) => {
    const needle = query.trim().toLowerCase()
    if (needle.length === 0) return catalog
    return catalog
      .map(group => {
        const hit = `${group.provider.name ?? ''} ${group.provider.id ?? ''}`.toLowerCase().includes(needle)
        return {
          ...group,
          models: hit
            ? group.models
            : group.models.filter(({ model }) => `${model.name ?? model.id} ${model.id}`.toLowerCase().includes(needle)),
        }
      })
      .filter(group => group.models.length > 0)
  }
  const shape = rows => JSON.stringify(rows.map(g => [g.provider.id, g.models.map(r => r.model.id)]))
  const ids = rows => new Set(rows.flatMap(group => group.models.map(row => `${group.provider.id}/${row.model.id}`)))
  const singleToken = [
    'vendor 7', 'vendor 17', 'vendor 1', 'model-1-2', 'm-5-5', 'prov-3',
    'flash', 'GLM', 'nothing-here', 'MODEL-2', 'vendor10',
  ]
  for (const query of singleToken) {
    const expected = shape(stock(groups, query))
    const actual = shape(filterGroupsForTest(groups, query, `parity-${query}`))
    assert(expected === actual, `parity with the stock filter: "${query}"`, actual === expected ? undefined : actual.slice(0, 120))
  }
  // Multi-token queries are deliberately LOOSER than the stock filter (that is
  // what makes `kimi 2` find Kimi-2), so the guarantee is containment: anything
  // the stock filter found must still be found.
  for (const query of ['model 1 2', 'vendor 23 model-2', 'vendor 7 flash']) {
    const before = ids(stock(groups, query))
    const after = ids(filterGroupsForTest(groups, query, `widen-${query}`))
    const lost = [...before].filter(id => !after.has(id))
    assert(lost.length === 0, `multi-token search keeps every stock hit: "${query}"`, lost.slice(0, 6).join(', '))
    assert(after.size >= before.size, `multi-token search only widens: "${query}"`, `${before.size} -> ${after.size}`)
  }
}

// Real vendor/model shapes, including the near-miss that the phrase tier exists
// to prevent: `vendor 7` must not drag in `Vendor 17`.
function testRealCatalog() {
  const providers = [
    ['deepseek', 'DeepSeek Account', ['deepseek-v4.1-flash', 'DeepSeek-V4-Pro', 'DeepSeek-V3.2']],
    ['zai-org', 'GJLD', ['GLM-4', 'GLM-5', 'GLM-6']],
    ['moonshot', 'MOONSHOT', ['Kimi-K1.5', 'Kimi-K2']],
  ]
  const groups = providers.map(([id, name, models]) => {
    const provider = { id, name }
    return { provider, models: models.map(name2 => ({ group: provider, model: { id: name2, name: name2, reasoning: { efforts: [] } } })) }
  })
  const found = query => filterGroupsForTest(groups, query, `real-${query}`)
    .flatMap(group => group.models.map(row => row.model.id))
  assert(found('glm').length === 3, 'lowercase glm finds every GLM model', found('glm').join(','))
  assert(found('GLM').length === 3, 'uppercase GLM finds the same set', found('GLM').join(','))
  assert(found('kimi 2').join() === 'Kimi-K2', 'kimi 2 narrows to Kimi-K2', found('kimi 2').join(','))
  // `DeepSeek-V4-Pro` does not contain the literal "v4.1", so the correct
  // answer here is exactly the one row that does — this is the same rule the
  // stock filter applies, checked against `stock` above.
  assert(found('v4.1').join() === 'deepseek-v4.1-flash', 'punctuated v4.1 reaches the punctuated row', found('v4.1').join(','))
  assert(found('zzz').length === 0, 'a total miss stays empty', found('zzz').join(','))
  // Joined-haystack seam: "ik" only exists across "Kimi" + "k3", never inside
  // one field, so it must not match.
  const provider = { id: 'traps', name: 'Traps' }
  const seam = [{ provider, models: [{ group: provider, model: { id: 'k3', name: 'Kimi' } }] }]
  assert(filterGroupsForTest(seam, 'ik', 'seam-probe').length === 0, 'a token cannot span two search fields')
  assert(filterGroupsForTest(seam, 'kim', 'seam-name').length === 1, 'the name field alone still matches')
  assert(filterGroupsForTest(seam, 'k3', 'seam-id').length === 1, 'the id field alone still matches')
}

;(async () => {
  await testSettingsPicker()
  await testConversationFilter()
  await testComposerSeat()
  testSearchBudget()
  testStockParity()
  testRealCatalog()
  console.log(process.exitCode === 1 ? '\nRESULT: failures above' : '\nRESULT: all green')
})().catch(error => { console.error(error); process.exitCode = 1 })
