export const PRO_URL = (import.meta.env?.PUBLIC_PRO_URL || 'https://pro.rtk-ai.app').replace(/\/+$/, '')

export function proUrl(placement: string, path = '/', base = PRO_URL): string {
  const url = new URL(path, base)
  url.searchParams.set('rtk_from', `oss-${placement}`)
  return url.toString()
}
