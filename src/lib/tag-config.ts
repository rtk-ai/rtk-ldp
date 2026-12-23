export const SITE_GA_ID = 'G-G4YK0ST6ZW'

export interface TagConfig {
  site: 'pro' | 'www'
  api: string
  cookieDomain: string
  privacyUrl: string
  gaSite: string
  gaShared: string
  googleAds: string
  googleAdsSignupLabel: string
  linkedinPartnerId: string
  linkedinConversions: Record<string, number>
  redditPixelId: string
  xPixelId: string
  xEvents: Record<string, string>
}

type Env = Record<string, string | undefined>

const value = (env: Env, key: string) => (env[key] ?? '').trim()

export function parseEventMap(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of (raw ?? '').split(',')) {
    const at = entry.indexOf(':')
    if (at < 1) continue
    const name = entry.slice(0, at).trim()
    const id = entry.slice(at + 1).trim()
    if (/^[a-z_]+$/.test(name) && id) out[name] = id
  }
  return out
}

function numericMap(map: Record<string, string>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [name, id] of Object.entries(map)) if (/^\d+$/.test(id)) out[name] = Number(id)
  return out
}

export function tagConfig(env: Env, proUrl: string): TagConfig {
  return {
    site: 'www',
    api: value(env, 'PUBLIC_CHECKOUT_API_URL'),
    cookieDomain: value(env, 'PUBLIC_COOKIE_DOMAIN'),
    privacyUrl: `${proUrl}/privacy`,
    gaSite: value(env, 'PUBLIC_GA_SITE_ID') || SITE_GA_ID,
    gaShared: value(env, 'PUBLIC_GA_SHARED_ID'),
    googleAds: value(env, 'PUBLIC_GOOGLE_ADS_ID'),
    googleAdsSignupLabel: value(env, 'PUBLIC_GOOGLE_ADS_SIGNUP_LABEL'),
    linkedinPartnerId: value(env, 'PUBLIC_LINKEDIN_PARTNER_ID'),
    linkedinConversions: numericMap(parseEventMap(env.PUBLIC_LINKEDIN_CONVERSIONS)),
    redditPixelId: value(env, 'PUBLIC_REDDIT_PIXEL_ID'),
    xPixelId: value(env, 'PUBLIC_X_PIXEL_ID'),
    xEvents: parseEventMap(env.PUBLIC_X_EVENTS),
  }
}

export function tagScript(config: TagConfig, head: string): string {
  const json = JSON.stringify(config).replace(/</g, '\\u003c')
  return `window.rtkTagConfig=${json};\n${head}`
}
