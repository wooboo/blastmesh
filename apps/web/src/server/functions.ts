import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { Cause, Effect, Exit, Schema } from 'effect'
import { getStore } from '@/db/client'
import type { DomainError } from '@/domain/errors'
import { HistoryRetentionSchema } from '@/domain/retention'
import {
  CreateComponentInputSchema,
  CreateCustomFieldInputSchema,
  CreateDependencyInputSchema,
  CreateEventInputSchema,
  CreateGraphInputSchema,
  CreateTagInputSchema,
  CreateTagScheduleInputSchema,
  DeleteComponentInputSchema,
  DeleteCustomFieldInputSchema,
  DeleteDependencyInputSchema,
  DeleteGraphInputSchema,
  DeleteTagInputSchema,
  DeleteTagScheduleInputSchema,
  GetNodeHistoryInputSchema,
  GraphComponentInputSchema,
  GetMeshHistoryInputSchema,
  ImportGraphInputSchema,
  SaveComponentPositionsInputSchema,
  AlertRecipientIdInputSchema,
  SendTestNotificationInputSchema,
  SaveAlertRecipientInputSchema,
  SetAlertsMutedInputSchema,
  SetComponentCustomFieldsInputSchema,
  SetComponentTagsInputSchema,
  SetDependencyCustomFieldsInputSchema,
  SetDependencyTagsInputSchema,
  TelegramJoinCodeInputSchema,
  ToggleSubscriptionInputSchema,
  UpdateCustomFieldInputSchema,
  UpdateDependencyInputSchema,
  UpdateEventStatusInputSchema,
  UpdateGraphInputSchema,
  UpdateTagInputSchema,
  UpdateTagScheduleInputSchema,
  type SessionUser,
} from '@/domain/schema'
import {
  deleteRecipient,
  getAlertsOverview,
  saveRecipient,
  sendTestNotification,
} from './alerts/engine'
import { checkTelegramJoinLink, createTelegramJoinLink } from './alerts/telegram-link'
import { getAuthConfig, resolveSessionFromHeaders } from './auth'
import { changeRetention } from './history-maintenance'
import { getRetention, readUsage } from './measurements'
import { appRuntime } from './runtime'
import { BlastMeshService, type MeshSnapshot } from './service'

function getCurrentUser(): SessionUser | null {
  const headers = getRequestHeaders()
  return resolveSessionFromHeaders(new Headers(headers))
}

function formatDomainError(err: DomainError): Error {
  switch (err._tag) {
    case 'NotFoundError':
      return new Error(`${err.entity} "${err.id}" was not found.`)
    case 'ForbiddenError':
      return new Error(err.message)
    case 'ValidationError':
      return new Error(err.message)
    case 'ConflictError':
      return new Error(err.message)
    case 'DbError':
      return new Error(err.message)
  }
}

async function runService<A>(
  program: Effect.Effect<A, DomainError, BlastMeshService>,
): Promise<A> {
  const exit = await appRuntime.runPromiseExit(program)
  if (Exit.isSuccess(exit)) {
    return exit.value
  }
  const failure = Cause.findErrorOption(exit.cause)
  if (failure._tag === 'Some') {
    throw formatDomainError(failure.value)
  }
  throw new Error(Cause.pretty(exit.cause))
}

export interface SessionInfo {
  readonly user: SessionUser | null
  readonly authMode: 'oidc' | 'dev'
}

export const getSessionInfoFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<SessionInfo> => {
    const config = getAuthConfig()
    return {
      user: getCurrentUser(),
      authMode: config.mode,
    }
  },
)

export const listGraphsFn = createServerFn({ method: 'GET' }).handler(
  async () => {
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.listGraphs()
      }),
    )
  },
)

export const createGraphFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(CreateGraphInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.createGraph(user, data)
      }),
    )
  })

export const updateGraphFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(UpdateGraphInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.updateGraph(user, data)
      }),
    )
  })

export const deleteGraphFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(DeleteGraphInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.deleteGraph(user, data)
      }),
    )
  })

export const addToGraphFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(GraphComponentInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.addToGraph(user, data)
      }),
    )
  })

export const removeFromGraphFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(GraphComponentInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.removeFromGraph(user, data)
      }),
    )
  })

export const deleteComponentFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(DeleteComponentInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.deleteComponent(user, data)
      }),
    )
  })

export const saveComponentPositionsFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(SaveComponentPositionsInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.saveComponentPositions(user, data)
      }),
    )
  })

const GraphSlugQuerySchema = Schema.optional(
  Schema.Struct({
    graph: Schema.optional(Schema.String),
  }),
)

export const getMeshSnapshotFn = createServerFn({ method: 'GET' })
  .validator(Schema.toStandardSchemaV1(GraphSlugQuerySchema))
  .handler(async ({ data }): Promise<MeshSnapshot> => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.getMeshSnapshot(user, data?.graph)
      }),
    )
  })

export const createTagFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(CreateTagInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.createTag(user, data)
      }),
    )
  })

export const updateTagFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(UpdateTagInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.updateTag(user, data)
      }),
    )
  })

export const deleteTagFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(DeleteTagInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.deleteTag(user, data.id)
      }),
    )
  })

export const createCustomFieldFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(CreateCustomFieldInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.createCustomField(user, data)
      }),
    )
  })

export const updateCustomFieldFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(UpdateCustomFieldInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.updateCustomField(user, data)
      }),
    )
  })

export const deleteCustomFieldFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(DeleteCustomFieldInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.deleteCustomField(user, data.id)
      }),
    )
  })

export const setComponentCustomFieldsFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(SetComponentCustomFieldsInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.setComponentCustomFields(user, data)
      }),
    )
  })

export const setDependencyCustomFieldsFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(SetDependencyCustomFieldsInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.setDependencyCustomFields(user, data)
      }),
    )
  })

export const createComponentFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(CreateComponentInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.createComponent(user, data)
      }),
    )
  })

export const setComponentTagsFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(SetComponentTagsInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.setComponentTags(user, data)
      }),
    )
  })

export const createDependencyFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(CreateDependencyInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.createDependency(user, data)
      }),
    )
  })

export const updateDependencyFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(UpdateDependencyInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.updateDependency(user, data)
      }),
    )
  })

export const deleteDependencyFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(DeleteDependencyInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.deleteDependency(user, data.id)
      }),
    )
  })

export const setDependencyTagsFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(SetDependencyTagsInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.setDependencyTags(user, data)
      }),
    )
  })

export const createEventFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(CreateEventInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.createEvent(user, data)
      }),
    )
  })

export const updateEventStatusFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(UpdateEventStatusInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.updateEventStatus(user, data)
      }),
    )
  })

export const createTagScheduleFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(CreateTagScheduleInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.createTagSchedule(user, data)
      }),
    )
  })

export const updateTagScheduleFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(UpdateTagScheduleInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.updateTagSchedule(user, data)
      }),
    )
  })

export const deleteTagScheduleFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(DeleteTagScheduleInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.deleteTagSchedule(user, data.id)
      }),
    )
  })

export const toggleSubscriptionFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(ToggleSubscriptionInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.toggleSubscription(user, data)
      }),
    )
  })

export const exportGraphFn = createServerFn({ method: 'GET' })
  .validator(Schema.toStandardSchemaV1(GraphSlugQuerySchema))
  .handler(async ({ data }) => {
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.exportGraph({
          includeEvents: true,
          graphSlug: data?.graph,
        })
      }),
    )
  })

export const importGraphFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(ImportGraphInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.importGraph(user, data)
      }),
    )
  })

export const getNodeHistoryFn = createServerFn({ method: 'GET' })
  .validator(Schema.toStandardSchemaV1(GetNodeHistoryInputSchema))
  .handler(async ({ data }) => {
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.getNodeHistory(data)
      }),
    )
  })

export const getMeshHistoryFn = createServerFn({ method: 'GET' })
  .validator(Schema.toStandardSchemaV1(GetMeshHistoryInputSchema))
  .handler(async ({ data }) => {
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.getMeshHistory(data)
      }),
    )
  })

export const getRetentionFn = createServerFn({ method: 'GET' }).handler(async () => {
  const store = await getStore()
  const [retention, usage] = await Promise.all([
    getRetention(store),
    readUsage(store, Date.now()),
  ])
  return { retention, usage }
})

export const saveRetentionFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(HistoryRetentionSchema))
  .handler(async ({ data }) => {
    if (getCurrentUser()?.role !== 'admin') {
      throw new Error('Only admins can change how long the history is kept.')
    }
    await changeRetention(await getStore(), data)
  })

export const getAlertsOverviewFn = createServerFn({ method: 'GET' }).handler(
  async () => getAlertsOverview(getCurrentUser()?.role === 'admin'),
)

function requireAlertAdmin(): void {
  if (getCurrentUser()?.role !== 'admin') {
    throw new Error('Only admins can manage alert recipients.')
  }
}

export const sendTestNotificationFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(SendTestNotificationInputSchema))
  .handler(async ({ data }) => {
    requireAlertAdmin()
    return sendTestNotification(data.recipientId, data.severity)
  })

export const saveAlertRecipientFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(SaveAlertRecipientInputSchema))
  .handler(async ({ data }) => {
    requireAlertAdmin()
    return { id: await saveRecipient(data) }
  })

export const deleteAlertRecipientFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(AlertRecipientIdInputSchema))
  .handler(async ({ data }) => {
    requireAlertAdmin()
    await deleteRecipient(data.recipientId)
  })

export const createTelegramJoinLinkFn = createServerFn({ method: 'POST' }).handler(async () => {
  requireAlertAdmin()
  return createTelegramJoinLink(await getStore())
})

export const checkTelegramJoinLinkFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(TelegramJoinCodeInputSchema))
  .handler(async ({ data }) => {
    requireAlertAdmin()
    return checkTelegramJoinLink(await getStore(), data.code)
  })

export const setAlertsMutedFn = createServerFn({ method: 'POST' })
  .validator(Schema.toStandardSchemaV1(SetAlertsMutedInputSchema))
  .handler(async ({ data }) => {
    const user = getCurrentUser()
    return runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.setAlertsMuted(user, data)
      }),
    )
  })
