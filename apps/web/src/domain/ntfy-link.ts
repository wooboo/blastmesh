/**
 * Deep link that subscribes to a topic in the ntfy Android app. Android cannot
 * hand https topic links to the app, so this uses the app's own scheme.
 * https://docs.ntfy.sh/subscribe/phone/#ntfy-links
 */
export function ntfyAppLink(server: string, topic: string, displayName: string): string {
  const url = new URL(server)
  const params = new URLSearchParams({ display: displayName })
  if (url.protocol === 'http:') params.set('secure', 'false')
  return `ntfy://${url.host}/${encodeURIComponent(topic)}?${params}`
}
