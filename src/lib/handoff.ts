const PRO_ORIGIN = 'https://pro.rtk-ai.app'

export function proUrl(placement: string, path = '/'): string {
  const url = new URL(path, PRO_ORIGIN)
  url.searchParams.set('rtk_from', `oss-${placement}`)
  return url.toString()
}
