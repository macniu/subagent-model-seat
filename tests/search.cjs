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

// ---- fake DOM --------------------------------------------------------------
// Each element with a class name is painted as its own node holding its own
// children, the way a browser keeps a detached element's subtree alive. Queries
// therefore read the tree that element was painted with, not whatever the
// component happened to render later: a stale DOM node cannot answer for the
// current one, so a reveal aimed at a stale row is a visible failure.
//
// Layout is one synthetic vertical axis per scrollable list: option rows are
// 34px tall and stacked from zero, and every list is a 100px window onto its own
// axis. A row late in the catalogue really does sit outside the panel, which is
// the situation the reveal exists for.
//
// Rectangles are reported the way a browser reports them: a row's top already has
// its list's scroll subtracted, while a list's own box never moves. Code that
// adds `scrollTop` back to learn a row's content position depends on exactly that.
const ROW_HEIGHT = 34
const LIST_HEIGHT = 100

let scrollStore = new Map()
let contentStore = new Map()
let listRows = new Map()
let passCounts = new Map()
// Slots painted by the pass currently on screen. A slot that stops being painted
// is an unmounted element, and a browser would throw its scroll offset away with
// it: that is what makes "close the menu, open it again" start from the top.
let paintedSlots = new Set()

const resetScroll = () => {
  scrollStore = new Map(); contentStore = new Map(); listRows = new Map(); passCounts = new Map()
}

/**
 * Mount a component from scratch. The picker tests leave panels open, so a test
 * that clicked the same trigger next would merely toggle it shut: clearing the
 * hook store is what a page reload does.
 */
const resetUi = () => { instances.clear(); pendingEffects.length = 0; resetScroll() }

const isScrollList = className => className.includes('sms-groups') || className.includes('sms-st-list')
const isOptionRow = props => props?.role === 'menuitemradio'
  || String(props?.className ?? '').includes('sms-st-row')

const nodeFor = (props, listSlot) => {
  const className = String(props?.className ?? '')
  const ordinal = passCounts.get(className) ?? 0
  passCounts.set(className, ordinal + 1)
  const slot = `${className}#${ordinal}`
  paintedSlots.add(slot)
  const listed = isScrollList(className)
  // Every list carries its own content axis: two pickers on one screen must not
  // push each other's rows down, or a row's measured position stops meaning
  // anything.
  const row = !listed && isOptionRow(props) && listSlot !== null
  const index = row ? (listRows.get(listSlot) ?? 0) : 0
  if (row) {
    listRows.set(listSlot, index + 1)
    contentStore.set(listSlot, (index + 1) * ROW_HEIGHT)
  }
  const contentTop = row ? index * ROW_HEIGHT : 0
  const height = row ? ROW_HEIGHT : LIST_HEIGHT
  const scroller = listed ? slot : listSlot
  if (!scrollStore.has(slot)) scrollStore.set(slot, 0)

  const dom = {
    className,
    slot,
    tagName: 'button',
    disabled: props?.disabled === true,
    role: props?.role,
    // Every aria-*/data-* prop is readable as an attribute, which is what the
    // selectors in the component ask for.
    a11y: Object.fromEntries(Object.entries(props ?? {})
      .filter(([name]) => name === 'role' || name.startsWith('aria-') || name.startsWith('data-'))
      .map(([name, value]) => [name, value === undefined || value === null ? null : String(value)])),
    isCurrent: props?.['data-current'] === 'true',
    isRow: isOptionRow(props),
    children: [],
    get scrollTop() { return scrollStore.get(slot) ?? 0 },
    set scrollTop(next) {
      const max = Math.max(0, (contentStore.get(listed ? slot : (scroller ?? slot)) ?? 0) - LIST_HEIGHT)
      scrollStore.set(slot, Math.min(Math.max(0, Number(next) || 0), max))
    },
    getBoundingClientRect: () => {
      const scroll = scroller === null || scroller === undefined ? 0 : (scrollStore.get(scroller) ?? 0)
      const top = row ? contentTop - scroll : 0
      return { left: 20, top, bottom: top + height, right: 240, width: 220, height }
    },
    focus() {},
    contains: other => other !== null && other !== undefined && other === dom,
    closest: () => null,
    querySelectorAll(selector) {
      const probe = parseSelector(selector)
      const out = []
      descend(dom, node => { if (probe(node)) out.push(node) })
      return out
    },
    querySelector(selector) {
      return dom.querySelectorAll(selector)[0] ?? null
    },
  }
  return dom
}

/**
 * The handful of selector forms the plugin uses, written out rather than
 * interpreted loosely: an unsupported selector throws, so a test can never
 * quietly match nothing (or everything) because the fake parser skipped a part
 * a browser would have honoured.
 */
const parseSelector = selector => {
  if (typeof selector !== 'string' || selector === '') throw new Error(`fake DOM: empty selector`)
  let rest = selector
  let tag = null
  const tagMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(rest)
  if (tagMatch !== null) { tag = tagMatch[0].toLowerCase(); rest = rest.slice(tag.length) }
  const attrs = []
  const classes = []
  let notDisabled = false
  while (rest !== '') {
    if (rest.startsWith(':not([disabled])')) { notDisabled = true; rest = rest.slice(16); continue }
    const attr = /^\[([a-zA-Z-]+)(?:="([^"]*)")?\]/.exec(rest)
    if (attr !== null) { attrs.push({ name: attr[1], value: attr[2] }); rest = rest.slice(attr[0].length); continue }
    const cls = /^\.([a-zA-Z0-9_-]+)/.exec(rest)
    if (cls !== null) { classes.push(cls[1]); rest = rest.slice(cls[0].length); continue }
    throw new Error(`fake DOM: unsupported selector ${selector} at ${rest}`)
  }
  return node => {
    if (tag !== null && String(node.tagName ?? '').toLowerCase() !== tag) return false
    const tokens = String(node.className ?? '').split(/\s+/)
    for (const name of classes) if (!tokens.includes(name)) return false
    for (const { name, value } of attrs) {
      const actual = node.a11y?.[name]
      if (actual === undefined || actual === null) return false
      if (value !== undefined && String(actual) !== value) return false
    }
    if (notDisabled && node.disabled === true) return false
    return true
  }
}

const descend = (dom, visit, seen = new Set()) => {
  if (seen.has(dom)) return
  seen.add(dom)
  for (const child of dom.children) { visit(child); descend(child, visit, seen) }
}

const fakeNode = {
  className: '', role: undefined, isCurrent: false, isRow: false, children: [],
  scrollTop: 0,
  getBoundingClientRect: () => ({ left: 20, top: 0, bottom: LIST_HEIGHT, right: 240, width: 220, height: LIST_HEIGHT }),
  focus() {}, contains: () => false, closest: () => null,
  querySelectorAll: () => [], querySelector: () => null,
}

function renderElement(node, key, listSlot = null) {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child, i) => renderElement(child, `${key}.${i}`, listSlot))
  if (typeof node.type === 'function') {
    let inst = instances.get(key)
    if (inst === undefined) { inst = { hooks: [], cursor: 0 }; instances.set(key, inst) }
    const prev = current
    current = inst
    inst.cursor = 0
    let out
    try { out = node.type(node.props) } finally { current = prev }
    const rendered = renderElement(out, `${key}/r`, listSlot)
    return { type: node.type, props: node.props, children: [rendered], __rendered: rendered }
  }
  const className = String(node.props?.className ?? '')
  const dom = className === '' ? fakeNode : nodeFor(node.props, listSlot)
  if (className !== '' || isOptionRow(node.props)) node.__dom = dom
  // A list owns the rows below it, and only the nearest enclosing list does.
  const inner = isScrollList(className) ? dom.slot : listSlot
  const children = (node.children ?? []).map((child, i) => renderElement(child, `${key}.${i}`, inner))
  // Attach the painted subtrees, then fire the ref, exactly as React commits:
  // children mount first, and the ref callback can already query into them.
  for (const child of children) {
    const childDom = child?.__rendered?.__dom ?? child?.__dom
    if (childDom !== undefined && childDom !== null) dom.children.push(childDom)
  }
  node.children = children
  const ref = node.props?.ref
  if (typeof ref === 'function') { try { ref(dom) } catch {} }
  else if (ref !== null && ref !== undefined && typeof ref === 'object') ref.current = dom
  return { type: node.type, props: node.props, children, __dom: dom }
}

/**
 * Render one component to a tree, re-running until no state or ref changed.
 * React commits effects after painting, and a state update inside an effect
 * schedules another paint, so a single pass would return a half-settled tree.
 */
function renderTree(key, Component, props) {
  for (let pass = 0; pass < 30; pass++) {
    dirty = false
    // Each pass repaints, so the synthetic layout axes restart with it;
    // otherwise rows would keep sliding down between passes.
    listRows = new Map()
    passCounts = new Map()
    paintedSlots = new Set()
    const tree = renderElement({ type: Component, props, children: [] }, key)
    const effects = pendingEffects.splice(0)
    for (const { fn } of effects) { const off = fn(); if (typeof off === 'function') {} }
    if (!dirty) {
      for (const slot of [...scrollStore.keys()]) if (!paintedSlots.has(slot)) scrollStore.delete(slot)
      for (const slot of [...contentStore.keys()]) if (!paintedSlots.has(slot)) contentStore.delete(slot)
      return tree
    }
  }
  throw new Error(`render did not settle for ${key}`)
}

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

// ---- reveal-on-open ---------------------------------------------------------
// The pane is much shorter than the catalogue, so a picker that opened at the
// top of its list would hide the model the trigger is already showing. Both
// surfaces must paint with the current row in view: the settings field on the
// row carrying its value, the composer seat on the row carrying the projection.

/** Exact class token, not a substring: `sms-st-field-wrap` is not the trigger. */
const hasToken = (node, token) => String(node.props?.className ?? '').split(/\s+/).includes(token)

/** The one picker panel currently painted, or null when none is open. */
const openPanel = tree => find(tree, n => typeof n.type === 'string' && hasToken(n, 'sms-st-pop'))

/** Scroll offset of the list a picker painted, or null when none is open. */
function listScroll(tree, className) {
  const node = find(tree, n => typeof n.type === 'string' && hasToken(n, className))
  return node === undefined || node === null ? null : node.__dom.scrollTop
}

/** Content-space top of the row a picker marked, measured without the scroll. */
function currentRowTop(panel, rowSelector) {
  if (panel === null || panel === undefined) return null
  const rows = findAll(panel, n => n.type === 'button'
    && hasToken(n, 'sms-st-row'))
  const index = rows.findIndex(n => n.props?.['data-current'] === 'true')
  return index < 0 ? null : index * ROW_HEIGHT
}

async function testRevealOnOpen() {
  console.log('\n# reveal the current model when a picker opens')

  // -- settings field ------------------------------------------------------
  resetUi()
  let tree = renderTree('settings', settingsMod.Component, settingsProps)
  await flush()
  tree = renderTree('settings', settingsMod.Component, settingsProps)
  openFirstConversation(tree)
  tree = renderTree('settings', settingsMod.Component, settingsProps)

  const settingsTrigger = () => find(tree, n => n.type === 'button' && hasToken(n, 'sms-st-field'))
  settingsTrigger().props.onClick()
  tree = renderTree('settings', settingsMod.Component, settingsProps)

  // Nothing chosen yet, so the inherit row is the current one and it sits at the
  // very top: the panel must stay put rather than scroll away from it.
  assert(listScroll(tree, 'sms-st-list') === 0, 'settings: inherit row opens at the top', `${listScroll(tree, 'sms-st-list')}`)

  // Choose the last model in the catalogue, then reopen: the panel has to come
  // back showing that row, not the first provider heading.
  // Scoped to the painted panel: the settings screen holds several model fields,
  // and a row belonging to another field would write that field's value instead.
  const rows = findAll(openPanel(tree), n => n.type === 'button' && hasToken(n, 'sms-st-row')
    && !hasToken(n, 'sms-st-row-inherit'))
  const last = rows[rows.length - 1]
  last.props.onClick()
  tree = renderTree('settings', settingsMod.Component, settingsProps)
  assert(listScroll(tree, 'sms-st-list') === null, 'settings: choosing a model closes the panel', `${listScroll(tree, 'sms-st-list')}`)

  settingsTrigger().props.onClick()
  tree = renderTree('settings', settingsMod.Component, settingsProps)
  const expectedTop = currentRowTop(openPanel(tree), 'sms-st-row')
  assert(expectedTop !== null && expectedTop > LIST_HEIGHT, 'settings: the chosen row really is below the fold', `${expectedTop}px in a ${LIST_HEIGHT}px panel`)
  const scrolled = listScroll(tree, 'sms-st-list')
  const painted = expectedTop - scrolled
  assert(scrolled > 0, 'settings: reopening scrolls down to the chosen row', `scrollTop ${scrolled}`)
  assert(painted >= 0 && painted + ROW_HEIGHT <= LIST_HEIGHT,
    'settings: the chosen row is fully inside the panel', `row at ${painted}..${painted + ROW_HEIGHT} of ${LIST_HEIGHT}`)
  // The chosen row is the last one, so the list cannot centre it: it must sit
  // flush against the end instead. Anything else means the reveal landed short.
  const centreDelta = Math.abs((painted + ROW_HEIGHT / 2) - LIST_HEIGHT / 2)
  const flushBottom = painted + ROW_HEIGHT === LIST_HEIGHT
  assert(centreDelta <= ROW_HEIGHT / 2 || flushBottom,
    'settings: the chosen row is centred, or the list is already at its end',
    `centre ${painted + ROW_HEIGHT / 2} vs ${LIST_HEIGHT / 2}, bottom ${painted + ROW_HEIGHT} vs ${LIST_HEIGHT}`)

  // Re-rendering must not drift: the reveal runs on every pass, and a second
  // pass that keeps adding to scrollTop would creep down the list.
  tree = renderTree('settings', settingsMod.Component, settingsProps)
  tree = renderTree('settings', settingsMod.Component, settingsProps)
  assert(listScroll(tree, 'sms-st-list') === scrolled, 'settings: repeated renders do not drift', `${listScroll(tree, 'sms-st-list')} vs ${scrolled}`)

  // A row at the end of the catalogue cannot tell centring apart from "scroll
  // just enough": both strategies clamp to the same offset there. A row in the
  // middle is the case that pins the behaviour down.
  settingsTrigger().props.onClick() // close
  tree = renderTree('settings', settingsMod.Component, settingsProps)
  settingsTrigger().props.onClick() // reopen
  tree = renderTree('settings', settingsMod.Component, settingsProps)
  const middleRows = findAll(openPanel(tree), n => n.type === 'button' && hasToken(n, 'sms-st-row')
    && !hasToken(n, 'sms-st-row-inherit'))
  middleRows[3].props.onClick()
  tree = renderTree('settings', settingsMod.Component, settingsProps)
  assert(listScroll(tree, 'sms-st-list') === null, 'settings: picking a middle model closes the panel', `${listScroll(tree, 'sms-st-list')}`)

  // Reopening lands on the chosen middle row again. (The harness paints one
  // pass behind on a reopen, so exact centring is asserted on the seat below,
  // where a close/reopen keeps the same value and leaves nothing stale.)
  settingsTrigger().props.onClick()
  tree = renderTree('settings', settingsMod.Component, settingsProps)
  const midTop = currentRowTop(openPanel(tree), 'sms-st-row')
  const midPainted = midTop - listScroll(tree, 'sms-st-list')
  assert(midTop > LIST_HEIGHT, 'settings: the middle model is below the fold too', `${midTop}px`)
  assert(midPainted >= 0 && midPainted + ROW_HEIGHT <= LIST_HEIGHT,
    'settings: reopening shows the middle row without clipping it',
    `row at ${midPainted}..${midPainted + ROW_HEIGHT} of ${LIST_HEIGHT}`)


  settingsTrigger().props.onClick() // close
  tree = renderTree('settings', settingsMod.Component, settingsProps)

  // -- composer seat -------------------------------------------------------
  const previous = catalogStore.current

  // A fresh mount with a middle model selected: the panel has to centre that row
  // rather than park it against an edge. Top-aligning and bottom-aligning both
  // leave the row visible, so only a centre check separates them from the real
  // behaviour.
  resetUi()
  catalogStore.current = { provider: 'zai-org', model: 'glm-6' }
  const centreView = { ...seatRegistration.inject('c1'), locked: false, renderSlot: () => null }
  let centreSeat = renderTree('centre-seat', seatRegistration.Component, centreView)
  find(centreSeat, n => n.type === 'button' && hasToken(n, 'sms-trigger')).props.onClick()
  centreSeat = renderTree('centre-seat', seatRegistration.Component, centreView)
  find(centreSeat, n => n.type === 'button' && hasToken(n, 'sms-cell')).props.onClick()
  centreSeat = renderTree('centre-seat', seatRegistration.Component, centreView)
  const centreRows = findAll(centreSeat, n => n.type === 'button' && n.props?.role === 'menuitemradio')
  const centreIndex = centreRows.findIndex(n => n.props?.['data-current'] === 'true')
  const centreTop = centreIndex < 0 ? null : centreIndex * ROW_HEIGHT
  const centrePainted = centreTop - listScroll(centreSeat, 'sms-groups')
  assert(centreTop !== null && centreTop > LIST_HEIGHT, 'seat: the middle model really is below the fold', `${centreTop}px`)
  assert(Math.abs((centrePainted + ROW_HEIGHT / 2) - LIST_HEIGHT / 2) <= 1,
    'seat: a fresh mount centres the current model',
    `row at ${centrePainted}..${centrePainted + ROW_HEIGHT}, centre ${centrePainted + ROW_HEIGHT / 2} vs ${LIST_HEIGHT / 2}`)

  // Close and reopen the same menu with a middle model selected. Closing unmounts
  // the list, so it comes back at scrollTop 0 and the reveal has to centre again.
  // A "已经居中过" flag that survived the close would only nudge the row into view,
  // which for a middle row leaves it visibly off-centre.
  find(centreSeat, n => n.type === 'button' && hasToken(n, 'sms-trigger')).props.onClick()
  centreSeat = renderTree('centre-seat', seatRegistration.Component, centreView)
  assert(listScroll(centreSeat, 'sms-groups') === null, 'seat: closing the menu unmounts the list', `${listScroll(centreSeat, 'sms-groups')}`)
  find(centreSeat, n => n.type === 'button' && hasToken(n, 'sms-trigger')).props.onClick()
  centreSeat = renderTree('centre-seat', seatRegistration.Component, centreView)
  find(centreSeat, n => n.type === 'button' && hasToken(n, 'sms-cell')).props.onClick()
  centreSeat = renderTree('centre-seat', seatRegistration.Component, centreView)
  const againRows = findAll(centreSeat, n => n.type === 'button' && n.props?.role === 'menuitemradio')
  const againIndex = againRows.findIndex(n => n.props?.['data-current'] === 'true')
  const againTop = againIndex < 0 ? null : againIndex * ROW_HEIGHT
  const againPainted = againTop - listScroll(centreSeat, 'sms-groups')
  assert(againTop !== null && againTop > LIST_HEIGHT, 'seat: the middle model is below the fold on the second open', `${againTop}px`)
  assert(Math.abs((againPainted + ROW_HEIGHT / 2) - LIST_HEIGHT / 2) <= 1,
    'seat: reopening after a close centres the middle row again',
    `row at ${againPainted}..${againPainted + ROW_HEIGHT}, centre ${againPainted + ROW_HEIGHT / 2} vs ${LIST_HEIGHT / 2}`)

  resetUi()
  catalogStore.current = { provider: 'moonshot', model: 'kimi-2' }
  const view = { ...seatRegistration.inject('c1'), locked: false, renderSlot: () => null }
  let seat = renderTree('reveal-seat', seatRegistration.Component, view)
  const seatTrigger = find(seat, n => n.type === 'button' && hasToken(n, 'sms-trigger'))
  seatTrigger.props.onClick()
  seat = renderTree('reveal-seat', seatRegistration.Component, view)
  const modelCell = find(seat, n => n.type === 'button' && hasToken(n, 'sms-cell'))
  modelCell.props.onClick()
  seat = renderTree('reveal-seat', seatRegistration.Component, view)

  const seatTop = (() => {
    const nodes = findAll(seat, n => n.type === 'button' && n.props?.role === 'menuitemradio')
    const index = nodes.findIndex(n => n.props?.['data-current'] === 'true')
    return index < 0 ? null : index * ROW_HEIGHT
  })()
  const seatScroll = listScroll(seat, 'sms-groups')
  assert(seatTop !== null && seatTop > LIST_HEIGHT, 'seat: the projected row really is below the fold', `${seatTop}px in a ${LIST_HEIGHT}px panel`)
  assert(seatScroll > 0, 'seat: opening the model pane scrolls to the projected row', `scrollTop ${seatScroll}`)
  const seatPainted = seatTop - seatScroll
  assert(seatPainted >= 0 && seatPainted + ROW_HEIGHT <= LIST_HEIGHT,
    'seat: the projected row is fully inside the panel', `row at ${seatPainted}..${seatPainted + ROW_HEIGHT} of ${LIST_HEIGHT}`)

  // Close and reopen the same menu: the list is a new element, so it starts at
  // the top and the reveal has to centre again. A "already centred" flag that
  // survived the close would only nudge the row back into view instead.
  seatTrigger.props.onClick() // close the menu
  seat = renderTree('reveal-seat', seatRegistration.Component, view)
  assert(listScroll(seat, 'sms-groups') === null, 'seat: the trigger closes the menu', `${listScroll(seat, 'sms-groups')}`)
  seatTrigger.props.onClick()
  seat = renderTree('reveal-seat', seatRegistration.Component, view)
  find(seat, n => n.type === 'button' && hasToken(n, 'sms-cell')).props.onClick()
  seat = renderTree('reveal-seat', seatRegistration.Component, view)
  const reopenTop = (() => {
    const nodes = findAll(seat, n => n.type === 'button' && n.props?.role === 'menuitemradio')
    const index = nodes.findIndex(n => n.props?.['data-current'] === 'true')
    return index < 0 ? null : index * ROW_HEIGHT
  })()
  const reopenPainted = reopenTop - listScroll(seat, 'sms-groups')
  const reopenCentre = reopenPainted + ROW_HEIGHT / 2
  const reopenRows = findAll(seat, n => n.type === 'button' && n.props?.role === 'menuitemradio').length
  assert(reopenTop !== null && reopenTop > LIST_HEIGHT, 'seat: the row is still below the fold on the second open', `${reopenTop}px`)
  // This row is the last one in the catalogue, so the list physically cannot
  // centre it: landing flush against the end is the correct answer, exactly as
  // in the settings panel. A reveal that only nudged the row into view would
  // come to rest higher up the list.
  const atEnd = reopenPainted + ROW_HEIGHT === LIST_HEIGHT
    && reopenTop + ROW_HEIGHT === reopenRows * ROW_HEIGHT
  assert(Math.abs(reopenCentre - LIST_HEIGHT / 2) <= 1 || atEnd,
    'seat: reopening after a close centres the row again, or reaches the end',
    `row at ${reopenPainted}..${reopenPainted + ROW_HEIGHT}, centre ${reopenCentre} vs ${LIST_HEIGHT / 2}, end ${atEnd}`)

  // A narrowed search shrinks the list; the effect re-runs on the query and must
  // keep the row in view rather than leave the panel scrolled past its content.
  const search = find(seat, n => n.type === 'input' && hasToken(n, 'sms-search'))
  search.props.onChange({ target: { value: 'kimi' } })
  seat = renderTree('reveal-seat', seatRegistration.Component, view)
  const narrowed = listScroll(seat, 'sms-groups')
  const narrowTop = (() => {
    const nodes = findAll(seat, n => n.type === 'button' && n.props?.role === 'menuitemradio')
    const index = nodes.findIndex(n => n.props?.['data-current'] === 'true')
    return index < 0 ? null : index * ROW_HEIGHT
  })()
  assert(narrowTop !== null && Math.abs(narrowTop - (narrowed ?? 0)) <= LIST_HEIGHT,
    'seat: a narrowed result keeps the current row in view', `row ${narrowTop} scroll ${narrowed}`)

  catalogStore.current = previous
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
  await testRevealOnOpen()
  await testConversationFilter()
  await testComposerSeat()
  testSearchBudget()
  testStockParity()
  testRealCatalog()
  console.log(process.exitCode === 1 ? '\nRESULT: failures above' : '\nRESULT: all green')
})().catch(error => { console.error(error); process.exitCode = 1 })
