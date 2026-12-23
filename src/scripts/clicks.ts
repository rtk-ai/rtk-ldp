import { PRO_URL } from '../lib/handoff.ts'
import type { CaptureOptions, Params } from './track.ts'

export interface Click { event: string; properties: Params; options?: CaptureOptions }

const beacon = (el: any): CaptureOptions | undefined =>
  typeof el?.tagName === 'string' && el.tagName.toUpperCase() === 'A' ? { transport: 'sendBeacon' } : undefined

function hostOf(href: string | null | undefined, base: string): string | null {
  if (!href) return null
  try {
    const url = new URL(href, base)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname : null
  } catch {
    return null
  }
}

function placementOf(el: any): string {
  const tagged = el.closest?.('[data-ph-placement]')
  if (tagged?.dataset?.phPlacement) return tagged.dataset.phPlacement
  if (el.closest?.('nav, header')) return 'nav'
  if (el.closest?.('footer')) return 'footer'
  const section = el.closest?.('section[id]')
  if (section?.id) return section.id
  return 'page'
}

function handoff(a: any, proHost: string): Click | null {
  try {
    const url = new URL(a.getAttribute('href') ?? a.href)
    const from = url.searchParams.get('rtk_from')
    if (url.hostname !== proHost || !from || !from.startsWith('oss-')) return null
    return { event: 'pro_handoff_click', properties: { placement: from.slice(4) }, options: { transport: 'sendBeacon' } }
  } catch {
    return null
  }
}

export function clickPayloads(target: any, env: { base: string; lang: string; proUrl?: string }): Click[] {
  if (!target || typeof target.closest !== 'function') return []
  const proHost = new URL(env.proUrl ?? PRO_URL).hostname
  const out: Click[] = []
  const copy = target.closest('.lp3-copy-btn')
  if (copy) {
    const properties: Params = { command: copy.dataset?.copy ?? '' }
    if (copy.dataset?.phMethod) properties.method = copy.dataset.phMethod
    out.push({ event: 'install_copy', properties })
    return out
  }
  const tagged = target.closest('[data-ph-event]')
  if (tagged?.dataset?.phEvent) {
    const properties: Params = {}
    if (tagged.dataset.phPlacement) properties.placement = tagged.dataset.phPlacement
    if (tagged.dataset.phMethod) properties.method = tagged.dataset.phMethod
    out.push({ event: tagged.dataset.phEvent, properties, options: beacon(tagged) })
    return out
  }
  const a = target.closest('a[href]')
  if (!a) return out
  const lang = a.getAttribute?.('hreflang')
  if (lang && a.closest?.('.is-lang, .lp3-drawer-lang')) {
    const from = (env.lang || 'en').toLowerCase()
    const to = lang.toLowerCase()
    if (from !== to) out.push({ event: 'language_switch', properties: { from, to }, options: { transport: 'sendBeacon' } })
    return out
  }
  const fromPro = handoff(a, proHost)
  if (fromPro) return [fromPro]
  const host = hostOf(a.getAttribute?.('href') ?? a.href, env.base)
  const own = hostOf(env.base, env.base)
  if (!host || host === own || host === proHost || host === 'github.com' || host.endsWith('.github.com')) return out
  out.push({ event: 'outbound_click', properties: { host, placement: placementOf(a) }, options: { transport: 'sendBeacon' } })
  return out
}

export function startClickTracking(doc: any, send: (event: string, params: Params, options?: CaptureOptions) => void): void {
  doc.addEventListener(
    'click',
    (e: any) => {
      for (const p of clickPayloads(e?.target, { base: doc.location?.href ?? '', lang: doc.documentElement?.lang ?? 'en' })) {
        try {
          send(p.event, p.properties, p.options)
        } catch {}
      }
    },
    true,
  )
}
