// Integration render test for the batch UI (checkbox select, batch model apply,
// broadcast prompt). Uses a minimal synchronous hooks runtime and walks the
// returned element tree; no real DOM or browser required.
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
global.window = { __ModuleLoader__: { load({ id, factory }) { captured = factory(loaderRequire) } } }
global.navigator = { language: 'en-US' }
global.document = { addEventListener() {}, removeEventListener() {}, body: {}, querySelectorAll: () => [] }
global.fetch = async () => ({ status: 200, json: async () => ({ ok: true, live: false }) })

// ---- minimal hooks runtime -------------------------------------------------
let states = []
let effects = []
let cursor = 0
let renderComponent = null
function resetCursor() { cursor = 0 }
const React = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children: children.flat() }
  },
  useState(initial) {
    const i = cursor++
    if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
    const setState = update => {
      states[i] = typeof update === 'function' ? update(states[i]) : update
    }
    return [states[i], setState]
  },
  useRef(initial) { const i = cursor++; if (!(i in states)) states[i] = { current: initial }; return states[i] },
  useMemo(fn) { return fn() },
  useCallback(fn) { return fn },
  useEffect(fn, deps) {
    const i = cursor++
    // run once per distinct deps signature
    const key = JSON.stringify(deps ?? [])
    if (effects[i] !== key) { effects[i] = key; const off = fn(); if (typeof off === 'function') off.tip = true }
  },
  useLayoutEffect() {},
  useSyncExternalStore(_sub, get) { return get() },
}
new Function(src)()

// ---- capture SettingsSection component ------------------------------------
let settingsMod = null
let postFn = null
const calls = []
const rows = [
  { id: 's1', displayTitle: '父对话A', origin: 'top', sessionIds: undefined, projectionValues: { modelSelection: { next: { provider: 'p', model: 'm1' } } } },
  { id: 'c1', displayTitle: 'A的子1', origin: 'subagent', parentId: 's1', sessionIds: undefined, projectionValues: {} },
  { id: 'c2', displayTitle: 'A的子2', origin: 'subagent', parentId: 's1', sessionIds: undefined, projectionValues: {} },
  { id: 'c3', displayTitle: 'A的子3', origin: 'subagent', parentId: 's1', sessionIds: undefined, projectionValues: {} },
  { id: 's2', displayTitle: '父对话B', origin: 'top', projectionValues: {} },
  { id: 'd1', displayTitle: 'B的子1', origin: 'subagent', parentId: 's2', projectionValues: {} },
  { id: 'd2', displayTitle: 'B的子2', origin: 'subagent', parentId: 's2', projectionValues: {} },
  { id: 'd3', displayTitle: 'B的子3', origin: 'subagent', parentId: 's2', projectionValues: {} },
]
const byId = Object.fromEntries(rows.map(r => [r.id, r]))
const ctx = {
  slots: {
    inject(name, cb) { return cb() },
    register(opts, Component) {
      if (opts.name === 'settings.section') settingsMod = { opts, Component, inject: opts.inject }
      return () => {}
    },
  },
  sessions: {
    subagentAddress: id => (id.startsWith('c') || id.startsWith('d')) ? { childSessionId: id, mode: 'continuable' } : undefined,
    list: { subscribe: () => () => {}, getSnapshot: () => ({ state: 'ready', byId }) },
  },
  remote: {
    session: {
      modelCatalog: async () => ({ ok: true, value: {
        default: { provider: 'p', model: 'm1' }, routableProviders: ['p'], failures: [],
        groups: [{ id: 'p', name: '厂商P', models: [
          { id: 'm1', name: '模型1', reasoning: { efforts: [{ id: 'low', name: '低' }], defaultEffort: 'low' } },
          { id: 'm2', name: '模型2' },
        ] }],
      } }),
      selectModel: async () => ({ ok: true }),
    },
    subagents: { prompt: async body => { calls.push(['prompt', body]); return { ok: true, value: { messageId: 'msg-' + body.childSessionId } } } },
    $on() { return () => {} },
  },
  modelDirectories: { directoryFor: () => ({ store: { subscribe: () => () => {}, getSnapshot: () => ({ groups: [] }) } }) },
  workspaces: { list: { subscribe: () => () => {}, getSnapshot: () => ({ state: 'ready', items: [{ workspaceId: 'w1', title: '工作区1', sessionIds: ['s1','c1','c2','c3'] }, { workspaceId: 'w2', title: '工作区2', sessionIds: ['s2','d1','d2','d3'] }] }) } },
}
captured.apply(ctx)
if (!settingsMod) throw new Error('settings.section not registered')

const props = settingsMod.inject()
const originalPost = props.post
postFn = async (body) => { calls.push(['post', body]); return originalPost(body) }
props.post = postFn
const renderedTree = {}
function render() {
  resetCursor()
  return settingsMod.Component(props)
}
function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach(n => walk(n, visit)); return }
  visit(node)
  const kids = node.children ?? []
  kids.forEach(k => walk(k, visit))
  if (node.props) {
    Object.values(node.props).forEach(v => { if (typeof v === 'object') walk(v, visit) })
  }
}
function assert(cond, label) { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`); if (!cond) process.exitCode = 1 }

;(async () => {
  const fresh = () => render()
  const collect = (tree) => {
    const inputs = [], buttons = [], textareas = [], selects = [], texts = []
    walk(tree, node => {
      if (node.type === 'input') inputs.push(node)
      if (node.type === 'button') buttons.push(node)
      if (node.type === 'textarea') textareas.push(node)
      if (node.type === 'select') selects.push(node)
      ;(node.children ?? []).forEach(c => { if (typeof c === 'string') texts.push(c) })
    })
    return { inputs, buttons, textareas, selects, texts }
  }
  const boxFor = (tree, title) => {
    let found = null
    walk(tree, n => {
      if (n.type === 'input' && n.props?.type === 'checkbox' && String(n.props['aria-label'] ?? '').endsWith(title)) found = n
    })
    return found
  }
  const btn = (tree, label) => {
    let found = null
    walk(tree, n => { if (found === null && n.type === 'button' && n.children.includes(label)) found = n })
    return found
  }

  let tree = fresh()
  await new Promise(r => setImmediate(r))
  tree = fresh()
  assert(collect(tree).inputs.filter(n => n.props.type === 'checkbox').length === 0,
    'left tree has no checkboxes before a conversation is selected')

  // Open parent conversation A -> detail panel shows parent + 3 children rows.
  btn(tree, '父对话A').props.onClick()
  tree = fresh()
  let { inputs, textareas, selects, texts } = collect(tree)
  assert(inputs.filter(n => n.props.type === 'checkbox').length === 4,
    'detail panel renders 4 checkboxes (main conversation + 3 subagents)')
  assert(texts.join('|').includes('Batch model'), 'batch title rendered inside the individual-config block')
  assert(textareas.some(n => String(n.props.placeholder).includes('subagent')), 'broadcast textarea rendered')
  assert(selects.length === 1 && selects[0].children.length === 2, 'delivery select with 2 options rendered')
  assert(btn(tree, 'Apply to selected') !== null, 'batch apply button rendered')
  assert(btn(tree, 'Send') !== null, 'broadcast send button rendered')
  assert(btn(tree, 'Select all') !== null, 'select-all button rendered')

  // Pick a batch model through the batch ModelField (empty value, label Model).
  let modelField = null
  walk(tree, n => {
    if (typeof n.type === 'function' && n.type.name === 'ModelField' && n.props.label === 'Model' && n.props.value === '') modelField = n
  })
  assert(modelField !== null, 'batch ModelField located')
  modelField.props.onPick({ provider: 'p', model: 'm2', efforts: [], defaultEffort: '' })

  // Select all: parent + 3 children checked, but model writes only hit children.
  btn(fresh(), 'Select all').props.onClick()
  tree = fresh()
  await btn(tree, 'Apply to selected').props.onClick()
  await new Promise(r => setImmediate(r))
  tree = fresh()
  let posts = calls.filter(c => c[0] === 'post').map(c => c[1].sessionId).sort()
  assert(JSON.stringify(posts) === JSON.stringify(['c1', 'c2', 'c3']),
    `batch model writes only the 3 subagents, never the main conversation (got ${posts})`)
  const msgs = []
  walk(tree, n => { if (n.props?.className === 'sms-set-msg') msgs.push(n.children.join('')) })
  assert(msgs.some(m => m.includes('Model:')), 'batch apply produced success feedback')

  // Broadcast with everything checked: parent expands to its children, deduped.
  const ta = []
  walk(tree, n => { if (n.type === 'textarea') ta.push(n) })
  ta[0].props.onChange({ target: { value: '继续开工' } })
  tree = fresh()
  await btn(tree, 'Send').props.onClick()
  await new Promise(r => setImmediate(r))
  let promptCalls = calls.filter(c => c[0] === 'prompt')
  assert(promptCalls.length === 3, `select-all broadcast reaches the 3 subagents once each (got ${promptCalls.length})`)
  assert(promptCalls.every(c => c[1].content[0].text === '继续开工' && c[1].delivery === 'queue'), 'prompt payload correct')
  assert(new Set(promptCalls.map(c => c[1].requestId)).size === 3, 'unique requestId per target')
  assert(promptCalls.every(c => c[1].childSessionId !== 's1'), 'main conversation is never prompted directly')

  // Parent-only checkbox also expands to all of its children.
  tree = fresh()
  btn(tree, 'Clear').props.onClick()
  tree = fresh()
  boxFor(tree, '父对话A').props.onChange()
  tree = fresh()
  await btn(tree, 'Send').props.onClick()
  await new Promise(r => setImmediate(r))
  promptCalls = calls.filter(c => c[0] === 'prompt')
  assert(promptCalls.length === 6, `checking only the main conversation still broadcasts to all 3 subagents (got ${promptCalls.length - 3})`)

  // Two individually checked children -> exactly those two.
  tree = fresh()
  btn(tree, 'Clear').props.onClick()
  tree = fresh()
  boxFor(tree, 'A的子1').props.onChange()
  tree = fresh()
  boxFor(tree, 'A的子2').props.onChange()
  tree = fresh()
  await btn(tree, 'Send').props.onClick()
  await new Promise(r => setImmediate(r))
  promptCalls = calls.filter(c => c[0] === 'prompt')
  assert(promptCalls.length === 8, `two checked subagents receive the command (got ${promptCalls.length - 6})`)

  const results = []
  walk(fresh(), n => { if (n.props?.className === 'sms-set-result') results.push(n) })
  assert(results.length >= 2, `progress lists per-subagent results (got ${results.length})`)

  console.log('\nBATCH RENDER + BEHAVIOUR TEST PASSED')
})().catch(e => { console.error('ERROR', e); process.exit(1) })
