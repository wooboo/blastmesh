import { describe, expect, it } from 'vitest'
import { routeAlerts, type AlertRecipient } from './alert-routing'
import { ALERTS_MUTED_TAG, defaultAlertLevel, JOB_TAGS } from './alert-tags'
import {
  DEFAULT_ALERT_TIMING,
  PROBE_SILENT_KEY,
  evaluateAlerts,
  isCheckinOverdue,
  type AlertMesh,
  type AlertState,
  type IncidentState,
} from './alerts'
import type { DependencyImpact } from './impact'
import type { ComponentItem } from './schema'
import type { AlertSeverity } from './severity'

const T0 = Date.parse('2030-01-01T00:00:00.000Z')
const MIN = 60_000
const HOUR = 60 * MIN

const ALL: AlertRecipient = { id: 'default', name: 'Default', groups: [] }

type Edge = readonly [string, string, DependencyImpact?]

/** Drives the engine like the server loop does, one evaluation at a time. */
class Mesh {
  now = T0
  down = new Set<string>()
  muted = new Set<string>()
  maintenance = new Set<string>()
  critical = new Set<string>()
  /** Failing jobs: component id to job id. */
  failingJobs = new Map<string, string>()
  /** Levels of tags that differ from their default. */
  levels: Record<string, AlertSeverity | null> = {}
  /** Tags of components by a schedule or a rule. */
  activeTags: Record<string, Array<string>> = {}
  /** Extra custom fields by component id. */
  fields: Record<string, Record<string, string | number>> = {}
  owners: Record<string, string> = {}
  recipients: ReadonlyArray<AlertRecipient> = [ALL]
  states: ReadonlyArray<AlertState> = []
  incidents: ReadonlyArray<IncidentState> = []
  private ids = 0

  constructor(
    readonly nodes: Array<string>,
    readonly edges: Array<Edge> = [],
  ) {}

  private graph(): AlertMesh {
    const iso = new Date(T0).toISOString()
    const tag = (slug: string) => ({
      id: slug,
      graphId: 'g',
      scope: 'node' as const,
      slug,
      name: slug,
      description: '',
      color: null,
      lineWidth: null,
      lineStyle: null,
      animationType: null,
      computedRule: null,
      alertLevel: slug in this.levels ? this.levels[slug]! : defaultAlertLevel(slug),
      createdAt: iso,
      updatedAt: iso,
    })
    return {
      components: this.nodes.map(
        (id): ComponentItem => ({
          id,
          slug: id,
          name: id,
          team: 'Team',
          ownerGroup: this.owners[id] ?? null,
          description: '',
          tier: 1,
          posX: null,
          posY: null,
          tagIds: [
            ...(this.down.has(id) ? ['probe.status.down'] : []),
            ...(this.muted.has(id) ? [ALERTS_MUTED_TAG] : []),
            ...(this.critical.has(id) ? ['critical'] : []),
          ],
          customFields: {
            ...this.fields[id],
            ...(this.failingJobs.has(id) && {
              [`checkin.${this.failingJobs.get(id)}.max_age_minutes`]: 60,
              [`checkin.${this.failingJobs.get(id)}.last_status`]: 'fail',
              [`checkin.${this.failingJobs.get(id)}.message`]: 'exit 1',
            }),
          },
          createdAt: iso,
          updatedAt: iso,
        }),
      ),
      dependencies: this.edges.map(([sourceId, targetId, impact], i) => ({
        id: `e${i}`,
        graphId: 'g',
        sourceId,
        targetId,
        impact: impact ?? 'hard',
        impactDescription: '',
        tagIds: [],
        computedTagIds: [],
        customFields: {},
        createdAt: iso,
        updatedAt: iso,
      })),
      tags: [
        'probe.status.down',
        ALERTS_MUTED_TAG,
        'critical',
        ...Object.keys(JOB_TAGS),
        'legacy',
      ].map(tag),
      events: [...this.maintenance].map((componentId) => ({
        id: `evt-${componentId}`,
        componentId,
        kind: 'planned_downtime' as const,
        severity: 'down' as const,
        status: 'scheduled' as const,
        title: 'Upgrade',
        description: '',
        startsAt: iso,
        endsAt: null,
        createdBy: null,
        createdAt: iso,
        updatedAt: iso,
      })),
      tagSchedules: [],
      tagScheduleEval: { activeTagIdsByComponent: this.activeTags },
      computedTags: { nodeTagIdsByComponent: {} },
    } as unknown as AlertMesh
  }

  tick() {
    const evaluation = evaluateAlerts({
      mesh: this.graph(),
      // A JSON round trip stands in for the database, so every test covers restarts.
      previous: JSON.parse(JSON.stringify(this.states)),
      incidents: JSON.parse(JSON.stringify(this.incidents)),
      nowMs: this.now,
      newId: () => `inc-${++this.ids}`,
    })
    const { incidents, messages } = routeAlerts({
      evaluation,
      recipients: this.recipients,
      nowMs: this.now,
      timeZone: 'UTC',
    })
    this.states = evaluation.states
    this.incidents = incidents
    return messages.map((m) => ({ to: m.recipientId, ...m.message }))
  }

  /** Evaluates every 15 s and returns everything sent on the way. */
  run(ms: number) {
    const sent = [...this.tick()]
    for (const end = this.now + ms; this.now < end; ) {
      this.now += 15_000
      sent.push(...this.tick())
    }
    return sent
  }
}

const titles = (sent: ReadonlyArray<{ title: string }>) => sent.map((m) => m.title)

describe('single component', () => {
  it('waits for the grace period, alerts once and reports a stable recovery', () => {
    const m = new Mesh(['a'])
    m.down.add('a')
    expect(m.run(2 * MIN + 45_000)).toEqual([])
    const [alert, ...rest] = m.run(5 * MIN)
    expect(rest).toEqual([])
    expect(alert).toMatchObject({ title: '🟠 Warning: a', severity: 'warning' })
    expect(alert!.body).toContain('🟠 a: probe reports it down')

    m.down.clear()
    expect(m.run(45_000)).toEqual([])
    const recovered = m.run(MIN)
    expect(titles(recovered)).toEqual(['✅ Recovered: a'])
    expect(recovered[0]!.body).toContain('incident lasted 9 min')
    expect(m.states).toEqual([])
    expect(m.incidents).toEqual([])
  })

  it('ignores a blip and a short flap during recovery', () => {
    const m = new Mesh(['a'])
    m.down.add('a')
    m.run(MIN)
    m.down.clear()
    expect(m.run(HOUR)).toEqual([])
    m.down.add('a')
    expect(titles(m.run(4 * MIN))).toEqual(['🟠 Warning: a'])
    m.down.clear()
    m.run(30_000)
    m.down.add('a')
    expect(m.run(10 * MIN)).toEqual([])
  })

  it('stays silent for muted components without silencing their dependents', () => {
    const m = new Mesh(['a', 'b'], [['a', 'b']])
    m.muted.add('a')
    m.down = new Set(['a', 'b'])
    const sent = m.run(4 * MIN)
    expect(titles(sent)).toEqual(['🟠 Warning: b'])
    expect(sent[0]!.body).not.toContain('a:')
  })

  it('stays silent during planned downtime, downstream included', () => {
    const m = new Mesh(['a', 'b'], [['a', 'b']])
    m.maintenance.add('a')
    m.down = new Set(['a', 'b'])
    expect(m.run(10 * MIN)).toEqual([])
    m.maintenance.clear()
    expect(titles(m.run(4 * MIN))).toEqual(['🟠 Warning: a'])
  })
})

describe('incidents', () => {
  it('sends one message for a chain of hard dependencies', () => {
    const m = new Mesh(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'd']])
    m.down = new Set(['a', 'c'])
    const sent = m.run(10 * MIN)
    expect(titles(sent)).toEqual(['🟠 Warning: a'])
    expect(sent[0]!.body).toContain('down with it: c')
    expect(sent[0]!.body).toContain('affects: b, d')
    m.down.add('b')
    expect(m.run(10 * MIN)).toEqual([])
    expect(new Set(m.states.map((s) => s.incidentId)).size).toBe(1)
  })

  it.each(['partial', 'performance'] as const)(
    'groups two causes linked by a %s edge, root cause first',
    (impact) => {
      const m = new Mesh(['z-root', 'app'], [['z-root', 'app', impact]])
      m.down = new Set(['z-root', 'app'])
      const sent = m.run(4 * MIN)
      expect(titles(sent)).toEqual(['🟠 Warning: z-root, app'])
      expect(sent[0]!.body).toMatch(/🟠 z-root:[^]*↳ 🟠 app:/)
      expect(m.incidents).toHaveLength(1)
    },
  )

  it('does not link over soft edges or partial/performance edges through healthy nodes', () => {
    const m = new Mesh(
      ['a', 'b', 'c', 'mid', 'd'],
      [['a', 'b', 'soft'], ['c', 'mid', 'partial'], ['mid', 'd']],
    )
    m.down = new Set(['a', 'b', 'c', 'd'])
    m.run(4 * MIN)
    expect(m.incidents).toHaveLength(4)
  })

  it('keeps independent causes under a healthy parent apart', () => {
    const m = new Mesh(['nas', 'job1', 'job2'], [['nas', 'job1'], ['nas', 'job2']])
    m.down = new Set(['job1', 'job2'])
    const sent = m.run(4 * MIN)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body).toMatch(/🟠 job1:[^]*🟠 job2:/)
    expect(m.incidents).toHaveLength(2)
    m.down.delete('job1')
    expect(titles(m.run(2 * MIN))).toEqual(['✅ Recovered: job1'])
  })

  it('does not link through a muted component that is down', () => {
    const m = new Mesh(['a', 'x', 'b'], [['a', 'x', 'partial'], ['x', 'b', 'partial']])
    m.muted.add('x')
    m.down = new Set(['a', 'x', 'b'])
    m.run(4 * MIN)
    expect(m.incidents).toHaveLength(2)
  })

  it('coalesces late joiners into one update and ignores suppressed ones', () => {
    const m = new Mesh(
      ['a', 'b', 'c', 'd'],
      [['a', 'b', 'partial'], ['a', 'c', 'performance'], ['a', 'd']],
    )
    m.down.add('a')
    m.run(4 * MIN)
    m.down.add('d')
    expect(m.run(10 * MIN)).toEqual([])
    m.down.add('b')
    m.run(MIN)
    m.down.add('c')
    const sent = m.run(20 * MIN)
    expect(titles(sent)).toEqual(['🟠 Also warning: b, c'])
    expect(sent[0]!.body).toContain('same incident as a')
    expect(m.incidents).toHaveLength(1)
  })

  it('merges incidents linked by a later upstream failure, keeping the oldest start', () => {
    const m = new Mesh(['up', 'a', 'b'], [['up', 'a', 'partial'], ['up', 'b', 'partial']])
    m.down.add('a')
    m.run(HOUR)
    m.down.add('b')
    m.run(HOUR)
    expect(m.incidents).toHaveLength(2)
    const oldest = m.incidents[0]!
    m.down.add('up')
    expect(titles(m.run(HOUR))).toEqual(['🟠 Also warning: up'])
    expect(m.incidents).toHaveLength(1)
    expect(m.incidents[0]).toMatchObject({ id: oldest.id, startedAt: oldest.startedAt })
    m.down.clear()
    const recovered = m.run(5 * MIN)
    expect(recovered).toHaveLength(1)
    expect(recovered[0]!.body).toContain('incident lasted 3 h')
  })

  it('keeps the incident open with the remaining causes when only the root recovers', () => {
    const m = new Mesh(['a', 'b'], [['a', 'b']])
    m.down = new Set(['a', 'b'])
    m.run(10 * MIN)
    const id = m.incidents[0]!.id
    m.down.delete('a')
    // A fresh grace period first, then one coalesced update.
    expect(m.run(3 * MIN)).toEqual([])
    const sent = m.run(10 * MIN)
    expect(titles(sent)).toEqual(['🟠 Also warning: b'])
    expect(sent[0]!.body).toContain('recovered meanwhile: a')
    expect(m.incidents[0]!.id).toBe(id)
    m.down.clear()
    expect(titles(m.run(5 * MIN))).toEqual(['✅ Recovered: b'])
  })

  it('sends one recovery when everything comes back within the new grace period', () => {
    const m = new Mesh(['a', 'b'], [['a', 'b']])
    m.down = new Set(['a', 'b'])
    m.run(10 * MIN)
    m.down.delete('a')
    m.run(2 * MIN)
    m.down.clear()
    expect(titles(m.run(HOUR))).toEqual(['✅ Recovered: a'])
  })

  it('reminds once a day per incident, not per component', () => {
    const m = new Mesh(['a', 'b'], [['a', 'b', 'partial']])
    m.down = new Set(['a', 'b'])
    m.run(4 * MIN)
    expect(titles(m.run(49 * HOUR))).toEqual([
      '⏰ Still warning: a, b',
      '⏰ Still warning: a, b',
    ])
  })

  it('keeps one cause in a dependency cycle', () => {
    const m = new Mesh(['a', 'b'], [['a', 'b'], ['b', 'a']])
    m.down = new Set(['a', 'b'])
    expect(titles(m.run(HOUR))).toEqual(['🟠 Warning: a'])
  })

  it('drops a muted or deleted component without claiming it recovered', () => {
    const m = new Mesh(['a'])
    m.down.add('a')
    m.run(4 * MIN)
    m.muted.add('a')
    expect(m.run(HOUR)).toEqual([])
    expect(m.incidents).toEqual([])
  })
})

describe('recipients', () => {
  const ANNA: AlertRecipient = { id: 'anna', name: 'Anna', groups: ['team-a'] }
  const BEN: AlertRecipient = { id: 'ben', name: 'Ben', groups: ['team-b'] }
  const setup = (nodes: Array<string>, edges: Array<Edge>, owners: Record<string, string>) => {
    const m = new Mesh(nodes, edges)
    m.owners = owners
    m.recipients = [ALL, ANNA, BEN]
    return m
  }
  const byRecipient = (sent: ReturnType<Mesh['run']>) =>
    Object.fromEntries(sent.map((s) => [s.to, s]))

  it('gives each owner their own cause and one line about the others', () => {
    const m = setup(['a', 'b'], [['a', 'b', 'partial']], { a: 'team-a', b: 'team-b' })
    m.down = new Set(['a', 'b'])
    const sent = m.run(4 * MIN)
    expect(sent).toHaveLength(2)
    const { anna, ben } = byRecipient(sent)
    expect(anna!.title).toBe('🟠 Warning: a')
    expect(anna!.body.split('\n').at(-1)).toBe('Also down: b (owner team-b)')
    expect(ben!.title).toBe('🟠 Warning: b')
    expect(ben!.body.split('\n').at(-1)).toBe('Also down: a (owner team-a)')
    expect(m.incidents).toHaveLength(1)
  })

  it('tells the owner of an affected component briefly, as information', () => {
    const m = setup(['a', 'b', 'b2', 'other'], [['a', 'b'], ['a', 'b2'], ['a', 'other']], {
      a: 'team-a',
      b: 'team-b',
      b2: 'team-b',
    })
    m.down = new Set(['a', 'b'])
    const { anna, ben, default: fallback } = byRecipient(m.run(4 * MIN))
    expect(anna!.body).toContain('affects: b2, other')
    expect(ben).toMatchObject({
      title: '🟡 Affected: b, b2',
      body: '🟡 Your b, b2 are affected by a (owner team-a)',
      severity: 'info',
    })
    expect(fallback!.body).toBe('🟡 Your other is affected by a (owner team-a)')
  })

  it('sends nothing to recipients outside the incident', () => {
    const m = setup(['a'], [], { a: 'team-a' })
    m.down.add('a')
    expect(m.run(4 * MIN).map((s) => s.to)).toEqual(['anna'])
    m.down.clear()
    expect(m.run(4 * MIN).map((s) => s.to)).toEqual(['anna'])
  })

  it('sends unowned and unmatched components to the default recipient', () => {
    const m = setup(['free', 'orphan'], [], { orphan: 'team-gone' })
    m.down = new Set(['free', 'orphan'])
    const sent = m.run(4 * MIN)
    expect(sent.map((s) => s.to)).toEqual(['default'])
    expect(sent[0]!.body).toContain('🟠 free: ')
    expect(sent[0]!.body).toContain('🟠 orphan (no recipient for team-gone): ')
  })

  it('does not mark groups the default recipient covers', () => {
    const m = setup(['a'], [], { a: 'team-home' })
    m.recipients = [{ ...ALL, groups: ['team-home'] }]
    m.down.add('a')
    expect(m.run(4 * MIN)[0]!.body).not.toContain('no recipient')
  })

  it('sends a first message to a recipient who joins through a merge', () => {
    const m = setup(['up', 'a', 'a2'], [['up', 'a', 'partial'], ['up', 'a2', 'partial']], {
      up: 'team-b',
      a: 'team-a',
      a2: 'team-a',
    })
    m.down = new Set(['a', 'a2'])
    expect(m.run(HOUR).map((s) => s.to)).toEqual(['anna'])
    expect(m.incidents).toHaveLength(2)
    m.down.add('up')
    const sent = m.run(HOUR)
    expect(m.incidents).toHaveLength(1)
    // Nothing Anna owns changed, so only Ben hears about it, and as a first message.
    expect(sent.map((s) => [s.to, s.title])).toEqual([['ben', '🟠 Warning: up']])
    expect(sent[0]!.body).toContain('Also down: a (owner team-a), a2 (owner team-a)')
  })

  it('reports the recovery only to those who were told', () => {
    const m = setup(['a', 'b'], [['a', 'b']], { a: 'team-a', b: 'team-b' })
    m.recipients = [ALL, ANNA]
    m.down.add('a')
    // Nobody covers team-b yet, so the default recipient hears about b.
    expect(m.run(4 * MIN).map((s) => s.to)).toEqual(['default', 'anna'])
    m.down.clear()
    m.run(30_000)
    m.recipients = [ALL, ANNA, BEN]
    const sent = byRecipient(m.run(4 * MIN))
    expect(Object.keys(sent)).toEqual(['default', 'anna'])
    expect(sent['anna']).toMatchObject({ title: '✅ Recovered: a', severity: 'info' })
    expect(sent['default']).toMatchObject({ severity: 'info' })
  })
})

describe('levels', () => {
  const backup = (status: string, extra: Record<string, string> = {}) => ({
    'checkin.backup.max_age_minutes': 60,
    'checkin.backup.last_status': status,
    ...extra,
  })

  it('is critical when a critical component is down or taken down', () => {
    const m = new Mesh(['db', 'web', 'wiki'], [['db', 'web']])
    m.critical.add('web')
    m.down = new Set(['db', 'wiki'])
    // web still looks healthy, so nothing critical is known to be down yet.
    expect(m.run(4 * MIN)).toMatchObject([
      { title: '🟠 Warning: db, wiki', severity: 'warning' },
    ])
    m.down.add('web')
    const [raised, ...rest] = m.run(10 * MIN)
    expect(rest).toEqual([])
    expect(raised).toMatchObject({ title: '🔴 Also critical: db', severity: 'critical' })
    expect(raised!.body).toContain('🔴 db: ')
  })

  it('puts the most serious news first', () => {
    const m = new Mesh(['a', 'b'])
    m.critical.add('b')
    m.down = new Set(['a', 'b'])
    const [message] = m.run(4 * MIN)
    expect(message).toMatchObject({
      title: '🔴 Critical: b · 🟠 Warning: a',
      severity: 'critical',
    })
    expect(message!.body).toMatch(/^🔴 b:[^]*🟠 a:/)
  })

  it('takes the level of a job from the tag its report names, then from its own tag', () => {
    const level = (
      fields: Record<string, string | number>,
      levels: Record<string, AlertSeverity | null> = {},
    ) => {
      const m = new Mesh(['a'])
      m.critical.add('a')
      m.levels = levels
      m.fields = { a: fields }
      return m.run(4 * MIN)[0]?.severity
    }
    expect(level(backup('fail'))).toBe('warning')
    const own = { 'checkin.backup.tag': 'backup.failing' }
    expect(level(backup('fail', own), { 'backup.failing': 'info' })).toBe('info')
    expect(level(backup('fail', own), { 'backup.failing': null })).toBeUndefined()
    const reported = { ...own, 'checkin.backup.last_tag': 'vulnerability.exploited' }
    expect(level(backup('fail', reported))).toBe('critical')
    // A missing report says nothing about how serious the last one was.
    expect(level(backup('overdue', reported))).toBe('warning')
    // An unknown or reserved tag must not lose the alert.
    expect(level(backup('fail', { 'checkin.backup.tag': 'typo' }))).toBe('warning')
    expect(level(backup('fail', { 'checkin.backup.tag': 'critical' }))).toBe('warning')
  })

  it('alerts about any tag with a level, until the tag is gone', () => {
    const m = new Mesh(['a', 'b'], [['b', 'a']])
    m.activeTags = { a: ['legacy'] }
    expect(m.run(4 * MIN)).toEqual([])
    m.levels = { legacy: 'info' }
    expect(m.run(4 * MIN).map((s) => s.title)).toEqual(['🔵 Info: legacy (a)'])
    m.activeTags = {}
    expect(m.run(4 * MIN).map((s) => s.title)).toEqual(['✅ Recovered: legacy (a)'])
    // An outage above explains it.
    m.activeTags = { a: ['legacy'] }
    m.down = new Set(['b'])
    expect(m.run(4 * MIN).map((s) => s.title)).toEqual(['🟠 Warning: b'])
  })

  it('takes the level of an outage from the tag that means down', () => {
    const m = new Mesh(['a'])
    m.levels = { 'probe.status.down': 'info' }
    m.down.add('a')
    expect(m.run(4 * MIN)[0]?.severity).toBe('info')
    m.critical.add('a')
    expect(m.run(4 * MIN)[0]?.severity).toBe('critical')
    const silent = new Mesh(['a'])
    silent.levels = { 'probe.status.down': null }
    silent.down.add('a')
    expect(silent.run(4 * MIN)).toEqual([])
  })

  it('does not remind about information', () => {
    const m = new Mesh(['a'])
    m.fields = { a: backup('fail', { 'checkin.backup.tag': 'backup.failing' }) }
    m.levels = { 'backup.failing': 'info' }
    expect(m.run(50 * HOUR)).toHaveLength(1)
    m.fields = { a: backup('fail') }
    expect(m.run(HOUR).map((s) => s.title)).toEqual(['🟠 Also warning: Backup (a)'])
  })

  it('does not repeat incidents from before levels existed', () => {
    const m = new Mesh(['a'])
    m.critical.add('a')
    m.down.add('a')
    m.run(4 * MIN)
    m.incidents = m.incidents.map((i) => ({
      ...i,
      told: i.told.map((t) => ({
        ...t,
        causes: t.causes.map(({ severity: _severity, ...c }) => c),
      })),
    }))
    expect(m.run(HOUR)).toEqual([])
  })
})

describe('probe and check-ins', () => {
  it('raises one alert when the probe itself stops reporting', () => {
    const base = new Mesh(['a', 'b'])
    const graph = (checkedAt: number) => {
      const g = (base as unknown as { graph: () => AlertMesh }).graph()
      return {
        ...g,
        components: g.components.map((c) => ({
          ...c,
          customFields: {
            'probe.http.url': 'https://example.com',
            'probe.result.checked_at': new Date(checkedAt).toISOString(),
          },
        })),
      }
    }
    const run = (nowMs: number, previous: ReadonlyArray<AlertState>) =>
      evaluateAlerts({ mesh: graph(T0), previous, incidents: [], nowMs })
    expect(run(T0 + 9 * MIN, []).states).toEqual([])
    const pending = run(T0 + 11 * MIN, [])
    expect(pending.states.map((s) => s.key)).toEqual([PROBE_SILENT_KEY])
    expect(run(T0 + 15 * MIN, pending.states).open).toHaveLength(1)
  })

  it('measures a check-in from the last one, or from creation', () => {
    const createdAt = new Date(T0).toISOString()
    const fields = { 'checkin.max_age_minutes': 60 }
    expect(isCheckinOverdue({ createdAt, customFields: {} }, T0 + 99 * HOUR)).toBe(false)
    expect(isCheckinOverdue({ createdAt, customFields: fields }, T0 + 59 * MIN)).toBe(false)
    expect(isCheckinOverdue({ createdAt, customFields: fields }, T0 + 61 * MIN)).toBe(true)
    const customFields = {
      ...fields,
      'checkin.last_at': new Date(T0 + HOUR).toISOString(),
    }
    expect(isCheckinOverdue({ createdAt, customFields }, T0 + 2 * HOUR)).toBe(false)
    expect(isCheckinOverdue({ createdAt, customFields }, T0 + 3 * HOUR)).toBe(true)
  })

  it('reports a failing job without calling its component or dependents down', () => {
    const mesh = new Mesh(['cloud', 'web'], [['cloud', 'web']])
    mesh.failingJobs.set('cloud', 'offsite_backup')
    mesh.tick()
    mesh.now += 3 * MIN
    const [message] = mesh.tick()
    expect(message?.title).toBe('🟠 Warning: Offsite backup (cloud)')
    expect(message?.body).toContain('Offsite backup (cloud): exit 1')
    expect(message?.body).not.toContain('web')
    expect(mesh.states.map((s) => s.key)).toEqual(['cloud#offsite_backup'])

    mesh.failingJobs.clear()
    mesh.tick()
    mesh.now += MIN
    // The job's fields are gone, so there is nothing left to call recovered.
    expect(mesh.tick()).toEqual([])
    expect(mesh.states).toEqual([])
  })

  it('explains a failing job by an outage of its component or upstream', () => {
    for (const down of ['nas', 'cloud']) {
      const mesh = new Mesh(['nas', 'cloud'], [['nas', 'cloud']])
      mesh.failingJobs.set('cloud', 'offsite_backup')
      mesh.down.add(down)
      mesh.tick()
      mesh.now += 3 * MIN
      const messages = mesh.tick()
      expect(messages).toHaveLength(1)
      expect(messages[0]?.title).toBe(`🟠 Warning: ${down}`)
      expect(mesh.states.find((s) => s.key === 'cloud#offsite_backup')).toMatchObject({
        phase: 'suppressed',
        suppressedBy: down,
      })
    }
  })

  describe('jobs reported by a shared run', () => {
    const job = (status: string, upstream: string) => ({
      'checkin.backup.max_age_minutes': 60,
      'checkin.backup.last_status': status,
      'checkin.backup.upstream': upstream,
    })
    const settle = (mesh: Mesh) => {
      mesh.tick()
      mesh.now += 3 * MIN
      return mesh.tick()
    }

    it('blames only the run for the jobs that are overdue because of it', () => {
      const mesh = new Mesh(['nas', 'a', 'b'])
      mesh.failingJobs.set('nas', 'dumps')
      mesh.fields = { a: job('overdue', 'nas#dumps'), b: job('overdue', 'a#backup') }
      const messages = settle(mesh)
      expect(messages.map((m) => m.title)).toEqual(['🟠 Warning: Dumps (nas)'])
      expect(new Set(mesh.states.map((s) => s.incidentId)).size).toBe(1)
      expect(mesh.states.find((s) => s.key === 'b#backup')).toMatchObject({
        phase: 'suppressed',
        suppressedBy: 'Dumps (nas)',
      })

      // The run works again, but one component still gets no report.
      mesh.failingJobs.clear()
      mesh.fields = { a: job('overdue', 'nas#dumps') }
      settle(mesh)
      mesh.now += 3 * MIN
      mesh.tick()
      expect(mesh.states).toMatchObject([{ key: 'a#backup', phase: 'firing' }])
    })

    it('always reports a job that failed itself', () => {
      const mesh = new Mesh(['nas', 'a'])
      mesh.failingJobs.set('nas', 'dumps')
      mesh.fields = { a: job('fail', 'nas#dumps') }
      settle(mesh)
      expect(mesh.states.map((s) => s.phase)).toEqual(['firing', 'firing'])
    })

    it('does not let jobs that name each other, or nothing, hide', () => {
      const mesh = new Mesh(['a', 'b', 'c'])
      mesh.fields = {
        a: job('overdue', 'b#backup'),
        b: job('overdue', 'a#backup'),
        c: job('overdue', 'gone#backup'),
      }
      settle(mesh)
      expect(mesh.states.map((s) => s.phase)).toEqual(['firing', 'firing', 'firing'])
    })
  })

  it('reports the jobs of a muted component, but not that it is off', () => {
    const mesh = new Mesh(['desktop'])
    mesh.muted.add('desktop')
    mesh.failingJobs.set('desktop', 'updates')
    for (const off of [false, true]) {
      if (off) mesh.down.add('desktop')
      mesh.states = []
      mesh.incidents = []
      mesh.tick()
      mesh.now += 3 * MIN
      expect(mesh.tick().map((m) => m.title)).toEqual(['🟠 Warning: Updates (desktop)'])
      expect(mesh.states.map((s) => s.key)).toEqual(['desktop#updates'])
    }
  })

  it('does not miss reports from a muted component that is off', () => {
    const mesh = new Mesh(['desktop'])
    mesh.muted.add('desktop')
    mesh.down.add('desktop')
    mesh.fields = {
      desktop: {
        'checkin.updates.max_age_minutes': 60,
        'checkin.updates.last_status': 'overdue',
      },
    }
    mesh.tick()
    mesh.now += 5 * MIN
    expect(mesh.tick()).toEqual([])
    mesh.down.clear()
    mesh.tick()
    mesh.now += 3 * MIN
    expect(mesh.tick()).toHaveLength(1)
    // Switched off again: that is not a recovery.
    mesh.down.add('desktop')
    mesh.tick()
    mesh.now += 5 * MIN
    expect(mesh.tick()).toEqual([])
  })

  it('has the timing the docs promise', () => {
    expect(DEFAULT_ALERT_TIMING).toEqual({
      graceMs: 3 * MIN,
      recoveryMs: MIN,
      reminderMs: 24 * HOUR,
      probeStaleMs: 10 * MIN,
      updateMs: 3 * MIN,
    })
  })
})
