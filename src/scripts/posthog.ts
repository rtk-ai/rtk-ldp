export const CONSENT_KEY = 'rtk-consent'
export const CONSENT_EVENT = 'rtk-consent-change'
export const TRACK_EVENT = 'rtk-track'
export const DEFAULT_HOST = 'https://eu.i.posthog.com'
export const PROD_HOSTNAME = 'www.rtk-ai.app'

export interface PostHogLike {
  init(key: string, options: Record<string, unknown>): unknown
  register(properties: Record<string, unknown>): void
  capture(event: string, properties?: Record<string, unknown>, options?: Record<string, unknown>): unknown
  opt_in_capturing(options?: { captureProperties?: Record<string, unknown> }): void
  has_opted_in_capturing(): boolean
  opt_out_capturing(): void
}

export interface TrackerEnv {
  key?: string
  host?: string
  win: any
  doc: any
  load: () => Promise<PostHogLike>
}

type CapturedEvent = { properties?: Record<string, unknown> } | null

export function withProperties(fixed: Record<string, unknown>) {
  return (event: CapturedEvent): CapturedEvent => {
    if (event) event.properties = { ...event.properties, ...fixed }
    return event
  }
}

export function buildConfig(host: string) {
  return {
    api_host: host,
    defaults: '2026-08-30',
    cookieless_mode: 'on_reject',
    opt_out_capturing_by_default: true,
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
    cross_subdomain_cookie: true,
    custom_campaign_params: ['rtk_from'],
  }
}

export function environmentFor(hostname: string): 'prod' | 'nonprod' {
  return hostname === PROD_HOSTNAME ? 'prod' : 'nonprod'
}

export function storedConsent(win: any): string | null {
  try {
    return win.localStorage.getItem(CONSENT_KEY)
  } catch {
    return null
  }
}

export function applyConsent(ph: PostHogLike, value: unknown, properties: Record<string, unknown> = {}) {
  try {
    if (value === 'granted') {
      if (!ph.has_opted_in_capturing()) ph.opt_in_capturing({ captureProperties: properties })
    }
    else ph.opt_out_capturing()
  } catch {}
}

function handoffPayload(target: any) {
  const a = target && typeof target.closest === 'function' ? target.closest('a[href]') : null
  if (!a) return null
  try {
    const url = new URL(a.getAttribute('href') ?? a.href)
    const from = url.searchParams.get('rtk_from')
    if (url.hostname !== 'pro.rtk-ai.app' || !from || !from.startsWith('oss-')) return null
    return { event: 'pro_handoff_click', properties: { placement: from.slice(4) }, beacon: true }
  } catch {
    return null
  }
}

export function clickPayload(target: any): { event: string; properties: Record<string, string>; beacon: boolean } | null {
  const el = target && typeof target.closest === 'function' ? target.closest('[data-ph-event]') : null
  if (!el) return handoffPayload(target)
  const data = el.dataset ?? {}
  const event = data.phEvent
  if (!event) return null
  const properties: Record<string, string> = {}
  if (data.phPlacement) properties.placement = data.phPlacement
  if (data.phMethod) properties.method = data.phMethod
  const beacon = typeof el.tagName === 'string' && el.tagName.toUpperCase() === 'A'
  return { event, properties, beacon }
}

export async function startTracking(env: TrackerEnv): Promise<boolean> {
  if (!env.key) return false
  const win = env.win
  let ph: PostHogLike | null = null
  let latest: unknown
  let changed = false
  const superProperties = {
    surface: 'oss',
    environment: environmentFor(win.location?.hostname ?? ''),
    schema_version: 1,
  }
  win.addEventListener(CONSENT_EVENT, (e: any) => {
    latest = e?.detail
    changed = true
    if (ph) applyConsent(ph, latest, superProperties)
  })
  try {
    const instance = await env.load()
    const config = {
      ...buildConfig(env.host || DEFAULT_HOST),
      before_send: withProperties(superProperties),
      loaded: (loaded: PostHogLike) => {
        loaded.register(superProperties)
        if (changed) applyConsent(loaded, latest, superProperties)
        else if (storedConsent(win) === 'granted') applyConsent(loaded, 'granted', superProperties)
      },
    }
    instance.init(env.key, config)
    ph = instance
    win.addEventListener(TRACK_EVENT, (e: any) => {
      const d = e?.detail
      if (d && typeof d.event === 'string') {
        try { instance.capture(d.event, d.properties ?? {}) } catch {}
      }
    })
    env.doc.addEventListener('click', (e: any) => {
      const p = clickPayload(e?.target)
      if (!p) return
      try {
        instance.capture(p.event, p.properties, p.beacon ? { transport: 'sendBeacon' } : undefined)
      } catch {}
    }, true)
    return true
  } catch {
    return false
  }
}
