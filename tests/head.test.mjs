import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM, VirtualConsole, CookieJar } from 'jsdom'

const HEAD = readFileSync(new URL('../src/scripts/head.js', import.meta.url), 'utf8')
const DAY = 86400

const FULL = {
  site: 'pro',
  api: 'https://buy.test',
  cookieDomain: '.rtk-ai.app',
  privacyUrl: '/privacy',
  gaSite: 'G-SITE',
  gaShared: 'G-SHARED',
  googleAds: 'AW-1',
  googleAdsSignupLabel: 'LABEL',
  linkedinPartnerId: '111',
  linkedinConversions: { install_copy: 1, generate_lead: 2, begin_checkout: 3, sign_up: 4 },
  redditPixelId: 'a2_test',
  xPixelId: 'o0001',
  xEvents: { install_copy: 'tw-o0001-a', sign_up: 'tw-o0001-d', view_offer: 'tw-o0001-e' },
}
const EMPTY = { site: 'pro', api: '', cookieDomain: '', privacyUrl: '/privacy' }
const AD_HOSTS = /googletagmanager\.com|licdn\.com|redditstatic\.com|ads-twitter\.com/

const plain = (x) => JSON.parse(JSON.stringify(x))

function seed(jar, name, value, url = 'https://pro.rtk-ai.app/') {
  jar.setCookieSync(`${name}=${encodeURIComponent(JSON.stringify(value))}; Path=/; Secure; Domain=.rtk-ai.app`, url)
  return jar
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

function boot({
  url = 'https://pro.rtk-ai.app/',
  config = FULL,
  jar = new CookieJar(),
  country = 'FR',
  gpc = false,
  language = 'en-US',
  referrer = undefined,
  storage = {},
  nowMs = undefined,
  before = '',
} = {}) {
  const reloads = []
  const vc = new VirtualConsole()
  vc.on('jsdomError', (e) => {
    if (/navigation/i.test(e.message)) reloads.push(e.message)
  })
  const dom = new JSDOM('<!doctype html><html><head></head><body><main><button id="footer">reset</button></main></body></html>', {
    url,
    referrer,
    cookieJar: jar,
    runScripts: 'outside-only',
    virtualConsole: vc,
  })
  const w = dom.window
  Object.defineProperty(w.navigator, 'language', { value: language, configurable: true })
  if (gpc) Object.defineProperty(w.navigator, 'globalPrivacyControl', { value: true, configurable: true })
  for (const [k, v] of Object.entries(storage)) w.localStorage.setItem(k, v)
  if (nowMs !== undefined) w.eval(`Date.now = () => ${nowMs};`)
  const requests = []
  w.fetch = async (input, init = {}) => {
    const target = String(input)
    requests.push({ url: target, method: init.method ?? 'GET', body: init.body, credentials: init.credentials })
    if (target.endsWith('/api/geo')) return { ok: true, json: async () => ({ country }) }
    return { ok: true, status: 204, json: async () => ({}) }
  }
  const consentEvents = []
  w.document.addEventListener('rtk:consent', () => consentEvents.push({ ...w.rtkVisitor().consent }))
  w.eval(`${before}\nwindow.rtkTagConfig=${JSON.stringify(config)};\n${HEAD}`)
  const cookies = () => jar.getCookiesSync(url)
  return {
    w,
    jar,
    requests,
    reloads,
    consentEvents,
    scripts: () => [...w.document.querySelectorAll('script[src]')].map((s) => s.src),
    dataLayer: () => plain((w.dataLayer ?? []).map((a) => Array.from(a))),
    cookie: (name) => cookies().find((c) => c.key === name),
    value: (name) => {
      const c = cookies().find((x) => x.key === name)
      return c ? JSON.parse(decodeURIComponent(c.value)) : undefined
    },
    click: (action) => w.document.querySelector(`[data-action="${action}"]`).click(),
    banner: () => w.document.getElementById('consent-banner'),
    setCookie: (name, value, attrs = 'Path=/; Secure; Domain=.rtk-ai.app') =>
      jar.setCookieSync(`${name}=${encodeURIComponent(JSON.stringify(value))}; ${attrs}`, url),
  }
}

const configs = (dl) => dl.filter((c) => c[0] === 'config').map((c) => c[1])
const consentCmds = (dl) => dl.filter((c) => c[0] === 'consent')

test('a new visitor in France sees the banner and nothing is loaded or stored', async () => {
  const p = boot({ url: 'https://pro.rtk-ai.app/pricing?utm_source=test&utm_medium=paid&gclid=g1' })
  await settle()
  assert.ok(p.banner(), 'banner shown')
  assert.equal(p.w.document.body.firstElementChild, p.banner(), 'first in the tab order')
  assert.deepEqual(p.scripts(), [])
  assert.equal(p.w.dataLayer, undefined)
  assert.equal(p.cookie('rtk_consent'), undefined)
  assert.equal(p.cookie('rtk_attribution'), undefined)
  assert.deepEqual(
    p.requests.map((r) => [r.url, r.body ?? null]),
    [
      ['https://buy.test/api/geo', null],
      ['https://buy.test/api/banner-count', 'shown'],
    ],
  )
  assert.equal(p.w.rtkVisitor().consent, null)
})

test('Accept grants all four signals, loads every tag and is shared with the other site', async () => {
  const jar = new CookieJar()
  const p = boot({ jar })
  await settle()
  p.click('accept')
  await settle()
  const c = p.value('rtk_consent')
  assert.equal(c.analytics, true)
  assert.equal(c.ads, true)
  assert.equal(c.by, 'user')
  assert.equal(p.cookie('rtk_consent').maxAge, 180 * DAY)
  assert.equal(p.cookie('rtk_consent').domain, 'rtk-ai.app')
  assert.equal(p.banner(), null)
  const dl = p.dataLayer()
  assert.deepEqual(consentCmds(dl)[0][2], {
    analytics_storage: 'granted',
    ad_storage: 'granted',
    ad_user_data: 'granted',
    ad_personalization: 'granted',
  })
  assert.deepEqual(configs(dl), ['G-SITE', 'G-SHARED', 'AW-1'])
  const scripts = p.scripts()
  assert.ok(scripts.some((s) => s.startsWith('https://www.googletagmanager.com/gtag/js?id=G-SITE')))
  assert.ok(scripts.some((s) => new URL(s).hostname === 'snap.licdn.com'))
  assert.ok(scripts.some((s) => s.includes('redditstatic.com/ads/pixel.js?pixel_id=a2_test')))
  assert.ok(scripts.some((s) => s.includes('static.ads-twitter.com/uwt.js')))
  assert.ok(p.requests.some((r) => r.url.endsWith('/api/banner-count') && r.body === 'analytics=1&ads=1'))
  assert.deepEqual(plain(p.consentEvents).map((e) => [e.analytics, e.ads]), [[true, true]])
  const other = boot({ jar, url: 'https://www.rtk-ai.app/', config: { ...FULL, site: 'www' } })
  await settle()
  assert.equal(other.banner(), null, 'no banner on the other site')
  assert.equal(other.requests.some((r) => r.url.endsWith('/api/geo')), false)
})

test('Decline stores the refusal on both sites and sends nothing anywhere', async () => {
  const jar = new CookieJar()
  const p = boot({ jar, url: 'https://pro.rtk-ai.app/?utm_source=emelia&utm_medium=email' })
  await settle()
  p.click('reject')
  await settle()
  assert.deepEqual([p.value('rtk_consent').analytics, p.value('rtk_consent').ads], [false, false])
  assert.deepEqual(p.scripts(), [])
  assert.equal(p.w.dataLayer, undefined)
  assert.equal(p.cookie('rtk_attribution'), undefined)
  assert.ok(p.requests.some((r) => r.body === 'analytics=0&ads=0'))
  await p.w.rtkTrack('generate_lead', { form: 'contact' })
  assert.equal(p.w.dataLayer, undefined)
  const other = boot({ jar, url: 'https://www.rtk-ai.app/', config: { ...FULL, site: 'www' } })
  await settle()
  assert.equal(other.banner(), null)
  assert.deepEqual(other.scripts(), [])
})

test('Customize with analytics only loads Analytics without Google Ads or ad tags', async () => {
  const p = boot()
  await settle()
  p.click('customize')
  assert.equal(p.w.document.querySelector('.consent-actions').hidden, true)
  assert.equal(p.w.document.querySelector('.consent-options').hidden, false)
  p.w.document.querySelector('[name="analytics"]').checked = true
  p.click('save')
  await settle()
  const dl = p.dataLayer()
  assert.equal(consentCmds(dl)[0][2].analytics_storage, 'granted')
  assert.equal(consentCmds(dl)[0][2].ad_storage, 'denied')
  assert.deepEqual(configs(dl), ['G-SITE', 'G-SHARED'])
  assert.deepEqual(p.scripts().filter((s) => !s.includes('googletagmanager')), [])
  assert.ok(p.requests.some((r) => r.body === 'analytics=1&ads=0'))
})

test('Customize with advertising only loads Google Ads and the ad tags without Analytics', async () => {
  const p = boot()
  await settle()
  p.click('customize')
  p.w.document.querySelector('[name="ads"]').checked = true
  p.click('save')
  await settle()
  const dl = p.dataLayer()
  assert.equal(consentCmds(dl)[0][2].analytics_storage, 'denied')
  assert.deepEqual(configs(dl), ['AW-1'])
  assert.ok(p.scripts().some((s) => s.endsWith('gtag/js?id=AW-1')))
  assert.ok(p.scripts().some((s) => s.includes('licdn')))
})

test('withdrawing from the footer reloads the page, clears attribution and tag cookies', async () => {
  const jar = new CookieJar()
  const p = boot({ jar, url: 'https://pro.rtk-ai.app/?utm_source=test&utm_medium=paid&gclid=g1&li_fat_id=l1' })
  await settle()
  p.click('accept')
  await settle()
  assert.ok(p.value('rtk_attribution').gclid)
  for (const name of ['_ga', '_ga_ABC', '_gcl_au', '_twclid', '_rdt_uuid', 'li_sugr'])
    jar.setCookieSync(`${name}=x; Path=/; Domain=.rtk-ai.app`, 'https://pro.rtk-ai.app/')
  p.w.localStorage.setItem('li_hem', 'hash')
  p.w.localStorage.setItem('_gcl_ls', '{"gclid":"g1"}')
  p.w.sessionStorage.setItem('_gcl_dc', 'x')
  p.w.localStorage.setItem('keep_me', '1')
  p.w.rtkConsentReset()
  assert.ok(p.banner())
  assert.equal(p.w.document.querySelector('[name="analytics"]').checked, true)
  p.click('reject')
  await settle()
  assert.equal(p.reloads.length, 1)
  assert.equal(p.cookie('rtk_attribution'), undefined)
  for (const name of ['_ga', '_ga_ABC', '_gcl_au', '_twclid', '_rdt_uuid', 'li_sugr']) assert.equal(p.cookie(name), undefined, name)
  assert.equal(p.w.localStorage.getItem('li_hem'), null)
  assert.equal(p.w.localStorage.getItem('_gcl_ls'), null)
  assert.equal(p.w.sessionStorage.getItem('_gcl_dc'), null)
  assert.equal(p.w.localStorage.getItem('keep_me'), '1')
  assert.equal(p.w['ga-disable-G-SITE'], true)
  assert.equal(p.w['ga-disable-G-SHARED'], true)
})

test('every load without ads consent removes the Google Ads storage keys', async () => {
  for (const ads of [false, true]) {
    const jar = seed(new CookieJar(), 'rtk_consent', { analytics: true, ads, by: 'user', at: Math.floor(Date.now() / 1000) })
    const p = boot({ jar, storage: { _gcl_ls: '{}', keep_me: '1' } })
    await settle()
    assert.equal(p.w.localStorage.getItem('_gcl_ls'), ads ? '{}' : null, `ads ${ads}`)
    assert.equal(p.w.localStorage.getItem('keep_me'), '1')
  }
})

test('without analytics consent PostHog leaves nothing behind except its opt-out record', async () => {
  const jar = new CookieJar()
  const p = boot({ jar })
  await settle()
  p.click('accept')
  await settle()
  const plant = () => {
    for (const name of ['ph_phc_x_posthog', 'ph_phc_x_posthog_cpm']) {
      jar.setCookieSync(`${name}=v; Path=/; Domain=.rtk-ai.app`, 'https://pro.rtk-ai.app/')
      jar.setCookieSync(`${name}=v; Path=/`, 'https://pro.rtk-ai.app/')
    }
    jar.setCookieSync('__ph_opt_in_out_phc_x=1; Path=/; Domain=.rtk-ai.app', 'https://pro.rtk-ai.app/')
  }
  plant()
  for (const store of [p.w.localStorage, p.w.sessionStorage]) {
    store.setItem('ph_phc_x_posthog', '{}')
    store.setItem('ph_phc_x_window_id', 'w')
    store.setItem('__ph_opt_in_out_phc_x', '1')
    store.setItem('keep_me', '1')
  }
  p.w.rtkConsentReset()
  p.click('reject')
  await settle()
  assert.equal(p.reloads.length, 1)
  const names = jar.getCookiesSync('https://pro.rtk-ai.app/').map((c) => c.key)
  assert.deepEqual(names.filter((n) => n.includes('ph_')), ['__ph_opt_in_out_phc_x'])
  for (const store of [p.w.localStorage, p.w.sessionStorage]) assert.deepEqual(Object.keys(store).sort(), ['keep_me'])

  plant()
  const later = boot({ jar, storage: { ph_phc_x_posthog: '{}' } })
  await settle()
  assert.deepEqual(jar.getCookiesSync('https://pro.rtk-ai.app/').map((c) => c.key).filter((n) => n.includes('ph_')), ['__ph_opt_in_out_phc_x'])
  assert.equal(later.w.localStorage.getItem('ph_phc_x_posthog'), null)

  const kept = new CookieJar()
  seed(kept, 'rtk_consent', { analytics: true, ads: false, by: 'user', at: Math.floor(Date.now() / 1000) })
  kept.setCookieSync('ph_phc_x_posthog=v; Path=/; Domain=.rtk-ai.app', 'https://pro.rtk-ai.app/')
  const consented = boot({ jar: kept, storage: { ph_phc_x_posthog: '{}' } })
  await settle()
  assert.ok(kept.getCookiesSync('https://pro.rtk-ai.app/').some((c) => c.key === 'ph_phc_x_posthog'))
  assert.equal(consented.w.localStorage.getItem('ph_phc_x_posthog'), '{}')
})

test('a choice made in another tab is adopted when the visitor comes back', async () => {
  const jar = new CookieJar()
  const p = boot({ jar })
  await settle()
  p.click('accept')
  await settle()
  p.setCookie('rtk_consent', { analytics: false, ads: false, by: 'user', at: Math.floor(Date.now() / 1000) })
  p.w.dispatchEvent(new p.w.Event('focus'))
  assert.equal(p.reloads.length, 1)
  assert.equal(p.w.rtkVisitor().consent.analytics, false)
})

test('an Accept given to the old banner is forgotten: the new banner shows', async () => {
  const p = boot({ storage: { 'rtk-consent': 'granted' } })
  await settle()
  assert.equal(p.w.localStorage.getItem('rtk-consent'), null)
  assert.ok(p.banner())
})

test('in the United States everything starts by default, without a banner, and the opt-out link reloads', async () => {
  const p = boot({ country: 'US' })
  await settle()
  assert.equal(p.banner(), null)
  const c = p.value('rtk_consent')
  assert.deepEqual([c.analytics, c.ads, c.by], [true, true, 'default'])
  assert.equal(p.cookie('rtk_consent').maxAge, 30 * DAY)
  assert.ok(p.scripts().some((s) => s.includes('licdn')))
  assert.equal(p.requests.some((r) => r.url.endsWith('/api/banner-count')), false)
  p.w.rtkOptOutAds()
  assert.equal(p.reloads.length, 1)
  const after = p.value('rtk_consent')
  assert.deepEqual([after.analytics, after.ads, after.by], [true, false, 'user'])
})

test('GPC turns advertising off by default in the US, never overrides a choice, and changes nothing in France', async () => {
  const us = boot({ country: 'US', gpc: true })
  await settle()
  assert.deepEqual([us.value('rtk_consent').analytics, us.value('rtk_consent').ads], [true, false])
  assert.equal(us.scripts().some((s) => s.includes('licdn')), false)

  const now = Math.floor(Date.now() / 1000)
  const prior = boot({ gpc: true, country: 'US', jar: (() => {
    const j = new CookieJar()
    return seed(j, 'rtk_consent', { analytics: true, ads: true, by: 'default', at: now })
  })() })
  await settle()
  assert.equal(prior.value('rtk_consent').ads, false, 'a default yields to GPC set later')

  const chosen = boot({ gpc: true, jar: (() => {
    const j = new CookieJar()
    return seed(j, 'rtk_consent', { analytics: true, ads: true, by: 'user', at: now })
  })() })
  await settle()
  assert.equal(chosen.value('rtk_consent').ads, true, 'a user choice wins over GPC')

  const fr = boot({ gpc: true, country: 'FR' })
  await settle()
  assert.ok(fr.banner())
})

test('an unknown country shows the banner', async () => {
  const p = boot({ country: null })
  await settle()
  assert.ok(p.banner())
})

test('the banner speaks French on /fr/ and for French browsers, English otherwise, and links the configured policy', async () => {
  const fr = boot({ url: 'https://www.rtk-ai.app/fr/', config: { ...FULL, site: 'www', privacyUrl: 'https://pro.example/privacy' } })
  await settle()
  assert.equal(fr.banner().lang, 'fr')
  assert.equal(fr.w.document.querySelector('[data-action="reject"]').textContent, 'Refuser')
  assert.equal(fr.banner().querySelector('a').href, 'https://pro.example/privacy')
  const browser = boot({ language: 'fr-FR' })
  await settle()
  assert.equal(browser.banner().lang, 'fr')
  const en = boot()
  await settle()
  assert.equal(en.banner().lang, 'en')
  assert.equal(en.w.document.querySelector('[data-action="customize"]').textContent, 'Customize')
  assert.equal(en.w.document.querySelector('[data-action="reject"]').className, en.w.document.querySelector('[data-action="accept"]').className)
})

test('an ad click keeps its source, UTMs and click IDs, and they stay after a sign-in round trip', async () => {
  const jar = new CookieJar()
  const p = boot({ jar, url: 'https://pro.rtk-ai.app/?utm_source=test&utm_medium=paid&gclid=test123&li_fat_id=test456' })
  await settle()
  p.click('accept')
  await settle()
  const a = p.value('rtk_attribution')
  assert.equal(a.utm_source, 'test')
  assert.equal(a.utm_medium, 'paid')
  assert.equal(a.gclid, 'test123')
  assert.equal(a.li_fat_id, 'test456')
  assert.equal(a.first_paid, 'test')
  const back = boot({ jar, url: 'https://pro.rtk-ai.app/auth/github/callback?code=c&state=s', referrer: 'https://github.com/' })
  await settle()
  const b = back.value('rtk_attribution')
  assert.equal(b.gclid, 'test123')
  assert.equal(b.utm_source, 'test')
})

test('X click IDs are kept with advertising consent', async () => {
  const p = boot({ url: 'https://pro.rtk-ai.app/?twclid=test789' })
  await settle()
  p.click('accept')
  await settle()
  assert.equal(p.value('rtk_attribution').twclid, 'test789')
  assert.equal(p.value('rtk_attribution').first_source, 'x')
  assert.equal(p.value('rtk_attribution').first_medium, 'paid')
})

test('the latest ad wins, a tagged email never replaces an ad, and first_paid stays the first ad', async () => {
  const jar = new CookieJar()
  const first = boot({ jar, url: 'https://pro.rtk-ai.app/?utm_source=linkedin&utm_medium=paid&utm_campaign=launch-fr' })
  await settle()
  first.click('accept')
  await settle()
  const email = boot({ jar, url: 'https://pro.rtk-ai.app/?utm_source=emelia&utm_medium=email' })
  await settle()
  assert.equal(email.value('rtk_attribution').utm_source, 'linkedin')
  const second = boot({ jar, url: 'https://pro.rtk-ai.app/?utm_source=google&utm_medium=paid&gclid=g2' })
  await settle()
  const a = second.value('rtk_attribution')
  assert.equal(a.utm_source, 'google')
  assert.equal(a.gclid, 'g2')
  assert.equal(a.first_paid, 'linkedin/launch-fr')
})

test('UTMs need analytics consent and click IDs need advertising consent', async () => {
  const analyticsOnly = boot({ url: 'https://pro.rtk-ai.app/?utm_source=test&utm_medium=paid&gclid=g1' })
  await settle()
  analyticsOnly.click('customize')
  analyticsOnly.w.document.querySelector('[name="analytics"]').checked = true
  analyticsOnly.click('save')
  await settle()
  const a = analyticsOnly.value('rtk_attribution')
  assert.equal(a.utm_source, 'test')
  assert.equal(a.gclid, undefined)
  assert.equal(analyticsOnly.cookie('rtk_attribution').maxAge, 395 * DAY)

  const adsOnly = boot({ url: 'https://pro.rtk-ai.app/?utm_source=test&utm_medium=paid&gclid=g1&rtk_from=oss-nav' })
  await settle()
  adsOnly.click('customize')
  adsOnly.w.document.querySelector('[name="ads"]').checked = true
  adsOnly.click('save')
  await settle()
  const b = adsOnly.value('rtk_attribution')
  assert.equal(b.gclid, 'g1')
  for (const key of ['utm_source', 'first_paid', 'rtk_from', 'first_at', 'first_source', 'first_landing']) assert.equal(b[key], undefined, key)
  assert.equal(adsOnly.cookie('rtk_attribution').maxAge, 90 * DAY)
})

test('RTK fields: hand-off placement and a first touch that is never overwritten', async () => {
  const jar = new CookieJar()
  const www = boot({
    jar,
    url: 'https://www.rtk-ai.app/docs/?utm_source=hn&utm_campaign=launch&utm_content=post',
    referrer: 'https://news.ycombinator.com/item?id=1',
    config: { ...FULL, site: 'www' },
  })
  await settle()
  www.click('accept')
  await settle()
  const a = www.value('rtk_attribution')
  assert.equal(a.first_source, 'hn')
  assert.equal(a.first_medium, 'referral')
  assert.equal(a.first_campaign, 'launch')
  assert.equal(a.first_content, 'post')
  assert.equal(a.first_referrer, 'news.ycombinator.com')
  assert.equal(a.first_landing, 'www:/docs/')
  assert.ok(a.first_at > 0)

  const pro = boot({ jar, url: 'https://pro.rtk-ai.app/pricing?rtk_from=oss-nav-product&utm_source=newsletter', referrer: 'https://www.rtk-ai.app/' })
  await settle()
  const b = pro.value('rtk_attribution')
  assert.equal(b.rtk_from, 'oss-nav-product')
  assert.equal(b.first_source, 'hn')
  assert.equal(b.first_landing, 'www:/docs/')
  assert.equal(b.first_at, a.first_at)
})

test('first touch: referral, direct, and hosts that are never a source', async () => {
  const referral = boot({ url: 'https://www.rtk-ai.app/', referrer: 'https://github.com/rtk-ai/rtk', config: { ...FULL, site: 'www' } })
  await settle()
  referral.click('accept')
  await settle()
  const r = referral.value('rtk_attribution')
  assert.deepEqual([r.first_source, r.first_medium, r.first_referrer], ['github.com', 'referral', 'github.com'])
  assert.equal(referral.cookie('rtk_attribution').maxAge, 395 * DAY)

  for (const ref of [
    'https://accounts.google.com/',
    'https://login.microsoftonline.com/',
    'https://sandbox.polar.sh/x',
    'https://checkout.stripe.com/',
    'https://github.com/login/oauth/authorize',
    'https://help.cloud.rtk-ai.app/',
  ]) {
    const p = boot({ url: 'https://pro.rtk-ai.app/pricing', referrer: ref })
    await settle()
    p.click('accept')
    await settle()
    const v = p.value('rtk_attribution')
    assert.deepEqual([v.first_source, v.first_medium, v.first_referrer], ['direct', 'none', undefined], ref)
    assert.equal(v.first_landing, 'pro:/pricing')
  }
})

test('the deadline is never pushed: it runs from first_at for the first touch', async () => {
  const nowMs = Date.UTC(2027, 0, 15)
  const now = nowMs / 1000
  const jar = new CookieJar()
  seed(jar, 'rtk_consent', { analytics: true, ads: true, by: 'user', at: now - 10 })
  seed(jar, 'rtk_attribution', { first_at: now - 100 * DAY, first_source: 'direct', first_medium: 'none', first_landing: 'pro:/' })
  const p = boot({ jar, nowMs, url: 'https://pro.rtk-ai.app/?rtk_from=oss-footer' })
  await settle()
  assert.equal(p.value('rtk_attribution').rtk_from, 'oss-footer')
  assert.equal(p.cookie('rtk_attribution').maxAge, 295 * DAY)
})

test('first visit fields are dropped 13 months after the first visit, even when a later ad keeps the cookie alive', async () => {
  const nowMs = Date.UTC(2028, 1, 1)
  const now = nowMs / 1000
  const visit = (firstDays) => ({
    at: now - 10 * DAY, first_paid: 'google', utm_source: 'google', gclid: 'g', rtk_from: 'oss-header',
    first_at: now - firstDays * DAY, first_source: 'github.com', first_medium: 'referral', first_referrer: 'github.com', first_campaign: 'old', first_content: 'old', first_landing: 'www:/docs/',
  })
  const load = async (firstDays) => {
    const jar = new CookieJar()
    seed(jar, 'rtk_consent', { analytics: true, ads: true, by: 'user', at: now - 10 })
    seed(jar, 'rtk_attribution', visit(firstDays))
    const p = boot({ jar, nowMs, url: 'https://pro.rtk-ai.app/pricing' })
    await settle()
    return p.value('rtk_attribution')
  }
  assert.deepEqual(await load(394), visit(394))
  assert.deepEqual(await load(396), {
    at: now - 10 * DAY, first_paid: 'google', utm_source: 'google', gclid: 'g',
    first_at: now, first_source: 'direct', first_medium: 'none', first_landing: 'pro:/pricing',
  })
})

test('click IDs older than 90 days are dropped', async () => {
  const nowMs = Date.UTC(2027, 3, 1)
  const now = nowMs / 1000
  const jar = new CookieJar()
  seed(jar, 'rtk_consent', { analytics: true, ads: true, by: 'user', at: now - 10 })
  seed(jar, 'rtk_attribution', { at: now - 91 * DAY, first_paid: 'google', utm_source: 'google', gclid: 'old', first_at: now - 91 * DAY, first_source: 'google' })
  const p = boot({ jar, nowMs })
  await settle()
  const a = p.value('rtk_attribution')
  assert.equal(a.gclid, undefined)
  assert.equal(a.utm_source, 'google')
})

test('before an answer and after a refusal there is no rtk_attribution', async () => {
  const p = boot({ url: 'https://pro.rtk-ai.app/?utm_source=a&utm_medium=paid&gclid=g&rtk_from=oss-x' })
  await settle()
  assert.equal(p.cookie('rtk_attribution'), undefined)
  p.click('reject')
  await settle()
  assert.equal(p.cookie('rtk_attribution'), undefined)
})

test('values are cut at 500 characters', async () => {
  const long = 'x'.repeat(800)
  const p = boot({ url: `https://pro.rtk-ai.app/?utm_source=${long}&rtk_from=${long}` })
  await settle()
  p.click('accept')
  await settle()
  const a = p.value('rtk_attribution')
  assert.equal(a.utm_source.length, 500)
  assert.equal(a.rtk_from.length, 500)
  assert.equal(a.first_source.length, 500)
})

test('preprod cookies stay on .preprod.rtk-ai.app; other hosts get no Domain', async () => {
  const jar = new CookieJar()
  const p = boot({ jar, url: 'https://pro.preprod.rtk-ai.app/', config: { ...FULL, cookieDomain: '.preprod.rtk-ai.app' } })
  await settle()
  p.click('accept')
  await settle()
  assert.equal(p.cookie('rtk_consent').domain, 'preprod.rtk-ai.app')
  assert.ok(jar.getCookiesSync('https://www.preprod.rtk-ai.app/').some((c) => c.key === 'rtk_consent'))
  assert.equal(jar.getCookiesSync('https://www.rtk-ai.app/').some((c) => c.key === 'rtk_consent'), false)
  assert.equal(p.w.dataLayer, undefined)

  const preview = boot({ url: 'https://rtk-preview.example.dev/', config: { ...FULL, cookieDomain: '.preprod.rtk-ai.app' } })
  await settle()
  preview.click('accept')
  await settle()
  assert.equal(preview.cookie('rtk_consent').hostOnly, true)
  assert.equal(preview.w.dataLayer, undefined)
})

test('Google Analytics, ad tags and ad conversions run only on production hosts', async () => {
  for (const url of ['https://pro.preprod.rtk-ai.app/', 'https://www.preprod.rtk-ai.app/', 'https://localhost:5173/', 'https://rtk-preview.example.dev/']) {
    const p = boot({ url, config: FULL })
    await settle()
    p.click('accept')
    await settle()
    assert.deepEqual([p.w.rtkVisitor().consent.analytics, p.w.rtkVisitor().consent.ads], [true, true], url)
    assert.ok(p.cookie('rtk_consent'), url)
    assert.deepEqual(p.scripts(), [], url)
    await p.w.rtkTrack('install_copy', { command: 'curl' })
    await p.w.rtkTrackSignup({ id: 'signup-1', email: 'dev@example.com', method: 'github' })
    p.w.rtkTrackPageChange()
    assert.deepEqual(p.scripts(), [], url)
    for (const name of ['dataLayer', 'gtag', 'lintrk', 'rdt', 'twq', '_linkedin_data_partner_ids']) assert.equal(p.w[name], undefined, `${name} on ${url}`)
  }
  const prod = boot({ url: 'https://pro.rtk-ai.app/', config: FULL })
  await settle()
  prod.click('accept')
  await settle()
  assert.deepEqual(configs(prod.dataLayer()), ['G-SITE', 'G-SHARED', 'AW-1'])
  for (const host of ['licdn.com', 'redditstatic.com', 'ads-twitter.com']) assert.ok(prod.scripts().some((s) => s.includes(host)), host)
  await prod.w.rtkTrackSignup({ id: 'signup-1', email: 'dev@example.com', method: 'github' })
  assert.ok(prod.dataLayer().some((c) => c[0] === 'event' && c[1] === 'conversion'))
  assert.ok(prod.w.lintrk.q.some((c) => c[0] === 'track' && c[1].conversion_id === 4))
})

test('without a configured domain the cookie domain comes from the host; a configured value wins', async () => {
  const cases = [
    ['https://www.rtk-ai.app/', '', 'rtk-ai.app'],
    ['https://pro.rtk-ai.app/', '', 'rtk-ai.app'],
    ['https://www.preprod.rtk-ai.app/', '', 'preprod.rtk-ai.app'],
    ['https://pro.preprod.rtk-ai.app/', '', 'preprod.rtk-ai.app'],
    ['http://localhost:5173/', '', null],
    ['https://rtk-ldp.pages.dev/', '', null],
    ['https://pro.preprod.rtk-ai.app/', '.rtk-ai.app', 'rtk-ai.app'],
    ['https://www.rtk-ai.app/', '.preprod.rtk-ai.app', null],
  ]
  for (const [url, cookieDomain, expected] of cases) {
    const p = boot({ url, config: { ...FULL, cookieDomain } })
    await settle()
    p.click('accept')
    await settle()
    const c = p.cookie('rtk_consent')
    if (expected) {
      assert.equal(c.domain, expected, `${url} ${cookieDomain}`)
      assert.equal(c.hostOnly, false, `${url} ${cookieDomain}`)
    } else assert.equal(c.hostOnly, true, url)
    const host = new URL(url).hostname
    if (host.endsWith('.rtk-ai.app') && !host.endsWith('.preprod.rtk-ai.app')) assert.equal(p.dataLayer().find((x) => x[0] === 'config')[2].cookie_domain, expected ?? undefined, `${url} google`)
    else assert.equal(p.w.dataLayer, undefined, `${url} google`)
  }
  const jar = new CookieJar()
  const preprod = boot({ jar, url: 'https://www.preprod.rtk-ai.app/', config: { ...FULL, cookieDomain: '' } })
  await settle()
  preprod.click('accept')
  await settle()
  assert.ok(jar.getCookiesSync('https://pro.preprod.rtk-ai.app/').some((c) => c.key === 'rtk_consent'))
  assert.equal(jar.getCookiesSync('https://pro.rtk-ai.app/').some((c) => c.key === 'rtk_consent'), false)
})

test('head.js removes the PostHog hand-off from the address before any tag can read it, and exposes it once', async () => {
  const did = '019b4f3a-1c2d-7e8f-9a0b-1c2d3e4f5a6b'
  const sid = '019b4f3a-1c2d-7aaa-9a0b-1c2d3e4f5a6c'
  const jar = new CookieJar()
  seed(jar, 'rtk_consent', { analytics: true, ads: true, by: 'user', at: Math.floor(Date.now() / 1000) }, 'https://pro.preprod.rtk-ai.app/')
  const spy = `
    window.__seen = []
    history.replaceState({ 'sveltekit:index': 7 }, '')
    const original = history.replaceState.bind(history)
    history.replaceState = (state, unused, url) => {
      window.__seen.push({ url: String(url), state, tags: [typeof window.gtag, typeof window.lintrk, typeof window.rdt, typeof window.twq, Array.isArray(window.dataLayer)] })
      return original(state, unused, url)
    }
  `
  const url = `https://pro.preprod.rtk-ai.app/auth/github/callback?rtk_from=oss-footer&ph_distinct_id=${did}&code=c&ph_session_id=${sid}#plans`
  const p = boot({ url, jar, before: spy, config: { ...FULL, cookieDomain: '' } })
  await settle()
  const seen = plain(p.w.__seen)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].url, 'https://pro.preprod.rtk-ai.app/auth/github/callback?rtk_from=oss-footer&code=c#plans')
  assert.deepEqual(seen[0].state, { 'sveltekit:index': 7 })
  assert.deepEqual(seen[0].tags, ['undefined', 'undefined', 'undefined', 'undefined', false])
  assert.equal(p.w.location.href, 'https://pro.preprod.rtk-ai.app/auth/github/callback?rtk_from=oss-footer&code=c#plans')
  assert.deepEqual(plain(p.w.rtkHandoff), { distinctId: did, sessionId: sid })
  p.w.history.pushState({}, '', '/account')
  p.w.rtkTrackPageChange()
  await p.w.rtkTrack('view_offer')
  await settle()
  const everything = JSON.stringify([p.dataLayer(), p.scripts()])
  for (const name of ['dataLayer', 'gtag', 'lintrk', 'rdt', 'twq']) assert.equal(p.w[name], undefined, name)
  assert.doesNotMatch(everything, /ph_distinct_id|ph_session_id|019b4f3a/)

  const none = boot({ url: 'https://pro.preprod.rtk-ai.app/?rtk_from=oss-nav', before: spy })
  await settle()
  assert.deepEqual(plain(none.w.__seen), [])
  assert.equal(none.w.rtkHandoff, undefined)
  const one = boot({ url: `https://www.preprod.rtk-ai.app/?ph_session_id=${sid}` })
  await settle()
  assert.equal(one.w.location.href, 'https://www.preprod.rtk-ai.app/')
  assert.deepEqual(plain(one.w.rtkHandoff), { distinctId: '', sessionId: sid })
})

test('missing IDs turn each tool off; with none, only the banner and the cookies run', async () => {
  const p = boot({ config: EMPTY })
  await settle()
  assert.equal(p.requests.length, 0, 'no API: no geo, no count')
  assert.ok(p.banner())
  p.click('accept')
  await settle()
  assert.deepEqual(p.scripts(), [])
  assert.equal(p.w.dataLayer, undefined)
  assert.equal(p.w.lintrk, undefined)
  assert.equal(p.w.rdt, undefined)
  assert.equal(p.w.twq, undefined)
  assert.equal(p.value('rtk_consent').analytics, true)
  await p.w.rtkTrack('install_copy', { command: 'x' })
  await p.w.rtkTrackSignup({ id: 'i', email: 'e@x.test', method: 'google' })
  assert.equal(p.requests.length, 0)

  const onlyReddit = boot({ config: { ...EMPTY, redditPixelId: 'a2_r' } })
  await settle()
  onlyReddit.click('accept')
  await settle()
  assert.deepEqual(onlyReddit.scripts().map((s) => new URL(s).hostname), ['www.redditstatic.com'])
  assert.equal(onlyReddit.w.lintrk, undefined)
})

test('on /auth/ pages the ad tags wait for the next page; Google gets no query string', async () => {
  const jar = new CookieJar()
  seed(jar, 'rtk_consent', { analytics: true, ads: true, by: 'user', at: Math.floor(Date.now() / 1000) })
  const p = boot({ jar, url: 'https://pro.rtk-ai.app/auth/github/callback?code=secret&state=s' })
  await settle()
  assert.equal(p.scripts().some((s) => /licdn|redditstatic|ads-twitter/.test(s)), false)
  const dl = p.dataLayer()
  assert.deepEqual(dl.find((c) => c[0] === 'config' && c[1] === 'AW-1')[2], { page_location: 'https://pro.rtk-ai.app/auth/github/callback', cookie_domain: 'rtk-ai.app' })
  assert.equal(dl.find((c) => c[0] === 'config' && c[1] === 'G-SHARED')[2].ignore_referrer, 'true')
  assert.equal(JSON.stringify(dl).includes('secret'), false)
  p.w.history.pushState({}, '', '/account')
  p.w.rtkTrackPageChange()
  assert.ok(p.scripts().some((s) => s.includes('licdn')))
})

test('events wait for the choice: nothing before it, then sent once, and dropped after a refusal', async () => {
  const p = boot()
  await settle()
  const pending = p.w.rtkTrack('begin_checkout', { plan: 'business' })
  await settle()
  assert.equal(p.w.dataLayer, undefined)
  p.click('accept')
  await pending
  await settle()
  const events = p.dataLayer().filter((c) => c[0] === 'event')
  assert.deepEqual(events.map((c) => c[1]), ['begin_checkout'])
  assert.deepEqual(plain(p.w.lintrk.q).filter((c) => c[0] === 'track' && c[1]?.conversion_id), [['track', { conversion_id: 3 }]])
  assert.ok(p.w.rdt.callQueue.some((c) => c[0] === 'track' && c[1] === 'AddToCart'))

  const r = boot()
  await settle()
  const dropped = r.w.rtkTrack('generate_lead')
  r.click('reject')
  await dropped
  assert.equal(r.w.dataLayer, undefined)
})

test('a sign-up sends the hashed-email signals and one Google Ads conversion', async () => {
  const p = boot()
  await settle()
  p.click('accept')
  await settle()
  await p.w.rtkTrackSignup({ id: 'acc-1', email: 'dev@example.com', method: 'github' })
  const dl = p.dataLayer()
  assert.deepEqual(dl.find((c) => c[0] === 'event' && c[1] === 'sign_up')[2], { method: 'github' })
  assert.deepEqual(dl.find((c) => c[0] === 'set')?.slice(1), ['user_data', { email: 'dev@example.com' }])
  assert.deepEqual(dl.find((c) => c[0] === 'event' && c[1] === 'conversion')[2], { send_to: 'AW-1/LABEL', transaction_id: 'acc-1' })
  assert.ok(p.w.lintrk.q.some((c) => c[0] === 'setUserData' && c[1].email === 'dev@example.com'))
  assert.ok(p.w.lintrk.q.some((c) => c[0] === 'track' && c[1].conversion_id === 4 && c[1].event_id === 'acc-1'))
  assert.ok(p.w.rdt.callQueue.some((c) => c[0] === 'track' && c[1] === 'SignUp' && c[2].conversionId === 'acc-1'))
  const x = plain([...p.w.twq.queue].map((a) => Array.from(a))).find((c) => c[0] === 'event')
  assert.deepEqual(x, ['event', 'tw-o0001-d', { conversion_id: 'acc-1', email_address: 'dev@example.com' }])
})

test('custom Reddit events and X settings follow the team code', async () => {
  const p = boot()
  await settle()
  p.click('accept')
  await settle()
  await p.w.rtkTrack('install_copy', { command: 'brew install rtk' })
  await settle()
  assert.ok(p.w.rdt.callQueue.some((c) => c[1] === 'Custom' && c[2].customEventName === 'InstallCopy'))
  const sets = plain([...p.w.twq.queue].map((a) => Array.from(a))).filter((c) => c[0] === 'set').map((c) => c[1])
  assert.deepEqual(sets, ['autoAdvancedMatching', 'dataLayerTracking', 'autoConfig', 'autoDwellTracking'])
})

test('the pro site asks the API to renew both cookies; the www site does not', async () => {
  const jar = new CookieJar()
  const pro = boot({ jar })
  await settle()
  pro.click('accept')
  await settle()
  const renew = pro.requests.find((r) => r.url.endsWith('/api/cookies/renew'))
  assert.equal(renew.method, 'POST')
  assert.equal(renew.credentials, 'include')
  const www = boot({ jar, url: 'https://www.rtk-ai.app/', config: { ...FULL, site: 'www' } })
  await settle()
  assert.equal(www.requests.some((r) => r.url.endsWith('/api/cookies/renew')), false)
})

test('a visit from the open-source site counts as a referral in the pro property only', async () => {
  const jar = new CookieJar()
  seed(jar, 'rtk_consent', { analytics: true, ads: false, by: 'user', at: Math.floor(Date.now() / 1000) })
  const p = boot({ jar, referrer: 'https://www.rtk-ai.app/docs/' })
  await settle()
  const dl = p.dataLayer()
  assert.deepEqual(dl.find((c) => c[1] === 'G-SITE')[2], { campaign_source: 'rtk-ai.app', campaign_medium: 'referral', cookie_domain: 'rtk-ai.app' })
  assert.deepEqual(dl.find((c) => c[1] === 'G-SHARED')[2], { cookie_domain: 'rtk-ai.app' })
  const tagged = boot({ jar, referrer: 'https://www.rtk-ai.app/', url: 'https://pro.rtk-ai.app/?utm_source=x' })
  await settle()
  assert.deepEqual(tagged.dataLayer().find((c) => c[1] === 'G-SITE')[2], { cookie_domain: 'rtk-ai.app' })
})

test('page changes on pro resend the LinkedIn and Reddit page views', async () => {
  const p = boot()
  await settle()
  p.click('accept')
  await settle()
  const before = p.w.rdt.callQueue.filter((c) => c[1] === 'PageVisit').length
  p.w.rtkTrackPageChange()
  assert.equal(p.w.rdt.callQueue.filter((c) => c[1] === 'PageVisit').length, before + 1)
  assert.ok(p.w.lintrk.q.some((c) => c.length === 1 && c[0] === 'track'))
})

test('head.js has no code comments', () => {
  assert.equal(/(^|[^:'"`])\/\/(?!\/)/m.test(HEAD.replace(/https?:\/\/[^\s'"`]+/g, '')), false)
  assert.equal(/\/\*/.test(HEAD), false)
})
