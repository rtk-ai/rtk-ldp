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

export function buildConfig(options: { host?: string; uiHost?: string; cookieless?: boolean } = {}) {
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
    cross_subdomain_cookie: true,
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
        else instance.opt_out_capturing()
      } catch {}
      flush()
    }
    instance.init(env.key, {
      ...buildConfig(env),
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
