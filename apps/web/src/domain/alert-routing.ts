import {
  DEFAULT_ALERT_TIMING,
  type AlertComponent,
  type AlertEvaluation,
  type AlertTiming,
  type IncidentCause,
  type IncidentState,
  type IncidentTold,
  type OpenIncident,
  type ToldCause,
} from './alerts'
import {
  ALERT_SEVERITIES,
  SEVERITY_LABELS,
  compareSeverity,
  maxSeverity,
  type AlertSeverity,
} from './severity'

/** The recipient defined by the server environment; it also gets everything unowned. */
export const DEFAULT_RECIPIENT_ID = 'default'

export interface AlertRecipient {
  readonly id: string
  readonly name: string
  readonly groups: ReadonlyArray<string>
}

export interface AlertMessage {
  readonly title: string
  readonly body: string
  readonly severity: AlertSeverity
}

export interface RecipientMessage {
  readonly recipientId: string
  readonly message: AlertMessage
}

type SectionKind = 'down' | 'update' | 'reminder' | 'recovered'

interface Section {
  readonly kind: SectionKind
  readonly startedAt: string
  /** Causes the recipient owns, root causes first. */
  readonly own: ReadonlyArray<IncidentCause>
  readonly foreign: ReadonlyArray<AlertComponent>
  /** The recipient's own components hit by somebody else's causes. */
  readonly ownAffected: ReadonlyArray<AlertComponent>
  /** Update: known causes that recovered meanwhile. Recovery: everything that is back. */
  readonly back: ReadonlyArray<AlertComponent>
  /** Update: what the incident was already known for. */
  readonly known: ReadonlyArray<AlertComponent>
}

const SEVERITY_ICONS = { critical: '🔴', warning: '🟠', info: '🔵' } as const
const MAX_NAMES = 8
const MAX_REASON = 200

function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} h ${minutes % 60} min`
  return `${Math.floor(hours / 24)} d ${hours % 24} h`
}

function formatTime(iso: string, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat('sv-SE', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(iso))
}

function listNames(items: ReadonlyArray<string>, max = MAX_NAMES): string {
  const more = items.length - max
  return `${items.slice(0, max).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

function uniqueByKey<T extends { readonly key: string }>(
  items: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return [...new Map(items.map((i) => [i.key, i])).values()]
}

const refOf = ({ key, name, ownerGroup }: AlertComponent): AlertComponent => ({
  key,
  name,
  ownerGroup,
})

const toldOf = (c: IncidentCause): ToldCause => ({
  ...refOf(c),
  severity: c.severity,
})

/** Who owns what. A group nobody covers falls back to the default recipient. */
function createOwnership(recipients: ReadonlyArray<AlertRecipient>) {
  const covered = new Set(recipients.flatMap((r) => r.groups))
  const isUncovered = (c: AlertComponent) =>
    c.ownerGroup !== null && !covered.has(c.ownerGroup)
  const defaultName =
    recipients.find((r) => r.id === DEFAULT_RECIPIENT_ID)?.name ?? 'default'
  return {
    owns: (r: AlertRecipient, c: AlertComponent) =>
      (c.ownerGroup !== null && r.groups.includes(c.ownerGroup)) ||
      (r.id === DEFAULT_RECIPIENT_ID && (c.ownerGroup === null || isUncovered(c))),
    withOwner: (c: AlertComponent) =>
      `${c.name} (owner ${c.ownerGroup ?? defaultName})`,
    withGap: (c: AlertComponent) =>
      isUncovered(c) ? `${c.name} (no recipient for ${c.ownerGroup})` : c.name,
  }
}
type Ownership = ReturnType<typeof createOwnership>

function renderMessage(
  unsorted: ReadonlyArray<Section>,
  ownership: Ownership,
  recipient: AlertRecipient,
  nowMs: number,
  timeZone: string | undefined,
): AlertMessage {
  const severityOf = (s: Section) => maxSeverity(s.own.map((c) => c.severity))
  // A long message is cut at the end, so the most serious news comes first.
  const sections = [...unsorted].sort((a, b) =>
    compareSeverity(severityOf(a), severityOf(b)),
  )
  const titles: Array<string> = []
  const lines: Array<string> = []
  const context: Array<AlertComponent> = []
  const age = (iso: string) => formatDuration(nowMs - Date.parse(iso))
  const names = (items: ReadonlyArray<AlertComponent>, max?: number) =>
    listNames(items.map((i) => i.name), max)
  const addTitle = (label: string, items: ReadonlyArray<AlertComponent>) => {
    if (items.length > 0) titles.push(`${label}: ${names(uniqueByKey(items), 2)}`)
  }

  const owned = (kind: SectionKind) =>
    sections.filter((s) => s.kind === kind).flatMap((s) => s.own)
  for (const severity of ALERT_SEVERITIES) {
    const label = SEVERITY_LABELS[severity]
    const icon = SEVERITY_ICONS[severity]
    const pick = (kind: SectionKind) =>
      owned(kind).filter((c) => c.severity === severity)
    addTitle(`${icon} ${label}`, pick('down'))
    addTitle(`${icon} Also ${label.toLowerCase()}`, pick('update'))
    addTitle(`⏰ Still ${label.toLowerCase()}`, pick('reminder'))
  }
  addTitle(
    '🟡 Affected',
    sections.filter((s) => s.own.length === 0).flatMap((s) => s.ownAffected),
  )
  addTitle(
    '✅ Recovered',
    sections.filter((s) => s.kind === 'recovered').flatMap((s) => s.back),
  )

  for (const s of sections) {
    if (s.kind === 'recovered') {
      for (const c of s.back) {
        const label = ownership.owns(recipient, c) ? c.name : ownership.withOwner(c)
        lines.push(`✅ ${label} is back`)
      }
      lines.push(`   incident lasted ${age(s.startedAt)}`)
      continue
    }
    if (s.own.length === 0) {
      const causes = s.foreign.map(ownership.withOwner)
      const verb = s.ownAffected.length === 1 ? 'is' : 'are'
      lines.push(
        `🟡 Your ${names(s.ownAffected)} ${verb} affected by ${listNames(causes, 3)}`,
      )
      continue
    }
    const hasRoot = s.own.some((c) => c.root)
    for (const cause of s.own) {
      const nested = hasRoot && !cause.root
      const icon = SEVERITY_ICONS[cause.severity]
      const reason = cause.reason.slice(0, MAX_REASON)
      lines.push(`${nested ? `   ↳ ${icon}` : icon} ${ownership.withGap(cause)}: ${reason}`)
      lines.push(`${nested ? '   ' : ''}   since ${formatTime(cause.since, timeZone)} (${age(cause.since)})`)
    }
    const ownKeys = new Set(s.own.map((c) => c.key))
    const rest = (pick: (c: IncidentCause) => ReadonlyArray<AlertComponent>) =>
      uniqueByKey(s.own.flatMap(pick)).filter((c) => !ownKeys.has(c.key))
    const downWithIt = rest((c) => c.downWithIt)
    const affected = rest((c) => c.affected)
    if (downWithIt.length > 0) lines.push(`   down with it: ${names(downWithIt)}`)
    if (affected.length > 0) lines.push(`   affects: ${names(affected)}`)
    if (s.known.length > 0) lines.push(`   same incident as ${names(s.known, 3)}`)
    if (s.back.length > 0) lines.push(`   recovered meanwhile: ${names(s.back, 3)}`)
    context.push(...s.foreign)
  }
  if (context.length > 0) {
    const others = uniqueByKey(context).map(ownership.withOwner)
    lines.push(`Also down: ${listNames(others, 3)}`)
  }

  return {
    title: titles.join(' · '),
    body: lines.join('\n'),
    // Recoveries and other people's outages are only information.
    severity: maxSeverity(sections.map(severityOf)),
  }
}

/**
 * Decides what each recipient hears after an evaluation: at most one message per
 * recipient, about the causes they own or, failing that, their affected components.
 * Returns the incidents to save, with what every recipient has been told.
 */
export function routeAlerts(params: {
  readonly evaluation: AlertEvaluation
  readonly recipients: ReadonlyArray<AlertRecipient>
  readonly nowMs: number
  readonly timing?: AlertTiming
  readonly timeZone?: string | undefined
}): {
  readonly incidents: ReadonlyArray<IncidentState>
  readonly messages: ReadonlyArray<RecipientMessage>
} {
  const { evaluation, recipients, nowMs } = params
  const timing = params.timing ?? DEFAULT_ALERT_TIMING
  const nowIso = new Date(nowMs).toISOString()
  const ownership = createOwnership(recipients)
  const sections = new Map<string, Array<Section>>()
  const add = (r: AlertRecipient, section: Section) =>
    sections.set(r.id, [...(sections.get(r.id) ?? []), section])

  const routeOpen = (
    incident: OpenIncident,
    recipient: AlertRecipient,
    told: IncidentTold | undefined,
  ): IncidentTold | undefined => {
    const { causes, state } = incident
    const mine = (c: AlertComponent) => ownership.owns(recipient, c)
    const own = causes.filter(mine)
    const foreign = causes.filter((c) => !mine(c))
    const causeKeys = new Set(causes.map((c) => c.key))
    const hits = (list: ReadonlyArray<IncidentCause>) =>
      uniqueByKey(list.flatMap((c) => [...c.downWithIt, ...c.affected])).filter(
        (c) => mine(c) && !causeKeys.has(c.key),
      )
    if (own.length === 0 && hits(foreign).length === 0) {
      return told ? { ...told, updateDueAt: null } : undefined
    }

    const tellNow = (kind: SectionKind, news: ReadonlyArray<IncidentCause>) => {
      const ownNews = news.filter(mine)
      const stillDown = new Set(
        evaluation.states
          .filter((s) => s.incidentId === state.id && s.recoveringSince === null)
          .map((s) => s.key),
      )
      const isUpdate = kind === 'update'
      const newKeys = new Set(news.map((c) => c.key))
      const before = (told?.causes ?? []).filter((c) => !newKeys.has(c.key))
      const foreignNews = news.filter((c) => !mine(c))
      add(recipient, {
        kind,
        startedAt: state.startedAt,
        own: ownNews,
        foreign: foreignNews.map(refOf),
        ownAffected: hits(foreignNews),
        known: isUpdate ? before.filter((c) => stillDown.has(c.key)) : [],
        back: isUpdate
          ? before.filter(
              (c) =>
                !stillDown.has(c.key) && evaluation.observedKeys.has(c.key),
            )
          : [],
      })
      return {
        recipientId: recipient.id,
        // Causes reported as recovered leave the list; ones that are only hidden
        // behind a new upstream cause stay, so they are not announced again.
        causes: uniqueByKey([
          ...before.filter((c) => !isUpdate || stillDown.has(c.key)),
          ...causes.map(toldOf),
        ]),
        affected: [
          ...new Set([...(told?.affected ?? []), ...hits(causes).map((c) => c.key)]),
        ],
        lastNotifiedAt: nowIso,
        updateDueAt: null,
      }
    }

    if (!told) return tellNow('down', causes)

    const knownCauses = new Map(
      told.causes.map((c) => [c.key, c.severity ?? 'critical']),
    )
    const knownAffected = new Set([...told.affected, ...knownCauses.keys()])
    // A known cause is news again when it becomes more serious.
    const isNews = ({ key, severity }: IncidentCause) => {
      const before = knownCauses.get(key)
      return before === undefined || compareSeverity(severity, before) < 0
    }
    const news = causes.filter(
      (c) =>
        isNews(c) &&
        (mine(c) || hits([c]).some((h) => !knownAffected.has(h.key))),
    )
    if (news.length > 0) {
      const dueAt =
        told.updateDueAt ?? new Date(nowMs + timing.updateMs).toISOString()
      if (Date.parse(dueAt) > nowMs) return { ...told, updateDueAt: dueAt }
      return tellNow('update', news)
    }
    const lasting = causes.some((c) => c.severity !== 'info')
    if (lasting && nowMs - Date.parse(told.lastNotifiedAt) >= timing.reminderMs) {
      return tellNow('reminder', causes)
    }
    return { ...told, updateDueAt: null }
  }

  const incidents = evaluation.open.map((incident): IncidentState => {
    const told = new Map(incident.state.told.map((t) => [t.recipientId, t]))
    for (const r of recipients) {
      const next = routeOpen(incident, r, told.get(r.id))
      if (next) told.set(r.id, next)
    }
    return { ...incident.state, told: [...told.values()] }
  })

  for (const incident of evaluation.closed) {
    for (const r of recipients) {
      const told = incident.told.find((t) => t.recipientId === r.id)
      // A component that was muted or deleted did not recover.
      const known = (told?.causes ?? []).filter((c) =>
        evaluation.observedKeys.has(c.key),
      )
      const own = known.filter((c) => ownership.owns(r, c))
      const back = own.length > 0 ? own : known
      if (back.length === 0) continue
      add(r, {
        kind: 'recovered',
        startedAt: incident.startedAt,
        own: [],
        foreign: [],
        ownAffected: [],
        known: [],
        back,
      })
    }
  }

  return {
    incidents,
    messages: recipients.flatMap((r) => {
      const list = sections.get(r.id)
      if (!list) return []
      return [
        {
          recipientId: r.id,
          message: renderMessage(list, ownership, r, nowMs, params.timeZone),
        },
      ]
    }),
  }
}
