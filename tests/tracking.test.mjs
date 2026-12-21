import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { proUrl, PRO_URL } from '../src/lib/handoff.ts'
import { startTracking, buildConfig, environmentFor, cookieDomainFor, crossSubdomainFor, stripPrivateParams, withPosthogIdentity, startIdentityHandoff } from '../src/scripts/posthog.ts'
import { clickPayloads, startClickTracking } from '../src/scripts/clicks.ts'
import { track } from '../src/scripts/track.ts'
import { tagConfig, tagScript, SITE_GA_ID } from '../src/lib/tag-config.ts'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

function setConsent(value) {
  if (value === undefined) delete globalThis.rtkVisitor
  else globalThis.rtkVisitor = () => ({ consent: value === null ? null : { analytics: value, ads: false, by: 'user', at: 1 }, attribution: null })
}

beforeEach(() => {
  delete globalThis.__rtkPosthog
  delete globalThis.__rtkPosthogQueue
  delete globalThis.rtkTrack
  setConsent(undefined)
})

test('proUrl adds rtk_from and keeps the path, on the configured Pro site', () => {
  assert.equal(PRO_URL, 'https://pro.rtk-ai.app')
  assert.equal(proUrl('footer'), 'https://pro.rtk-ai.app/?rtk_from=oss-footer')
  assert.equal(proUrl('careers', '/careers'), 'https://pro.rtk-ai.app/careers?rtk_from=oss-careers')
  assert.equal(proUrl('black-friday-bar', '/pricing'), 'https://pro.rtk-ai.app/pricing?rtk_from=oss-black-friday-bar')
  assert.equal(proUrl('nav-product', '/', 'https://pro.preprod.rtk-ai.app'), 'https://pro.preprod.rtk-ai.app/?rtk_from=oss-nav-product')
})

test('every Pro link in the components goes through PUBLIC_PRO_URL', () => {
  const v3 = 'src/components/landing/v3/'
  const checks = [
    [v3 + 'NavV3.astro', ["proUrl('promo-bar')", "proUrl('nav-product')", "proUrl('nav-mobile')", 'BLACK_FRIDAY_HREF']],
    [v3 + 'ProCta.astro', ["proUrl('pro-cta')"]],
    [v3 + 'FooterV3.astro', ["proUrl('footer')", "proUrl('careers', '/careers')"]],
    ['src/data/promo.ts', ["proUrl('black-friday-bar', '/pricing')"]],
    ['astro.config.mjs', ['process.env.PUBLIC_PRO_URL', '`${PRO_URL}/?rtk_from=oss-cloud-redirect`']],
    ['src/components/global/SiteHeader.astro', ['href={PRO_URL}']],
    ['src/components/global/SiteFooter.astro', ['href={PRO_URL}']],
    ['src/components/landing/Hero.astro', ['href={PRO_URL}']],
    ['src/components/landing/ProCta.astro', ['href={PRO_URL}']],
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

test('head.js is inlined in <head> on site and docs pages, and the old banner is gone', () => {
  const tags = read('src/components/global/ConsentTags.astro')
  assert.ok(tags.includes("import head from '../../scripts/head.js?raw'"))
  assert.ok(tags.includes('<script is:inline set:html={script} />'))
  for (const cls of ['.consent-banner', '.consent-accept', '.consent-decline', '.consent-options', '.consent-banner > div[hidden]']) assert.ok(tags.includes(cls), cls)
  for (const f of ['src/layouts/Layout.astro', 'src/components/starlight/Head.astro']) {
    const src = read(f)
    assert.ok(src.includes('<ConsentTags />'), f)
    assert.ok(!src.includes('GoogleTag'), f)
  }
  for (const f of ['src/scripts/posthog.ts', 'src/scripts/copy.ts', 'src/scripts/clicks.ts', 'src/scripts/track.ts', 'src/scripts/search.ts']) {
    assert.doesNotMatch(read(f), /rtk-consent-change|'rtk-track'|'rtk-consent'|gtag/, f)
  }
})

test('the tag configuration comes from the build settings; a missing ID stays empty', () => {
  const empty = tagConfig({}, 'https://pro.rtk-ai.app')
  assert.equal(empty.site, 'www')
  assert.equal(empty.privacyUrl, 'https://pro.rtk-ai.app/privacy')
  assert.equal(empty.gaSite, SITE_GA_ID)
  for (const key of ['api', 'cookieDomain', 'gaShared', 'googleAds', 'linkedinPartnerId', 'redditPixelId', 'xPixelId']) assert.equal(empty[key], '', key)
  const full = tagConfig({ PUBLIC_COOKIE_DOMAIN: '.preprod.rtk-ai.app', PUBLIC_LINKEDIN_CONVERSIONS: 'install_copy:11,x:y', PUBLIC_X_EVENTS: 'install_copy:tw-a' }, 'https://pro.preprod.rtk-ai.app')
  assert.equal(full.cookieDomain, '.preprod.rtk-ai.app')
  assert.equal(full.privacyUrl, 'https://pro.preprod.rtk-ai.app/privacy')
  assert.deepEqual(full.linkedinConversions, { install_copy: 11 })
  assert.deepEqual(full.xEvents, { install_copy: 'tw-a' })
  const script = tagScript({ ...empty, api: '</script>' }, 'x')
  assert.ok(!script.includes('</script>'))
})

test('head.js is byte-identical to the Pro copy when both repos sit side by side', (t) => {
  const pro = new URL('../../../RTK-PRO/rtk-cloud-ldp-posthog-funnel/tracking/head.js', import.meta.url)
  let other
  try {
    other = readFileSync(pro)
  } catch {
    t.skip('Pro repo not next to this one')
    return
  }
  const sha = (b) => createHash('sha256').update(b).digest('hex')
  assert.equal(sha(read('src/scripts/head.js')), sha(other))
})

function stubEnv({ key = 'phc_test', hostname = 'www.rtk-ai.app', optedIn = false } = {}) {
  const calls = []
  const docListeners = {}
  const state = { optedIn }
  const ph = {
    init(k, options) { calls.push(['init', k, options]); options.loaded?.(ph) },
    register(p) { calls.push(['register', p]) },
    capture(e, p, o) { calls.push(['capture', e, p, o]) },
    opt_in_capturing(options) { calls.push(['opt_in', options]); state.optedIn = true },
    opt_out_capturing() { calls.push(['opt_out']); state.optedIn = false },
    has_opted_in_capturing() { return state.optedIn },
    reset() { calls.push(['reset']) },
  }
  const win = { location: { hostname } }
  const doc = { addEventListener: (n, f) => { docListeners[n] = f } }
  let loads = 0
  const env = { key, win, doc, load: async () => { loads++; return ph } }
  return { env, calls, docListeners, loads: () => loads }
}

test('nothing initialises without a key', async () => {
  const s = stubEnv({ key: '' })
  assert.equal(await startTracking(s.env), false)
  assert.equal(s.loads(), 0)
  assert.equal(s.calls.length, 0)
  assert.deepEqual(Object.keys(s.docListeners), [])
})

test('the options follow the contract: opted out by default in a cookie, no autocapture, heatmaps or replay', async () => {
  const o = buildConfig()
  assert.equal(o.api_host, 'https://eu.i.posthog.com')
  assert.equal(o.ui_host, 'https://eu.posthog.com')
  assert.equal(o.opt_out_capturing_by_default, true)
  assert.equal(o.opt_out_capturing_persistence_type, 'cookie')
  assert.equal(o.opt_out_persistence_by_default, true)
  assert.equal(o.autocapture, false)
  assert.equal(o.enable_heatmaps, false)
  assert.equal(o.disable_session_recording, true)
  assert.equal(o.capture_pageview, true)
  assert.equal('cookieless_mode' in o, false)
  assert.equal(buildConfig({ cookieless: true }).cookieless_mode, 'on_reject')
  assert.equal(buildConfig({ host: 'https://e.rtk-ai.app' }).api_host, 'https://e.rtk-ai.app')
  const s = stubEnv()
  s.env.uiHost = 'https://eu.posthog.com'
  assert.equal(await startTracking(s.env), true)
  const init = s.calls.find((c) => c[0] === 'init')[2]
  assert.equal(init.ui_host, 'https://eu.posthog.com')
  assert.deepEqual(s.calls.find((c) => c[0] === 'register')[1], { surface: 'oss', environment: 'prod', schema_version: 1 })
  assert.equal(environmentFor('www.preprod.rtk-ai.app'), 'nonprod')
  const sent = init.before_send({ event: 'github_click', properties: { placement: 'hero' } })
  assert.deepEqual(sent.properties, { placement: 'hero', surface: 'oss', environment: 'prod', schema_version: 1 })
  assert.equal(init.before_send(null), null)
})

test('the PostHog cookie domain follows the same rule as head.js', async () => {
  assert.equal(cookieDomainFor('www.rtk-ai.app'), '.rtk-ai.app')
  assert.equal(cookieDomainFor('www.preprod.rtk-ai.app'), '.preprod.rtk-ai.app')
  assert.equal(cookieDomainFor('localhost'), '')
  assert.equal(cookieDomainFor('www.preprod.rtk-ai.app', '.rtk-ai.app'), '.rtk-ai.app')
  assert.equal(crossSubdomainFor('www.rtk-ai.app'), true)
  assert.equal(crossSubdomainFor('www.preprod.rtk-ai.app'), false, 'PostHog would pick .rtk-ai.app on preprod')
  assert.equal(crossSubdomainFor('localhost'), false)
  assert.equal(crossSubdomainFor('www.preprod.rtk-ai.app', 'rtk-ai.app'), true)
  assert.equal(crossSubdomainFor('www.rtk-ai.app', '.preprod.rtk-ai.app'), false)
  for (const [hostname, expected] of [['www.rtk-ai.app', true], ['www.preprod.rtk-ai.app', false], ['localhost', false]]) {
    const s = stubEnv({ hostname })
    await startTracking(s.env)
    assert.equal(s.calls.find((c) => c[0] === 'init')[2].cross_subdomain_cookie, expected, hostname)
  }
  const s = stubEnv({ hostname: 'www.preprod.rtk-ai.app' })
  s.env.cookieDomain = '.rtk-ai.app'
  await startTracking(s.env)
  assert.equal(s.calls.find((c) => c[0] === 'init')[2].cross_subdomain_cookie, true)
})

test('OAuth code and state never leave the browser, on any event and any URL property', async () => {
  assert.equal(stripPrivateParams('https://www.rtk-ai.app/docs/?code=abc&state=xyz'), 'https://www.rtk-ai.app/docs/')
  assert.equal(stripPrivateParams('https://www.rtk-ai.app/x?utm_source=a&code=abc&rtk_from=x&state=s#top'), 'https://www.rtk-ai.app/x?utm_source=a&rtk_from=x#top')
  assert.equal(stripPrivateParams('https://www.rtk-ai.app/x?promo_code=a&codes=b&state'), 'https://www.rtk-ai.app/x?promo_code=a&codes=b')
  assert.equal(stripPrivateParams('$direct'), '$direct')
  const s = stubEnv()
  await startTracking(s.env)
  const beforeSend = s.calls.find((c) => c[0] === 'init')[2].before_send
  const url = 'https://www.rtk-ai.app/?code=secret&state=nonce&lang=fr'
  const sent = beforeSend({
    event: '$pageview',
    properties: { $current_url: url, $referrer: 'https://github.com/login/oauth/authorize?state=nonce', $initial_current_url: url, $pathname: '/', $set: { $current_url: url } },
    $set: { $current_url: url },
    $set_once: { $initial_current_url: url, $initial_referrer: url },
  })
  const clean = 'https://www.rtk-ai.app/?lang=fr'
  assert.equal(sent.properties.$current_url, clean)
  assert.equal(sent.properties.$referrer, 'https://github.com/login/oauth/authorize')
  assert.equal(sent.properties.$initial_current_url, clean)
  assert.equal(sent.properties.$pathname, '/')
  assert.equal(sent.properties.surface, 'oss')
  assert.equal(sent.$set.$current_url, clean)
  assert.deepEqual(sent.$set_once, { $initial_current_url: clean, $initial_referrer: clean })
  assert.equal(/secret|nonce/.test(JSON.stringify(sent)), false)
})

test('rtk:consent drives opt in and out; no choice means opted out', async () => {
  setConsent(null)
  const s = stubEnv()
  await startTracking(s.env)
  assert.ok(s.docListeners['rtk:consent'])
  setConsent(true)
  s.docListeners['rtk:consent']()
  s.docListeners['rtk:consent']()
  setConsent(false)
  s.docListeners['rtk:consent']()
  assert.deepEqual(s.calls.filter((c) => c[0].startsWith('opt')).map((c) => c[0]), ['opt_out', 'opt_in', 'opt_out'])
  assert.deepEqual(s.calls.find((c) => c[0] === 'opt_in')[1], { captureProperties: { surface: 'oss', environment: 'prod', schema_version: 1 } })
})

test('withdrawing analytics consent resets PostHog before opting out; a plain refusal does not reset', async () => {
  setConsent(true)
  const s = stubEnv()
  await startTracking(s.env)
  setConsent(false)
  s.docListeners['rtk:consent']()
  assert.deepEqual(s.calls.map((c) => c[0]).filter((n) => ['opt_in', 'opt_out', 'reset'].includes(n)), ['opt_in', 'reset', 'opt_out'])
  setConsent(false)
  const r = stubEnv()
  await startTracking(r.env)
  r.docListeners['rtk:consent']()
  assert.equal(r.calls.some((c) => c[0] === 'reset'), false)
})

test('events wait for the choice, are sent after analytics consent and dropped after a refusal', async () => {
  setConsent(null)
  for (let i = 0; i < 25; i++) track('github_click', { n: i })
  const s = stubEnv()
  await startTracking(s.env)
  assert.equal(s.calls.some((c) => c[0] === 'capture'), false)
  setConsent(true)
  s.docListeners['rtk:consent']()
  assert.equal(s.calls.filter((c) => c[0] === 'capture').length, 20)
  track('install_copy', { command: 'brew install rtk' })
  assert.deepEqual(s.calls.at(-1).slice(1, 3), ['install_copy', { command: 'brew install rtk' }])
  setConsent(false)
  s.docListeners['rtk:consent']()
  track('github_click')
  assert.notEqual(s.calls.at(-1)[1], 'github_click')
})

test('track feeds rtkTrack and PostHog with the same name and params, and never throws', async () => {
  setConsent(true)
  const s = stubEnv()
  await startTracking(s.env)
  const tags = []
  globalThis.rtkTrack = (...a) => { tags.push(a); return Promise.resolve() }
  track('outbound_click', { host: 'discord.gg', placement: 'nav' }, { transport: 'sendBeacon' })
  assert.deepEqual(tags, [['outbound_click', { host: 'discord.gg', placement: 'nav' }]])
  assert.deepEqual(s.calls.at(-1).slice(1), ['outbound_click', { host: 'discord.gg', placement: 'nav' }, { transport: 'sendBeacon' }])
  globalThis.rtkTrack = () => { throw new Error('blocked') }
  assert.doesNotThrow(() => track('x'))
  globalThis.rtkTrack = () => Promise.reject(new Error('blocked'))
  assert.doesNotThrow(() => track('x'))
  await new Promise((r) => setTimeout(r, 0))
})

function node(tag, { dataset = {}, attrs = {}, parents = [], id } = {}) {
  const n = { tagName: tag, dataset, id, getAttribute: (k) => attrs[k] ?? null, href: attrs.href, matches: () => false }
  const chain = [n, ...parents]
  n.closest = (sel) => chain.find((c) => sel.split(',').some((s) => c.matches(s.trim()))) ?? null
  n.matches = (sel) => {
    if (sel === 'a[href]') return tag === 'A' && 'href' in attrs
    if (sel === '[data-ph-event]') return !!dataset.phEvent
    if (sel === '[data-ph-placement]') return !!dataset.phPlacement
    if (sel.startsWith('.')) return (attrs.class ?? '').split(' ').includes(sel.slice(1))
    if (sel === 'section[id]') return tag === 'SECTION' && !!id
    return sel.toUpperCase() === tag
  }
  return n
}
const env = { base: 'https://www.rtk-ai.app/docs/', lang: 'en' }

test('install copy buttons send install_copy with the command from data-copy, keeping method', () => {
  const brew = node('BUTTON', { dataset: { copy: 'brew install rtk-ai/tap/rtk', phEvent: 'install_copy', phMethod: 'brew' }, attrs: { class: 'lp3-copy-btn' } })
  assert.deepEqual(clickPayloads(brew, env), [{ event: 'install_copy', properties: { command: 'brew install rtk-ai/tap/rtk', method: 'brew' } }])
  const agent = node('BUTTON', { dataset: { copy: 'rtk init -g' }, attrs: { class: 'lp3-copy-btn' } })
  assert.deepEqual(clickPayloads(agent, env), [{ event: 'install_copy', properties: { command: 'rtk init -g' } }])
  const icon = node('svg', { parents: [agent] })
  assert.deepEqual(clickPayloads(icon, env)[0].properties, { command: 'rtk init -g' })
})

test('tagged links keep their event; plain Pro links with rtk_from are hand-offs', () => {
  const gh = node('A', { dataset: { phEvent: 'github_click', phPlacement: 'hero' }, attrs: { href: 'https://github.com/rtk-ai/rtk' } })
  assert.deepEqual(clickPayloads(gh, env), [{ event: 'github_click', properties: { placement: 'hero' }, options: { transport: 'sendBeacon' } }])
  const blog = node('A', { attrs: { href: 'https://pro.rtk-ai.app/?rtk_from=oss-blog-x' } })
  assert.deepEqual(clickPayloads(blog, env), [{ event: 'pro_handoff_click', properties: { placement: 'blog-x' }, options: { transport: 'sendBeacon' } }])
})

test('outbound_click covers external links other than GitHub and Pro', () => {
  const footer = node('FOOTER')
  const discord = node('A', { attrs: { href: 'https://discord.gg/rtk' }, parents: [footer] })
  assert.deepEqual(clickPayloads(discord, env), [{ event: 'outbound_click', properties: { host: 'discord.gg', placement: 'footer' }, options: { transport: 'sendBeacon' } }])
  const section = node('SECTION', { id: 'install' })
  const astro = node('A', { attrs: { href: 'https://astro.build' }, parents: [section] })
  assert.deepEqual(clickPayloads(astro, env)[0].properties, { host: 'astro.build', placement: 'install' })
  const tagged = node('DIV', { dataset: { phPlacement: 'final-cta' } })
  const bsky = node('A', { attrs: { href: 'https://bsky.app/intent/compose' }, parents: [tagged] })
  assert.deepEqual(clickPayloads(bsky, env)[0].properties, { host: 'bsky.app', placement: 'final-cta' })
  for (const href of ['https://github.com/rtk-ai/rtk/releases', 'https://gist.github.com/x', 'https://pro.rtk-ai.app/pricing', '/docs/', 'https://www.rtk-ai.app/blog/', 'mailto:hi@rtk-ai.app', '#top']) {
    assert.deepEqual(clickPayloads(node('A', { attrs: { href } }), env), [], href)
  }
})

test('language_switch reports the old and new language from the menus', () => {
  const menu = node('DIV', { attrs: { class: 'lp3-menu-panel is-lang' } })
  const fr = node('A', { attrs: { href: '/fr/', hreflang: 'fr' }, parents: [menu] })
  assert.deepEqual(clickPayloads(fr, env), [{ event: 'language_switch', properties: { from: 'en', to: 'fr' }, options: { transport: 'sendBeacon' } }])
  const drawer = node('DIV', { attrs: { class: 'lp3-drawer-lang' } })
  const en = node('A', { attrs: { href: '/', hreflang: 'en' }, parents: [drawer] })
  assert.deepEqual(clickPayloads(en, { ...env, lang: 'ja' })[0].properties, { from: 'ja', to: 'en' })
  assert.deepEqual(clickPayloads(en, env), [])
})

test('the click listener runs in the capture phase, without a PostHog key', () => {
  const listeners = []
  const doc = { location: { href: 'https://www.rtk-ai.app/' }, documentElement: { lang: 'en' }, addEventListener: (...a) => listeners.push(a) }
  const sent = []
  startClickTracking(doc, (...a) => sent.push(a))
  assert.equal(listeners[0][0], 'click')
  assert.equal(listeners[0][2], true)
  listeners[0][1]({ target: node('BUTTON', { dataset: { copy: 'x' }, attrs: { class: 'lp3-copy-btn' } }) })
  assert.deepEqual(sent, [['install_copy', { command: 'x' }, undefined]])
  const boot = read('src/scripts/posthog-boot.ts')
  assert.ok(boot.indexOf('startClickTracking(document, track)') < boot.indexOf('startTracking('))
})

test('pipeline copies, docs search and the footer links are wired', () => {
  const copy = read('src/scripts/copy.ts')
  assert.ok(copy.includes("if (btn.dataset.gaEvent) track(btn.dataset.gaEvent, { id: btn.dataset.gaId ?? '' })"))
  const search = read('src/scripts/search.ts')
  assert.ok(search.includes("track('docs_search', { query: lastQuery.slice(0, 100), results: lastCount }"))
  const footer = read('src/components/landing/v3/FooterV3.astro')
  assert.ok(footer.includes('id="lp3-privacy-choices"'))
  assert.ok(footer.includes('Advertising cookies are off'))
  assert.ok(footer.includes('w.rtkOptOutAds?.()'))
  assert.ok(footer.includes('w.rtkConsentReset?.()'))
  assert.ok(footer.includes("document.addEventListener('rtk:consent', readAdsOff)"))
})

test('the docs footer has the cookie reset, Your Privacy Choices and the ads-off state', () => {
  const footer = read('src/components/global/Footer.astro')
  for (const n of ['id="footer-cookie-prefs"', 'id="footer-privacy-choices"', 'id="footer-ads-off" hidden', 'Advertising cookies are off', 'w.rtkConsentReset?.()', 'w.rtkOptOutAds?.()', "document.addEventListener('rtk:consent', readAdsOff)"]) {
    assert.ok(footer.includes(n), n)
  }
})

const DID = '019b4f3a-1c2d-7e8f-9a0b-1c2d3e4f5a6b'
const SID = '019b4f3a-1c2d-7aaa-9a0b-1c2d3e4f5a6c'
const phStub = ({ optedIn = true, id = DID, session = SID } = {}) => ({ has_opted_in_capturing: () => optedIn, get_distinct_id: () => id, get_session_id: () => session })
const link = 'https://pro.preprod.rtk-ai.app/pricing?rtk_from=oss-footer#plans'

test('Pro links carry the PostHog identity only off production and only with analytics consent', () => {
  const preprod = { hostname: 'www.preprod.rtk-ai.app', proHost: 'pro.preprod.rtk-ai.app', consent: true, posthog: phStub() }
  assert.equal(withPosthogIdentity(link, preprod), `https://pro.preprod.rtk-ai.app/pricing?rtk_from=oss-footer&ph_distinct_id=${DID}&ph_session_id=${SID}#plans`)
  const prod = { ...preprod, hostname: 'www.rtk-ai.app', proHost: 'pro.rtk-ai.app' }
  assert.equal(withPosthogIdentity('https://pro.rtk-ai.app/?rtk_from=oss-footer', prod), 'https://pro.rtk-ai.app/?rtk_from=oss-footer')
  assert.equal(withPosthogIdentity(link, { ...preprod, cookieDomain: '.rtk-ai.app' }), link)
  for (const consent of [null, false]) assert.equal(withPosthogIdentity(link, { ...preprod, consent }), link)
  assert.equal(withPosthogIdentity(link, { ...preprod, posthog: phStub({ optedIn: false }) }), link)
  assert.equal(withPosthogIdentity(link, { ...preprod, posthog: null }), link)
  assert.equal(withPosthogIdentity(link, { ...preprod, posthog: phStub({ id: '$posthog_cookieless' }) }), link)
  assert.equal(withPosthogIdentity(link, { ...preprod, posthog: phStub({ session: 'nope' }) }), `https://pro.preprod.rtk-ai.app/pricing?rtk_from=oss-footer&ph_distinct_id=${DID}#plans`)
  assert.equal(withPosthogIdentity('https://discord.gg/rtk', preprod), 'https://discord.gg/rtk')
  assert.equal(withPosthogIdentity('https://www.preprod.rtk-ai.app/docs/', preprod), 'https://www.preprod.rtk-ai.app/docs/')
})

test('the identity is added when the Pro link is clicked or middle-clicked', () => {
  const listeners = {}
  const doc = { addEventListener: (type, fn, capture) => { listeners[type] = [fn, capture] } }
  let consent = null
  startIdentityHandoff(doc, () => ({ hostname: 'www.preprod.rtk-ai.app', proHost: 'pro.preprod.rtk-ai.app', consent, posthog: phStub() }))
  assert.equal(listeners.click[1], true)
  const a = { href: link }
  const target = { closest: (sel) => (sel === 'a[href]' ? a : null) }
  listeners.click[0]({ target })
  assert.equal(a.href, link)
  consent = true
  listeners.auxclick[0]({ target })
  assert.ok(a.href.includes(`ph_distinct_id=${DID}`))
  listeners.click[0]({ target })
  assert.equal(a.href.match(/ph_distinct_id/g).length, 1)
})

test('the hand-off parameters are never sent to PostHog', () => {
  assert.equal(stripPrivateParams(`https://pro.preprod.rtk-ai.app/?rtk_from=oss-footer&ph_distinct_id=${DID}&ph_session_id=${SID}`), 'https://pro.preprod.rtk-ai.app/?rtk_from=oss-footer')
})
