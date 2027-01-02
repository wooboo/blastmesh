import { sql } from 'drizzle-orm'
import type { Store, Tables } from './client'
import { DEFAULT_GRAPH_ID, DEFAULT_GRAPH_SLUG } from './schema'

export async function seedIfEmpty(store: Store): Promise<void> {
  const { t } = store
  const now = new Date()
  const isoNow = now.toISOString()
  const hoursFromNow = (h: number) =>
    new Date(now.getTime() + h * 60 * 60 * 1000).toISOString()

  await store.transaction(async (tx) => {
    await tx
      .insert(t.graphs)
      .values({
        id: DEFAULT_GRAPH_ID,
        slug: DEFAULT_GRAPH_SLUG,
        name: 'Default Graph',
        description: 'Primary dependency and downtime impact map.',
        layoutMode: 'dagre-lr',
        createdAt: isoNow,
        updatedAt: isoNow,
      })
      .onConflictDoNothing()

    if (process.env.BLASTMESH_SEED === 'false') return

    const [existing] = await tx
      .select({ value: sql<number>`cast(count(*) as integer)`.mapWith(Number) })
      .from(t.components)
    if (Number(existing?.value ?? 0) !== 0) return

    // Separate tag catalogs: Node tags & Dependency tags with composable partial styles
    // Each tag can define one or several properties (color, lineWidth, lineStyle, animationType).
    const seedTags: Array<Tables['tags']['$inferInsert']> = [
      // --- Node tags ---
      {
        id: 'tag-n-core',
        scope: 'node',
        slug: 'tier-0-core',
        name: 'Tier-0 Core',
        description: 'Foundational banking system — thick double border.',
        color: '#2563eb',
        lineWidth: 4,
        lineStyle: 'double',
        animationType: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-n-customer',
        scope: 'node',
        slug: 'customer-facing',
        name: 'Customer-Facing',
        description: 'Directly used by retail, corporate, or partner users (color only).',
        color: '#0891b2',
        lineWidth: null,
        lineStyle: null,
        animationType: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-n-pci',
        scope: 'node',
        slug: 'pci-dss',
        name: 'PCI-DSS',
        description: 'Cardholder data scope — dashed border accent.',
        color: '#e11d48',
        lineWidth: 3,
        lineStyle: 'dashed',
        animationType: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-n-external',
        scope: 'node',
        slug: 'external-rail',
        name: 'External Rail',
        description: 'External clearing network — dotted border style only.',
        color: null,
        lineWidth: 2,
        lineStyle: 'dotted',
        animationType: null,
        computedRuleJson: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-n-outage-blast',
        scope: 'node',
        slug: 'outage-blast',
        name: 'Outage Blast (1 hop)',
        description: 'Auto-applied to nodes 1 hop downstream from an active outage.',
        color: '#ef4444',
        lineWidth: 4,
        lineStyle: null,
        animationType: null,
        computedRuleJson: JSON.stringify({
          source: { kind: 'active_outage', key: null, equals: null },
          direction: 'downstream',
          allowedDepTagSlugs: [],
          depTagWeights: { 'async-queue': 2 },
          minDistance: 1,
          maxDistance: 1,
          flagAsAlert: true,
        }),
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-n-pci-adjacent',
        scope: 'node',
        slug: 'pci-adjacent',
        name: 'PCI Adjacent',
        description: 'Auto-applied to nodes 1 hop downstream from any PCI-DSS node.',
        color: '#e11d48',
        lineWidth: null,
        lineStyle: 'dotted',
        animationType: null,
        computedRuleJson: JSON.stringify({
          source: { kind: 'node_tag', key: 'pci-dss', equals: null },
          direction: 'downstream',
          allowedDepTagSlugs: [],
          depTagWeights: {},
          minDistance: 1,
          maxDistance: 1,
          flagAsAlert: false,
        }),
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-n-probe-up',
        scope: 'node',
        slug: 'probe.status.up',
        name: 'Probe Up',
        description: 'Managed by @blastmesh/probe when the node health endpoint returns 2xx.',
        color: '#16a34a',
        lineWidth: null,
        lineStyle: null,
        animationType: null,
        computedRuleJson: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-n-probe-degraded',
        scope: 'node',
        slug: 'probe.status.degraded',
        name: 'Probe Degraded',
        description: 'Managed by @blastmesh/probe when the health endpoint responds slowly.',
        color: '#d97706',
        lineWidth: 3,
        lineStyle: 'dashed',
        animationType: null,
        computedRuleJson: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-n-probe-down',
        scope: 'node',
        slug: 'probe.status.down',
        name: 'Probe Down',
        description: 'Managed by @blastmesh/probe when the health endpoint fails or times out.',
        color: '#ef4444',
        lineWidth: 4,
        lineStyle: 'solid',
        animationType: null,
        computedRuleJson: null,
        alertLevel: 'warning',
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-n-probe-blast',
        scope: 'node',
        slug: 'probe-blast',
        name: 'Probe Impact (1 hop)',
        description: 'Auto-applied to nodes 1 hop downstream from any Probe Down node.',
        color: '#f97316',
        lineWidth: 3,
        lineStyle: 'dashed',
        animationType: null,
        computedRuleJson: JSON.stringify({
          source: { kind: 'node_tag', key: 'probe.status.down', equals: null },
          direction: 'downstream',
          allowedDepTagSlugs: [],
          depTagWeights: {},
          minDistance: 1,
          maxDistance: 1,
          flagAsAlert: true,
        }),
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      // --- Dependency tags ---
      {
        id: 'tag-d-tech',
        scope: 'dependency',
        slug: 'technical',
        name: 'Technical',
        description: 'Runtime API, network, auth, or database call (color only).',
        color: '#2563eb',
        lineWidth: null,
        lineStyle: null,
        animationType: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-d-logic',
        scope: 'dependency',
        slug: 'logical',
        name: 'Logical',
        description: 'Data contract, schema, or reconciliation — purple dashed line.',
        color: '#9333ea',
        lineWidth: null,
        lineStyle: 'dashed',
        animationType: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-d-biz',
        scope: 'dependency',
        slug: 'business',
        name: 'Business',
        description: 'Customer journey or settlement SLA — green bold weight.',
        color: '#16a34a',
        lineWidth: 3,
        lineStyle: null,
        animationType: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-d-reg',
        scope: 'dependency',
        slug: 'regulatory',
        name: 'Regulatory',
        description: 'Compliance / PSD2 obligation — amber double rail.',
        color: '#d97706',
        lineWidth: 3,
        lineStyle: 'double',
        animationType: 'pulse',
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-d-queue',
        scope: 'dependency',
        slug: 'async-queue',
        name: 'Async Queue',
        description: 'Buffered stream — dotted line with flowing animation only.',
        color: null,
        lineWidth: null,
        lineStyle: 'dotted',
        animationType: 'flow',
        computedRuleJson: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'tag-d-impact-flow',
        scope: 'dependency',
        slug: 'active-impact-flow',
        name: 'Active Impact',
        description: 'Auto-applied to edges within 2 hops downstream of an active outage.',
        color: null,
        lineWidth: 3,
        lineStyle: null,
        animationType: 'marching',
        computedRuleJson: JSON.stringify({
          source: { kind: 'active_outage', key: null, equals: null },
          direction: 'downstream',
          allowedDepTagSlugs: [],
          depTagWeights: { 'async-queue': 2 },
          minDistance: 1,
          maxDistance: 2,
          flagAsAlert: false,
        }),
        createdAt: isoNow,
        updatedAt: isoNow,
      },
    ]

    const seedCustomFields: Array<Tables['customFields']['$inferInsert']> = [
      // --- Node custom fields ---
      {
        id: 'cf-n-sla',
        scope: 'node',
        key: 'sla_tier',
        label: 'SLA Target',
        fieldType: 'select',
        optionsJson: JSON.stringify(['99.99%', '99.9%', '99.5%', 'Best effort']),
        showOnGraph: true,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cf-n-oncall',
        scope: 'node',
        key: 'oncall_channel',
        label: 'On-Call Channel',
        fieldType: 'text',
        optionsJson: '[]',
        showOnGraph: false,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cf-n-runbook',
        scope: 'node',
        key: 'runbook_url',
        label: 'Runbook URL',
        fieldType: 'url',
        optionsJson: '[]',
        showOnGraph: false,
        computedRuleJson: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cf-n-probe-http',
        scope: 'node',
        key: 'probe.http.url',
        label: 'HTTP URL',
        fieldType: 'url',
        optionsJson: '[]',
        showOnGraph: false,
        computedRuleJson: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cf-n-probe-icmp',
        scope: 'node',
        key: 'probe.icmp.host',
        label: 'ICMP Host',
        fieldType: 'text',
        optionsJson: '[]',
        showOnGraph: false,
        computedRuleJson: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cf-n-probe-tcp',
        scope: 'node',
        key: 'probe.tcp.address',
        label: 'TCP Address',
        fieldType: 'text',
        optionsJson: '[]',
        showOnGraph: false,
        computedRuleJson: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cf-n-probe-latency',
        scope: 'node',
        key: 'probe.result.latency_ms',
        label: 'Latency (ms)',
        fieldType: 'number',
        optionsJson: '[]',
        showOnGraph: true,
        computedRuleJson: null,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      // --- Graph-computed node fields (distance-based rules!) ---
      {
        id: 'cf-n-dep-outage',
        scope: 'node',
        key: 'dependent_outage',
        label: 'Outage Risk',
        fieldType: 'text',
        optionsJson: '[]',
        showOnGraph: true,
        computedRuleJson: JSON.stringify({
          source: { kind: 'active_outage', key: null, equals: null },
          direction: 'downstream',
          allowedDepTagSlugs: [],
          depTagWeights: { 'async-queue': 2 },
          maxDistance: 4,
          outputMode: 'bands',
          bands: [
            { maxDistance: 0, value: 'Source Outage' },
            { maxDistance: 1, value: 'Direct Impact (1 hop)' },
            { maxDistance: 2, value: 'Partly down / Slower (dist 2)' },
            { maxDistance: 4, value: 'Indirect Watch' },
          ],
          fallbackValue: null,
          flagAsAlert: true,
        }),
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cf-n-pci-exposure',
        scope: 'node',
        key: 'pci_exposure',
        label: 'PCI Exposure',
        fieldType: 'text',
        optionsJson: '[]',
        showOnGraph: false,
        computedRuleJson: JSON.stringify({
          source: { kind: 'node_tag', key: 'pci-dss', equals: null },
          direction: 'downstream',
          allowedDepTagSlugs: [],
          depTagWeights: {},
          maxDistance: 2,
          outputMode: 'bands',
          bands: [
            { maxDistance: 0, value: 'Direct PCI' },
            { maxDistance: 1, value: 'Adjacent PCI (1 hop)' },
            { maxDistance: 2, value: '2-hop PCI' },
          ],
          fallbackValue: null,
          flagAsAlert: false,
        }),
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      // --- Dependency custom fields ---
      {
        id: 'cf-d-protocol',
        scope: 'dependency',
        key: 'protocol',
        label: 'Protocol',
        fieldType: 'select',
        optionsJson: JSON.stringify(['REST', 'gRPC', 'Kafka', 'ISO 20022', 'OIDC']),
        showOnGraph: true,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cf-d-timeout',
        scope: 'dependency',
        key: 'timeout_ms',
        label: 'Timeout (ms)',
        fieldType: 'number',
        optionsJson: '[]',
        showOnGraph: false,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cf-d-fallback',
        scope: 'dependency',
        key: 'fallback_available',
        label: 'Fallback Available',
        fieldType: 'boolean',
        optionsJson: '[]',
        showOnGraph: false,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
    ]

    const seedComponents: Array<Tables['components']['$inferInsert']> = [
      {
        id: 'cmp-ledger',
        slug: 'core-ledger',
        name: 'Core Ledger',
        team: 'Core Banking',
        ownerGroup: 'team-core-banking',
        description:
          'Authoritative account balances, postings, and end-of-day settlement journal.',
        tier: 0,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-sso',
        slug: 'identity-sso',
        name: 'Identity & SSO',
        team: 'Platform Security',
        ownerGroup: 'team-security',
        description:
          'Customer and staff OIDC authentication, MFA challenges, and token issuance.',
        tier: 0,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-cards',
        slug: 'card-processor',
        name: 'Card Processor',
        team: 'Cards & Issuing',
        ownerGroup: 'team-cards',
        description:
          'Card authorization gateway, PIN verification, and 3DS challenge broker.',
        tier: 0,
        customFieldsJson: JSON.stringify({
          sla_tier: '99.99%',
          oncall_channel: '#oncall-cards-issuing',
          runbook_url: 'https://runbooks.example.com/card-processor',
        }),
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-fx',
        slug: 'fx-rates',
        name: 'FX & Rates',
        team: 'Treasury',
        ownerGroup: 'team-treasury',
        description:
          'Live foreign exchange quotes, treasury spreads, and currency conversion.',
        tier: 0,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-swift',
        slug: 'swift-sepa-gateway',
        name: 'SWIFT & SEPA Gateway',
        team: 'Clearing & Rails',
        ownerGroup: 'team-clearing',
        description:
          'External interbank clearing rails for SEPA Instant, Elixir, and SWIFT wires.',
        tier: 0,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-crm',
        slug: 'customer-crm',
        name: 'Customer Directory',
        team: 'Customer Data',
        ownerGroup: 'team-customer-data',
        description:
          'Golden customer profile, KYC status, and relationship records.',
        tier: 0,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-payments',
        slug: 'payments-engine',
        name: 'Payments Engine',
        team: 'Payments',
        ownerGroup: 'team-payments',
        description:
          'Domestic, SEPA, and instant payment orchestration and validation.',
        tier: 1,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-fraud',
        slug: 'fraud-screening',
        name: 'Fraud Screening',
        team: 'Risk & Compliance',
        ownerGroup: 'team-risk',
        description:
          'Real-time transaction scoring, AML rules, and anomaly velocity checks.',
        tier: 1,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-loans',
        slug: 'loan-origination',
        name: 'Loan Origination',
        team: 'Lending',
        ownerGroup: 'team-lending',
        description:
          'Credit scoring, mortgage workflow, and loan disbursement engine.',
        tier: 1,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-reporting',
        slug: 'regulatory-reporting',
        name: 'Regulatory Reporting',
        team: 'Risk & Compliance',
        ownerGroup: 'team-risk',
        description:
          'Nightly audit extracts, AML filings, and central bank liquidity reports.',
        tier: 2,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-mobile',
        slug: 'mobile-banking',
        name: 'Mobile Banking',
        team: 'Retail Channels',
        ownerGroup: 'team-retail-channels',
        description: 'iOS and Android retail banking app and mobile BFF.',
        tier: 2,
        customFieldsJson: JSON.stringify({
          sla_tier: '99.9%',
          oncall_channel: '#oncall-retail-mobile',
        }),
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-web',
        slug: 'web-banking',
        name: 'Web Banking',
        team: 'Retail Channels',
        ownerGroup: 'team-retail-channels',
        description: 'Browser portal for retail customers and savings management.',
        tier: 2,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-corporate',
        slug: 'corporate-portal',
        name: 'Corporate Portal',
        team: 'Corporate Banking',
        ownerGroup: 'team-corporate',
        description:
          'Treasury workstation, batch payroll uploads, and multi-signatory approvals.',
        tier: 2,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
      {
        id: 'cmp-partner-api',
        slug: 'partner-api-gateway',
        name: 'Partner API Gateway',
        team: 'Open Banking',
        ownerGroup: 'team-open-banking',
        description:
          'PSD2 / Open Banking public APIs for third-party fintech providers.',
        tier: 2,
        createdAt: isoNow,
        updatedAt: isoNow,
      },
    ]

    const seedComponentTags: Array<[string, string]> = [
      ['cmp-ledger', 'tag-n-core'],
      ['cmp-sso', 'tag-n-core'],
      ['cmp-cards', 'tag-n-core'],
      ['cmp-cards', 'tag-n-pci'],
      ['cmp-swift', 'tag-n-external'],
      ['cmp-payments', 'tag-n-core'],
      ['cmp-fraud', 'tag-n-pci'],
      ['cmp-mobile', 'tag-n-customer'],
      ['cmp-mobile', 'tag-n-pci'],
      ['cmp-web', 'tag-n-customer'],
      ['cmp-corporate', 'tag-n-customer'],
      ['cmp-partner-api', 'tag-n-customer'],
      ['cmp-partner-api', 'tag-n-external'],
    ]

    const seedDependencies: Array<{
      readonly dep: Tables['dependencies']['$inferInsert']
      readonly tags: ReadonlyArray<string>
    }> = [
      // Bidirectional + multi-tag: Core Ledger <-> Payments Engine
      {
        dep: {
          id: 'dep-1',
          sourceId: 'cmp-ledger',
          targetId: 'cmp-payments',
          type: 'hard',
          impactDescription:
            'Balance booking API unavailable; no transfers can settle.',
          createdAt: isoNow,
        },
        tags: ['tag-d-tech'],
      },
      {
        dep: {
          id: 'dep-1b',
          sourceId: 'cmp-ledger',
          targetId: 'cmp-payments',
          type: 'degraded',
          impactDescription:
            'End-of-day accounting cutoff pauses same-day value dating.',
          createdAt: isoNow,
        },
        tags: ['tag-d-biz'],
      },
      {
        dep: {
          id: 'dep-1-rev',
          sourceId: 'cmp-payments',
          targetId: 'cmp-ledger',
          type: 'async',
          impactDescription:
            'Pending payment holds and reversal reconciliation lag behind real time.',
          createdAt: isoNow,
        },
        tags: ['tag-d-logic', 'tag-d-queue'],
      },
      {
        dep: {
          id: 'dep-2',
          sourceId: 'cmp-ledger',
          targetId: 'cmp-reporting',
          type: 'async',
          impactDescription:
            'Ledger CDC feed queues up; regulatory extracts catch up once ledger resumes.',
          createdAt: isoNow,
        },
        tags: ['tag-d-logic', 'tag-d-reg'],
      },
      {
        dep: {
          id: 'dep-3',
          sourceId: 'cmp-ledger',
          targetId: 'cmp-loans',
          type: 'hard',
          impactDescription:
            'Loan disbursement cannot credit customer accounts without Core Ledger.',
          createdAt: isoNow,
        },
        tags: ['tag-d-tech'],
      },
      {
        dep: {
          id: 'dep-4',
          sourceId: 'cmp-crm',
          targetId: 'cmp-loans',
          type: 'hard',
          impactDescription:
            'KYC verification and credit underwriting require Customer Directory.',
          createdAt: isoNow,
        },
        tags: ['tag-d-biz', 'tag-d-reg'],
      },
      {
        dep: {
          id: 'dep-5',
          sourceId: 'cmp-crm',
          targetId: 'cmp-reporting',
          type: 'async',
          impactDescription:
            'Customer metadata sync queues for nightly AML extracts.',
          createdAt: isoNow,
        },
        tags: ['tag-d-logic', 'tag-d-queue'],
      },
      {
        dep: {
          id: 'dep-6',
          sourceId: 'cmp-fx',
          targetId: 'cmp-payments',
          type: 'degraded',
          impactDescription:
            'Domestic transfers continue; cross-currency payments use cached quotes.',
          createdAt: isoNow,
        },
        tags: ['tag-d-biz'],
      },
      {
        dep: {
          id: 'dep-7',
          sourceId: 'cmp-sso',
          targetId: 'cmp-web',
          type: 'hard',
          impactDescription: 'Retail customers cannot sign in to Web Banking.',
          createdAt: isoNow,
        },
        tags: ['tag-d-tech'],
      },
      {
        dep: {
          id: 'dep-8',
          sourceId: 'cmp-sso',
          targetId: 'cmp-mobile',
          type: 'hard',
          impactDescription:
            'New logins and MFA challenges fail while Identity & SSO is down.',
          createdAt: isoNow,
        },
        tags: ['tag-d-tech'],
      },
      {
        dep: {
          id: 'dep-9',
          sourceId: 'cmp-sso',
          targetId: 'cmp-partner-api',
          type: 'degraded', // impact: partial
          impactDescription:
            'New third-party OAuth consents fail while Identity & SSO is down; existing partner tokens keep working.',
          createdAt: isoNow,
        },
        tags: ['tag-d-logic', 'tag-d-reg'],
      },
      {
        dep: {
          id: 'dep-10',
          sourceId: 'cmp-loans',
          targetId: 'cmp-web',
          type: 'degraded',
          impactDescription:
            'Loan applications tab unavailable; accounts and statements work normally.',
          createdAt: isoNow,
        },
        tags: ['tag-d-biz'],
      },
      // Active outage blast path — Bidirectional + multi-tag: Card Processor <-> Fraud Screening
      {
        dep: {
          id: 'dep-11',
          sourceId: 'cmp-cards',
          targetId: 'cmp-fraud',
          type: 'async',
          impactDescription:
            'Card authorization event stream buffers in Kafka; real-time scoring lags.',
          customFieldsJson: JSON.stringify({
            protocol: 'Kafka',
            timeout_ms: 5000,
            fallback_available: true,
          }),
          createdAt: isoNow,
        },
        tags: ['tag-d-tech', 'tag-d-queue'],
      },
      {
        dep: {
          id: 'dep-11b',
          sourceId: 'cmp-cards',
          targetId: 'cmp-fraud',
          type: 'degraded',
          impactDescription:
            'Chargeback risk analytics run on incomplete issuer telemetry.',
          createdAt: isoNow,
        },
        tags: ['tag-d-biz'],
      },
      {
        dep: {
          id: 'dep-11-rev',
          sourceId: 'cmp-fraud',
          targetId: 'cmp-cards',
          type: 'degraded',
          impactDescription:
            'Dynamic card velocity block rules fall back to static issuer limits.',
          createdAt: isoNow,
        },
        tags: ['tag-d-logic'],
      },
      // Multi-tag: Card Processor -> Mobile Banking
      {
        dep: {
          id: 'dep-12',
          sourceId: 'cmp-cards',
          targetId: 'cmp-mobile',
          type: 'degraded',
          impactDescription:
            'Card freeze, PIN reveal, and 3DS approvals fail; balances and transfers stay up.',
          createdAt: isoNow,
        },
        tags: ['tag-d-tech', 'tag-d-biz'],
      },
      // Planned downtime path — Multi-tag: SWIFT & SEPA Gateway -> Payments Engine
      {
        dep: {
          id: 'dep-13',
          sourceId: 'cmp-swift',
          targetId: 'cmp-payments',
          type: 'degraded',
          impactDescription:
            'Outbound SEPA & SWIFT wires queue; same-day clearing SLA shifts to next window.',
          customFieldsJson: JSON.stringify({
            protocol: 'ISO 20022',
            timeout_ms: 15000,
            fallback_available: false,
          }),
          createdAt: isoNow,
        },
        tags: ['tag-d-tech', 'tag-d-biz'],
      },
      // Bidirectional + multi-tag: Payments Engine <-> Corporate Portal
      {
        dep: {
          id: 'dep-14',
          sourceId: 'cmp-payments',
          targetId: 'cmp-corporate',
          type: 'hard',
          impactDescription:
            'Batch payroll and wire submission APIs unavailable during payments maintenance.',
          createdAt: isoNow,
        },
        tags: ['tag-d-tech', 'tag-d-biz'],
      },
      {
        dep: {
          id: 'dep-14-rev',
          sourceId: 'cmp-corporate',
          targetId: 'cmp-payments',
          type: 'async',
          impactDescription:
            'Future-dated corporate batch scheduling feed queues until portal reconnects.',
          createdAt: isoNow,
        },
        tags: ['tag-d-logic', 'tag-d-queue'],
      },
      {
        dep: {
          id: 'dep-15',
          sourceId: 'cmp-payments',
          targetId: 'cmp-partner-api',
          type: 'hard',
          impactDescription: 'PSD2 Payment Initiation (PIS) endpoints return 503.',
          createdAt: isoNow,
        },
        tags: ['tag-d-tech', 'tag-d-reg'],
      },
      {
        dep: {
          id: 'dep-16',
          sourceId: 'cmp-web',
          targetId: 'cmp-corporate',
          type: 'deployment', // impact: soft
          impactDescription:
            'Retail site links to Corporate Portal; Corporate Portal works normally, though fewer users may reach it.',
          createdAt: isoNow,
        },
        tags: [],
      },
    ]

    const seedEvents: Array<Tables['downtimeEvents']['$inferInsert']> = [
      {
        id: 'evt-card-outage',
        componentId: 'cmp-cards',
        kind: 'outage',
        status: 'active',
        title: 'Card authorization gateway timeouts',
        description:
          'Elevated 504 timeouts from upstream issuer HSM cluster affecting card controls, PIN reveal, and 3DS challenges.',
        startsAt: hoursFromNow(-1.5),
        endsAt: null,
        externalSource: null,
        externalRef: 'INC-2026-0891',
        createdBy: 'cards-oncall',
        createdAt: isoNow,
      },
      {
        id: 'evt-swift-maint',
        componentId: 'cmp-swift',
        kind: 'planned_downtime',
        status: 'scheduled',
        title: 'SEPA Instant gateway certificate renewal',
        description:
          'Scheduled 45-minute clearing rail cutover. Outbound SEPA wires queue and flush automatically after cutover.',
        startsAt: hoursFromNow(14),
        endsAt: hoursFromNow(15),
        externalSource: 'servicenow',
        externalRef: 'CHG0042211',
        createdBy: 'clearing-ops',
        createdAt: isoNow,
      },
      {
        id: 'evt-sso-release',
        componentId: 'cmp-sso',
        kind: 'release',
        status: 'scheduled',
        title: 'OIDC signing key rotation v2.14',
        description:
          'Zero-downtime rolling deployment adding dual JWKS keys. Partner API Gateway team notified for verification.',
        startsAt: hoursFromNow(6),
        endsAt: hoursFromNow(7),
        externalSource: 'servicenow',
        externalRef: 'CHG0042204',
        createdBy: 'security-platform',
        createdAt: isoNow,
      },
    ]

    const seedSubscriptions: Array<Tables['subscriptions']['$inferInsert']> = [
      {
        id: 'sub-dev-mobile',
        userSub: 'dev-admin',
        componentId: 'cmp-mobile',
        notifyPlanned: true,
        notifyUnplanned: true,
        createdAt: isoNow,
      },
      {
        id: 'sub-dev-corporate',
        userSub: 'dev-admin',
        componentId: 'cmp-corporate',
        notifyPlanned: true,
        notifyUnplanned: true,
        createdAt: isoNow,
      },
      {
        id: 'sub-dev-partner',
        userSub: 'dev-admin',
        componentId: 'cmp-partner-api',
        notifyPlanned: true,
        notifyUnplanned: true,
        createdAt: isoNow,
      },
    ]

    await tx.insert(t.tags).values(seedTags)
    await tx.insert(t.customFields).values(seedCustomFields)
    await tx.insert(t.components).values(seedComponents)
    await tx.insert(t.componentGraphs).values(
      seedComponents.map((component) => ({
        componentId: component.id,
        graphId: DEFAULT_GRAPH_ID,
        createdAt: isoNow,
      })),
    )
    await tx.insert(t.componentTags).values(
      seedComponentTags.map(([componentId, tagId], idx) => ({
        id: `ct-seed-${idx + 1}`,
        componentId,
        tagId,
      })),
    )
    await tx.insert(t.dependencies).values(seedDependencies.map((entry) => entry.dep))
    await tx.insert(t.dependencyTags).values(
      seedDependencies.flatMap((entry) =>
        entry.tags.map((tagId, idx) => ({
          id: `dt-seed-${entry.dep.id}-${idx + 1}`,
          dependencyId: entry.dep.id,
          tagId,
        })),
      ),
    )
    await tx.insert(t.downtimeEvents).values(seedEvents)
    await tx.insert(t.subscriptions).values(seedSubscriptions)
  })
}
