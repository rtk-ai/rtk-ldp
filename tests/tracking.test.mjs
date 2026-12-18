import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { proUrl } from '../src/lib/handoff.ts'
import { startTracking, clickPayload, buildConfig, environmentFor } from '../src/scripts/posthog.ts'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('proUrl adds rtk_from and keeps the path', () => {
  assert.equal(proUrl('footer'), 'https://pro.rtk-ai.app/?rtk_from=oss-footer')
  assert.equal(proUrl('careers', '/careers'), 'https://pro.rtk-ai.app/careers?rtk_from=oss-careers')
  assert.equal(proUrl('black-friday-bar', '/pricing'), 'https://pro.rtk-ai.app/pricing?rtk_from=oss-black-friday-bar')
})

test('every live Pro link carries rtk_from', () => {
  const v3 = 'src/components/landing/v3/'
  const checks = [
    [v3 + 'NavV3.astro', ["proUrl('promo-bar')", "proUrl('nav-product')", "proUrl('nav-mobile')", 'BLACK_FRIDAY_HREF']],
    [v3 + 'ProCta.astro', ["proUrl('pro-cta')"]],
    [v3 + 'FooterV3.astro', ["proUrl('footer')", "proUrl('careers', '/careers')"]],
    ['src/data/promo.ts', ["proUrl('black-friday-bar', '/pricing')"]],
    ['astro.config.mjs', ["'https://pro.rtk-ai.app/?rtk_from=oss-cloud-redirect'"]],
  ]
  for (const [file, needles] of checks) {
    const src = read(file)
    for (const n of needles) assert.ok(src.includes(n), `${file} missing ${n}`)
    assert.ok(!/href="https:\/\/pro\.rtk-ai\.app[^"]*"/.test(src), `${file} has a bare Pro href`)
  }
  const blogs = {
    'amazon-decision-model-coding-agents': 1,
    'dragos-canary-study-rtk-pro': 1,
    'amazon-ai-finops-2026': 1,
    'rolling-out-ai-agents-to-everyone': 2,
  }
  for (const [slug, count] of Object.entries(blogs)) {
    const src = read(`src/content/blog/${slug}.mdx`)
    const links = src.match(/https:\/\/pro\.rtk-ai\.app[^)\s]*/g) ?? []
    assert.equal(links.length, count)
    for (const l of links) assert.equal(l, `https://pro.rtk-ai.app/?rtk_from=oss-blog-${slug}`)
  }
})

test('Pro anchors in the V3 components are tracked', () => {
  for (const f of ['NavV3', 'ProCta', 'FooterV3']) {
    const src = read(`src/components/landing/v3/${f}.astro`)
    const anchors = src.match(/<a[^>]*proUrl\([^>]*>/g) ?? []
    assert.ok(anchors.length > 0)
    for (const a of anchors) assert.ok(a.includes('data-ph-event="pro_handoff_click"'), a)
  }
})

function runConsentScript(stored) {
  const src = read('src/components/global/GoogleTag.astro')
  const code = src.split('<script is:inline>')[1].split('</script>')[0]
  const store = new Map(stored ? [['rtk-consent', stored]] : [])
  const events = []
  const buttons = {}
  const mkEl = () => {
    const el = { children: [], className: '', attrs: {}, listeners: {} }
    el.setAttribute = (k, v) => { el.attrs[k] = v }
    el.appendChild = (c) => { el.children.push(c) }
    el.addEventListener = (n, f) => { el.listeners[n] = f }
    el.remove = () => {}
    return el
  }
  const document = {
    body: { appendChild() {} },
    head: { appendChild() {} },
    getElementById: () => null,
    createElement: () => new Proxy(mkEl(), {
      set(t, k, v) {
        t[k] = v
        if (k === 'className' && /consent-(accept|decline)/.test(v)) buttons[v.replace('consent-', '')] = t
        return true
      },
    }),
    addEventListener() {},
  }
  const window = {
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    dispatchEvent: (e) => { events.push(e.detail); return true },
    addEventListener() {},
  }
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } }
  const globals = Object.assign(window, { document, CustomEvent })
  globals.window = globals
  const ctx = vm.createContext(globals)
  vm.runInContext(code, ctx)
  return { window, events, buttons, store }
}

test('consent script dispatches rtk-consent-change on accept, decline and reset', () => {
  const a = runConsentScript(null)
  a.buttons.accept.listeners.click()
  assert.deepEqual(a.events, ['granted'])
  assert.equal(a.store.get('rtk-consent'), 'granted')
  const d = runConsentScript(null)
  d.buttons.decline.listeners.click()
  assert.deepEqual(d.events, ['denied'])
  const r = runConsentScript('granted')
  r.window.rtkConsentReset()
  assert.deepEqual(r.events, [null])
  assert.equal(r.store.has('rtk-consent'), false)
})

function stubEnv({ key = 'phc_test', stored = null, hostname = 'www.rtk-ai.app', optedIn = false } = {}) {
  const calls = []
  const winListeners = {}
  const docListeners = {}
  const state = { optedIn }
  const ph = {
    init(k, options) { calls.push(['init', k, options]); options.loaded?.(ph) },
    register(p) { calls.push(['register', p]) },
    capture(e, p, o) { calls.push(['capture', e, p, o]) },
    opt_in_capturing(options) { calls.push(['opt_in', options]); state.optedIn = true },
    opt_out_capturing() { calls.push(['opt_out']); state.optedIn = false },
    has_opted_in_capturing() { return state.optedIn },
  }
  const win = {
    location: { hostname },
    localStorage: { getItem: () => stored },
    addEventListener: (n, f) => { winListeners[n] = f },
  }
  const docCapture = {}
  const doc = { addEventListener: (n, f, capture) => { docListeners[n] = f; docCapture[n] = capture } }
  let loads = 0
  const env = { key, host: 'https://eu.i.posthog.com', win, doc, load: async () => { loads++; return ph } }
  return { env, calls, winListeners, docListeners, docCapture, loads: () => loads }
}

test('nothing initialises without a key', async () => {
  const s = stubEnv({ key: '' })
  assert.equal(await startTracking(s.env), false)
  assert.equal(s.loads(), 0)
  assert.equal(s.calls.length, 0)
  assert.deepEqual(Object.keys(s.winListeners), [])
  assert.deepEqual(Object.keys(s.docListeners), [])
})

test('init uses the contract options and super properties', async () => {
  const s = stubEnv({ stored: 'granted' })
  assert.equal(await startTracking(s.env), true)
  const o = s.calls.find((c) => c[0] === 'init')[2]
  for (const [k, v] of Object.entries(buildConfig('https://eu.i.posthog.com'))) assert.deepEqual(o[k], v, k)
  assert.equal(o.cookieless_mode, 'on_reject')
  assert.equal(o.opt_out_capturing_by_default, true)
  assert.equal(o.autocapture, false)
  assert.equal(o.capture_pageleave, 'if_capture_pageview')
  assert.equal(o.defaults, '2026-08-30')
  assert.deepEqual(s.calls.find((c) => c[0] === 'register')[1], { surface: 'oss', environment: 'prod', schema_version: 1 })
  const optIns = s.calls.filter((c) => c[0] === 'opt_in')
  assert.equal(optIns.length, 1)
  assert.deepEqual(optIns[0][1], { captureProperties: { surface: 'oss', environment: 'prod', schema_version: 1 } })
  assert.equal(environmentFor('localhost'), 'nonprod')
})

test('every event leaving the browser carries the fixed properties, even once the SDK has dropped registered ones', async () => {
  const s = stubEnv()
  await startTracking(s.env)
  const beforeSend = s.calls.find((c) => c[0] === 'init')[2].before_send
  const sent = beforeSend({ event: 'github_click', properties: { placement: 'nav-community' } })
  assert.deepEqual(sent.properties, { placement: 'nav-community', surface: 'oss', environment: 'prod', schema_version: 1 })
  assert.deepEqual(beforeSend({ event: '$pageleave' }).properties, { surface: 'oss', environment: 'prod', schema_version: 1 })
  assert.equal(beforeSend(null), null)
})

test('clicks are read in the capture phase, before a button can replace the clicked icon', async () => {
  const s = stubEnv()
  await startTracking(s.env)
  assert.equal(s.docCapture.click, true)
})

test('consent events drive opt in and out', async () => {
  const s = stubEnv()
  await startTracking(s.env)
  assert.ok(!s.calls.some((c) => c[0] === 'opt_in'))
  const fire = (detail) => s.winListeners['rtk-consent-change']({ detail })
  fire('granted')
  fire('denied')
  fire(null)
  assert.deepEqual(s.calls.filter((c) => c[0].startsWith('opt')).map((c) => c[0]), ['opt_in', 'opt_out', 'opt_out'])
})

test('an already opted-in visitor never triggers opt_in_capturing', async () => {
  const s = stubEnv({ stored: 'granted', optedIn: true })
  await startTracking(s.env)
  assert.equal(s.calls.filter((c) => c[0] === 'opt_in').length, 0)
  s.winListeners['rtk-consent-change']({ detail: 'granted' })
  s.winListeners['rtk-consent-change']({ detail: 'granted' })
  assert.equal(s.calls.filter((c) => c[0] === 'opt_in').length, 0)
})

const el = (tag, dataset) => {
  const node = { tagName: tag, dataset, closest: (sel) => (sel === '[data-ph-event]' && dataset.phEvent ? node : null) }
  return node
}

test('delegated listener captures event and properties', async () => {
  const s = stubEnv()
  await startTracking(s.env)
  const click = s.docListeners.click
  click({ target: el('A', { phEvent: 'pro_handoff_click', phPlacement: 'footer' }) })
  click({ target: el('BUTTON', { phEvent: 'install_copy', phMethod: 'brew_upgrade' }) })
  click({ target: el('A', { phEvent: 'github_click', phPlacement: 'hero' }) })
  click({ target: { closest: () => null } })
  const caps = s.calls.filter((c) => c[0] === 'capture')
  assert.equal(caps.length, 3)
  assert.deepEqual(caps[0].slice(1), ['pro_handoff_click', { placement: 'footer' }, { transport: 'sendBeacon' }])
  assert.deepEqual(caps[1].slice(1), ['install_copy', { method: 'brew_upgrade' }, undefined])
  assert.deepEqual(caps[2].slice(1), ['github_click', { placement: 'hero' }, { transport: 'sendBeacon' }])
})

test('plain Pro links with rtk_from are captured as handoff clicks', () => {
  const a = { getAttribute: () => 'https://pro.rtk-ai.app/?rtk_from=oss-blog-x' }
  const target = { closest: (sel) => (sel === 'a[href]' ? a : null) }
  assert.deepEqual(clickPayload(target), { event: 'pro_handoff_click', properties: { placement: 'blog-x' }, beacon: true })
  const other = { closest: (sel) => (sel === 'a[href]' ? { getAttribute: () => 'https://example.com/?rtk_from=oss-x' } : null) }
  assert.equal(clickPayload(other), null)
})

test('rtk-track events are forwarded', async () => {
  const s = stubEnv()
  await startTracking(s.env)
  s.winListeners['rtk-track']({ detail: { event: 'pipeline_install_copy', properties: { id: 'p1' } } })
  assert.deepEqual(s.calls.find((c) => c[0] === 'capture').slice(1, 3), ['pipeline_install_copy', { id: 'p1' }])
})

test('install buttons and pipeline mirror are wired in sources', () => {
  const install = read('src/components/landing/v3/InstallV3.astro')
  for (const m of ['curl', 'brew', 'brew_upgrade']) assert.ok(install.includes(`data-ph-method="${m}"`))
  const copy = read('src/scripts/copy.ts')
  assert.ok(copy.includes("'pipeline_install_copy'") && copy.includes('rtk-track'))
})
