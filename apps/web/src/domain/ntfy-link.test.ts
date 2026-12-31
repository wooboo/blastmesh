import { describe, expect, it } from 'vitest'
import { ntfyAppLink } from './ntfy-link'

describe('ntfyAppLink', () => {
  it('links to the topic in the Android app', () => {
    expect(ntfyAppLink('https://ntfy.sh/', 'my-topic', 'My Alerts')).toBe(
      'ntfy://ntfy.sh/my-topic?display=My+Alerts',
    )
  })

  it('keeps the port and marks a server without TLS', () => {
    expect(ntfyAppLink('http://ntfy.example.com:8080/', 'my-topic', 'Alerts')).toBe(
      'ntfy://ntfy.example.com:8080/my-topic?display=Alerts&secure=false',
    )
  })
})
