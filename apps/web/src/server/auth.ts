import crypto from 'node:crypto'
import * as oidc from 'openid-client'
import { Schema } from 'effect'
import {
  RoleSchema,
  SessionUserSchema,
  type Role,
  type SessionUser,
} from '@/domain/schema'
import { resolveRoleFromGroups } from './rbac'

export const SESSION_COOKIE_NAME = 'blastmesh_session'
export const OIDC_FLOW_COOKIE_NAME = 'blastmesh_oidc_flow'

export interface AuthConfig {
  readonly mode: 'oidc' | 'dev'
  readonly sessionSecret: string
  readonly apiToken: string | null
  readonly devToken: string | null
  readonly devAutoLogin: boolean
  readonly oidc: {
    readonly issuerUrl: string
    readonly clientId: string
    readonly clientSecret: string | undefined
    readonly redirectUri: string
    readonly scopes: string
    readonly groupsClaim: string
    readonly adminGroup: string
    readonly ownerGroup: string
  } | null
}

let fallbackEphemeralSecret: string | null = null

export function getAuthConfig(): AuthConfig {
  const env = process.env
  const issuerUrl = env['OIDC_ISSUER_URL']?.trim()
  const clientId = env['OIDC_CLIENT_ID']?.trim()
  const redirectUri = env['OIDC_REDIRECT_URI']?.trim()
  const isOidc = Boolean(issuerUrl && clientId && redirectUri)

  const envSecret = env['SESSION_SECRET']?.trim()
  if (!envSecret && !fallbackEphemeralSecret) {
    fallbackEphemeralSecret = crypto.randomBytes(32).toString('hex')
  }
  const sessionSecret = envSecret || fallbackEphemeralSecret!

  const configuredApiToken = env['BLASTMESH_API_TOKEN']?.trim() || null
  const configuredDevToken = env['DEV_AUTH_TOKEN']?.trim()
  const devToken = isOidc
    ? null
    : configuredDevToken ||
      (env['NODE_ENV'] !== 'production' ? 'dev-local-token' : null)

  const devAutoLogin =
    !isOidc &&
    (env['DEV_AUTO_LOGIN'] === 'true' ||
      (env['NODE_ENV'] !== 'production' && env['DEV_AUTO_LOGIN'] !== 'false'))

  return {
    mode: isOidc ? 'oidc' : 'dev',
    sessionSecret,
    apiToken: configuredApiToken,
    devToken,
    devAutoLogin,
    oidc: isOidc
      ? {
          issuerUrl: issuerUrl!,
          clientId: clientId!,
          clientSecret: env['OIDC_CLIENT_SECRET']?.trim() || undefined,
          redirectUri: redirectUri!,
          scopes: env['OIDC_SCOPES']?.trim() || 'openid profile email groups',
          groupsClaim: env['OIDC_GROUPS_CLAIM']?.trim() || 'groups',
          adminGroup: env['OIDC_ADMIN_GROUP']?.trim() || 'blastmesh-admins',
          ownerGroup: env['OIDC_OWNER_GROUP']?.trim() || 'blastmesh-owners',
        }
      : null,
  }
}

function signPayload(payload: string, secret: string): string {
  const encoded = Buffer.from(payload, 'utf8').toString('base64url')
  const sig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url')
  return `${encoded}.${sig}`
}

function verifyPayload(token: string, secret: string): string | null {
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [encoded, sig] = parts
  if (!encoded || !sig) return null
  const expected = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url')
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  return Buffer.from(encoded, 'base64url').toString('utf8')
}

export function parseCookieHeader(
  header: string | null | undefined,
): Record<string, string> {
  if (!header) return {}
  const out: Record<string, string> = {}
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (key) out[key] = decodeURIComponent(val)
  }
  return out
}

export function serializeSessionCookie(
  user: SessionUser,
  secret: string,
  secure = process.env.NODE_ENV === 'production',
): string {
  const signed = signPayload(JSON.stringify(user), secret)
  const flags = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(signed)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=43200',
  ]
  if (secure) flags.push('Secure')
  return flags.join('; ')
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

export function makeDevUser(role: Role): SessionUser {
  switch (role) {
    case 'admin':
      return {
        sub: 'dev-admin',
        name: 'Dev Admin',
        email: 'admin@blastmesh.local',
        role: 'admin',
        groups: ['blastmesh-admins', 'team-retail-channels', 'team-payments'],
        authMode: 'dev',
      }
    case 'component_owner':
      return {
        sub: 'dev-owner',
        name: 'Payments Owner',
        email: 'owner@blastmesh.local',
        role: 'component_owner',
        groups: ['blastmesh-owners', 'team-payments', 'team-cards'],
        authMode: 'dev',
      }
    case 'user':
      return {
        sub: 'dev-viewer',
        name: 'Channel Engineer',
        email: 'viewer@blastmesh.local',
        role: 'user',
        groups: ['team-retail-channels'],
        authMode: 'dev',
      }
  }
}

export function resolveSessionFromHeaders(
  headers: Headers,
  config: AuthConfig = getAuthConfig(),
): SessionUser | null {
  const cookies = parseCookieHeader(headers.get('cookie'))
  const rawCookie = cookies[SESSION_COOKIE_NAME]
  if (rawCookie) {
    const verified = verifyPayload(rawCookie, config.sessionSecret)
    if (verified) {
      try {
        const parsed = JSON.parse(verified) as unknown
        return Schema.decodeUnknownSync(SessionUserSchema)(parsed)
      } catch {
        // invalid cookie payload
      }
    }
  }

  // Service API bearer token support (works in both OIDC and dev modes for external probes/integrations)
  const authHeader = headers.get('authorization')
  if (authHeader?.startsWith('Bearer ')) {
    const provided = authHeader.slice('Bearer '.length).trim()
    if (config.apiToken) {
      const a = Buffer.from(provided)
      const b = Buffer.from(config.apiToken)
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return {
          sub: 'api-token',
          name: 'API Service',
          email: null,
          role: 'admin',
          groups: ['blastmesh-admins'],
          authMode: config.mode,
        }
      }
    }

    // Dev bearer token support (never active in OIDC mode)
    if (config.mode === 'dev' && config.devToken) {
      const a = Buffer.from(provided)
      const b = Buffer.from(config.devToken)
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        const requestedRole = headers.get('x-dev-role') ?? 'admin'
        const role = Schema.decodeUnknownSync(RoleSchema)(
          requestedRole === 'admin' ||
            requestedRole === 'component_owner' ||
            requestedRole === 'user'
            ? requestedRole
            : 'admin',
        )
        return makeDevUser(role)
      }
    }
  }

  // Convenience local dev auto-login (off in production and when OIDC is enabled)
  if (config.devAutoLogin) {
    const explicitSignOut = cookies['blastmesh_signed_out'] === '1'
    if (!explicitSignOut) {
      return makeDevUser('admin')
    }
  }

  return null
}

/**
 * True for a request that may report a check-in: an admin session or API token, or
 * BLASTMESH_CHECKIN_TOKEN. That token is only looked at here, so jobs that hold it
 * cannot change anything else.
 */
export function canReportCheckin(
  headers: Headers,
  config: AuthConfig = getAuthConfig(),
): boolean {
  const expected = process.env['BLASTMESH_CHECKIN_TOKEN']?.trim()
  const authHeader = headers.get('authorization')
  if (expected && authHeader?.startsWith('Bearer ')) {
    const a = Buffer.from(authHeader.slice('Bearer '.length).trim())
    const b = Buffer.from(expected)
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true
  }
  return resolveSessionFromHeaders(headers, config)?.role === 'admin'
}

// --- OIDC helpers ---

let cachedOidcConfig: oidc.Configuration | null = null

async function getOidcClient(config: AuthConfig): Promise<oidc.Configuration> {
  if (!config.oidc) {
    throw new Error('OIDC is not configured')
  }
  if (cachedOidcConfig) return cachedOidcConfig
  const clientAuth = config.oidc.clientSecret
    ? oidc.ClientSecretPost(config.oidc.clientSecret)
    : oidc.None()
  cachedOidcConfig = await oidc.discovery(
    new URL(config.oidc.issuerUrl),
    config.oidc.clientId,
    undefined,
    clientAuth,
  )
  return cachedOidcConfig
}

export async function startOidcLogin(
  config: AuthConfig = getAuthConfig(),
): Promise<{ redirectUrl: string; flowCookie: string }> {
  if (!config.oidc) {
    throw new Error('OIDC is not configured')
  }
  const client = await getOidcClient(config)
  const codeVerifier = oidc.randomPKCECodeVerifier()
  const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier)
  const state = oidc.randomState()

  const authUrl = oidc.buildAuthorizationUrl(client, {
    redirect_uri: config.oidc.redirectUri,
    scope: config.oidc.scopes,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  })

  const flowSigned = signPayload(
    JSON.stringify({ codeVerifier, state }),
    config.sessionSecret,
  )
  const isHttps = config.oidc.redirectUri.startsWith('https://')
  const flowCookie = `${OIDC_FLOW_COOKIE_NAME}=${encodeURIComponent(flowSigned)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${isHttps ? '; Secure' : ''}`

  return { redirectUrl: authUrl.href, flowCookie }
}

/**
 * Reconstruct the external callback URL from the configured OIDC_REDIRECT_URI
 * plus the incoming query string so reverse proxies terminating TLS (sending
 * plain http:// to the Node server) never cause a redirect_uri scheme mismatch.
 */
export function buildCanonicalOidcCallbackUrl(
  incomingUrl: URL,
  configuredRedirectUri: string,
): URL {
  const canonical = new URL(configuredRedirectUri)
  canonical.search = incomingUrl.search
  return canonical
}

export async function completeOidcCallback(
  requestUrl: URL,
  headers: Headers,
  config: AuthConfig = getAuthConfig(),
): Promise<SessionUser> {
  if (!config.oidc) {
    throw new Error('OIDC is not configured')
  }
  const cookies = parseCookieHeader(headers.get('cookie'))
  const rawFlow = cookies[OIDC_FLOW_COOKIE_NAME]
  if (!rawFlow) {
    throw new Error('Missing OIDC flow state cookie')
  }
  const verified = verifyPayload(rawFlow, config.sessionSecret)
  if (!verified) {
    throw new Error('Invalid OIDC flow state cookie')
  }
  const { codeVerifier, state } = JSON.parse(verified) as {
    codeVerifier: string
    state: string
  }

  const client = await getOidcClient(config)
  const canonicalCallbackUrl = buildCanonicalOidcCallbackUrl(
    requestUrl,
    config.oidc.redirectUri,
  )
  const tokens = await oidc.authorizationCodeGrant(
    client,
    canonicalCallbackUrl,
    {
      pkceCodeVerifier: codeVerifier,
      expectedState: state,
    },
  )

  const claims = tokens.claims()
  if (!claims?.sub) {
    throw new Error('OIDC ID token missing sub claim')
  }

  const rawGroups = claims[config.oidc.groupsClaim]
  const groups = Array.isArray(rawGroups)
    ? rawGroups.filter((g): g is string => typeof g === 'string')
    : []

  const role = resolveRoleFromGroups(groups, {
    adminGroup: config.oidc.adminGroup,
    ownerGroup: config.oidc.ownerGroup,
  })

  const displayName =
    (typeof claims.name === 'string' && claims.name) ||
    (typeof claims.preferred_username === 'string' &&
      claims.preferred_username) ||
    claims.sub

  const email = typeof claims.email === 'string' ? claims.email : null

  return {
    sub: claims.sub,
    name: displayName,
    email,
    role,
    groups,
    authMode: 'oidc',
  }
}
