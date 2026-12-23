import { analyticsConsent, flush, type PostHogLike } from './track.ts'

export const CONSENT_EVENT = 'rtk:consent'
export const DEFAULT_HOST = 'https://eu.i.posthog.com'
export const DEFAULT_UI_HOST = 'https://eu.posthog.com'
export const PROD_HOSTNAME = 'www.rtk-ai.app'

export interface TrackerEnv {
  key?: string
  host?: string
  uiHost?: string
  cookieless?: boolean
  cookieDomain?: string
  win: any
  doc: any
  load: () => Promise<PostHogLike>
}

type CapturedEvent = {
  properties?: Record<string, unknown>
  $set?: Record<string, unknown>
  $set_once?: Record<string, unknown>
} | null

export function cookieDomainFor(hostname: string, configured = ''): string {
  const explicit = configured.trim().replace(/^\.+/, '')
  if (explicit) return `.${explicit}`
  if (hostname.endsWith('.preprod.rtk-ai.app')) return '.preprod.rtk-ai.app'
  if (hostname.endsWith('.rtk-ai.app')) return '.rtk-ai.app'
  return ''
}

export function crossSubdomainFor(hostname: string, configured = ''): boolean {
  const domain = cookieDomainFor(hostname, configured)
  if (!domain || !hostname.endsWith(domain)) return false
  return domain === `.${hostname.split('.').slice(-2).join('.')}`
}

export function stripPrivateParams(value: string): string {
  const q = value.indexOf('?')
  if (q < 0 || !/^https?:\/\//i.test(value)) return value
  const hash = value.indexOf('#', q)
  const end = hash < 0 ? value.length : hash
  const query = value.slice(q + 1, end).split('&')
  const kept = query.filter((p) => p && !/^(code|state|ph_distinct_id|ph_session_id)(=|$)/.test(p))
  if (kept.length === query.length) return value
  return value.slice(0, q) + (kept.length ? `?${kept.join('&')}` : '') + value.slice(end)
}

function scrub<T>(value: T, depth = 0): T {
  if (typeof value === 'string') return stripPrivateParams(value) as T
  if (depth > 3 || !value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1)) as T
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = scrub(v, depth + 1)
  return out as T
}

export function withProperties(fixed: Record<string, unknown>) {
  return (event: CapturedEvent): CapturedEvent => {
    if (!event) return event
    event.properties = { ...scrub(event.properties ?? {}), ...fixed }
    if (event.$set) event.$set = scrub(event.$set)
    if (event.$set_once) event.$set_once = scrub(event.$set_once)
    return event
  }
}

export function buildConfig(options: { host?: string; uiHost?: string; cookieless?: boolean; crossSubdomain?: boolean } = {}) {
  return {
    api_host: options.host || DEFAULT_HOST,
    ui_host: options.uiHost || DEFAULT_UI_HOST,
    defaults: '2026-08-30',
    ...(options.cookieless ? { cookieless_mode: 'on_reject' } : {}),
    opt_out_capturing_by_default: true,
    opt_out_capturing_persistence_type: 'cookie',
    opt_out_persistence_by_default: true,
    autocapture: false,
    capture_pageview: true,
    capture_pageleave: 'if_capture_pageview',
    disable_session_recording: true,
    capture_performance: false,
    enable_heatmaps: false,
    capture_dead_clicks: false,
    disable_surveys: true,
    advanced_disable_flags: true,
    person_profiles: 'identified_only',
    persistence: 'localStorage+cookie',
    cross_subdomain_cookie: options.crossSubdomain === true,
    custom_campaign_params: ['rtk_from'],
  }
}

export function environmentFor(hostname: string): 'prod' | 'nonprod' {
  return hostname === PROD_HOSTNAME ? 'prod' : 'nonprod'
}

export async function startTracking(env: TrackerEnv): Promise<boolean> {
  if (!env.key) return false
  const win = env.win
  const superProperties = {
    surface: 'oss',
    environment: environmentFor(win.location?.hostname ?? ''),
    schema_version: 1,
  }
  try {
    const instance = await env.load()
    const sync = () => {
      try {
        if (analyticsConsent() === true) {
          if (!instance.has_opted_in_capturing()) instance.opt_in_capturing({ captureProperties: superProperties })
        }
        else {
          if (instance.has_opted_in_capturing()) instance.reset?.()
          instance.opt_out_capturing()
        }
      } catch {}
      flush()
    }
    instance.init(env.key, {
      ...buildConfig({ ...env, crossSubdomain: crossSubdomainFor(win.location?.hostname ?? '', env.cookieDomain) }),
      before_send: withProperties(superProperties),
      loaded: (loaded: PostHogLike) => {
        loaded.register(superProperties)
        ;(globalThis as any).__rtkPosthog = loaded
        sync()
      },
    })
    env.doc.addEventListener(CONSENT_EVENT, sync)
    return true
  } catch {
    return false
  }
}

export const HANDOFF_DISTINCT_ID = 'ph_distinct_id'
export const HANDOFF_SESSION_ID = 'ph_session_id'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface HandoffSource {
  hostname: string
  cookieDomain?: string
  proHost: string
  consent: boolean | null
  posthog?: { has_opted_in_capturing(): boolean; get_distinct_id(): string; get_session_id?(): string } | null
}

export function withPosthogIdentity(href: string, source: HandoffSource): string {
  try {
    if (source.consent !== true || crossSubdomainFor(source.hostname, source.cookieDomain)) return href
    const ph = source.posthog
    if (!ph || !ph.has_opted_in_capturing()) return href
    const url = new URL(href)
    if (url.hostname !== source.proHost) return href
    const distinctId = ph.get_distinct_id()
    if (typeof distinctId !== 'string' || !UUID.test(distinctId)) return href
    url.searchParams.set(HANDOFF_DISTINCT_ID, distinctId)
    const sessionId = ph.get_session_id?.()
    if (typeof sessionId === 'string' && UUID_V7.test(sessionId)) url.searchParams.set(HANDOFF_SESSION_ID, sessionId)
    else url.searchParams.delete(HANDOFF_SESSION_ID)
    return url.toString()
  } catch {
    return href
  }
}

export function startIdentityHandoff(doc: any, source: () => HandoffSource): void {
  const rewrite = (e: any) => {
    const a = e?.target?.closest?.('a[href]')
    if (!a) return
    const href = a.href
    const next = withPosthogIdentity(href, source())
    if (next !== href) a.href = next
  }
  doc.addEventListener('click', rewrite, true)
  doc.addEventListener('auxclick', rewrite, true)
}
