import { startTracking, startIdentityHandoff, DEFAULT_HOST, DEFAULT_UI_HOST } from './posthog.ts'
import { startClickTracking } from './clicks.ts'
import { track, analyticsConsent } from './track.ts'
import { PRO_URL } from '../lib/handoff.ts'

startClickTracking(document, track)
startIdentityHandoff(document, () => ({
  hostname: location.hostname,
  cookieDomain: import.meta.env.PUBLIC_COOKIE_DOMAIN ?? '',
  proHost: new URL(PRO_URL).hostname,
  consent: analyticsConsent(),
  posthog: (globalThis as any).__rtkPosthog ?? null,
}))

startTracking({
  key: import.meta.env.PUBLIC_POSTHOG_KEY,
  host: import.meta.env.PUBLIC_POSTHOG_HOST || DEFAULT_HOST,
  uiHost: import.meta.env.PUBLIC_POSTHOG_UI_HOST || DEFAULT_UI_HOST,
  cookieless: import.meta.env.PUBLIC_POSTHOG_COOKIELESS === 'true',
  cookieDomain: import.meta.env.PUBLIC_COOKIE_DOMAIN ?? '',
  win: window,
  doc: document,
  load: async () => (await import('posthog-js')).default as any,
})
