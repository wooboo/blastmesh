import type { ComponentItem, Role, SessionUser } from '@/domain/schema'

export interface OidcRoleConfig {
  readonly adminGroup: string
  readonly ownerGroup: string
}

export function resolveRoleFromGroups(
  groups: ReadonlyArray<string>,
  config: OidcRoleConfig,
): Role {
  if (config.adminGroup && groups.includes(config.adminGroup)) {
    return 'admin'
  }
  if (config.ownerGroup && groups.includes(config.ownerGroup)) {
    return 'component_owner'
  }
  return 'user'
}

export function canCreateComponent(user: SessionUser | null): boolean {
  if (!user) return false
  return user.role === 'admin' || user.role === 'component_owner'
}

export function canManageComponent(
  user: SessionUser | null,
  component: Pick<ComponentItem, 'ownerGroup'>,
): boolean {
  if (!user) return false
  if (user.role === 'admin') return true
  if (user.role !== 'component_owner') return false
  if (!component.ownerGroup) return true
  return user.groups.includes(component.ownerGroup)
}

export function canManageDependencies(
  user: SessionUser | null,
  source: Pick<ComponentItem, 'ownerGroup'>,
  target: Pick<ComponentItem, 'ownerGroup'>,
): boolean {
  if (!user) return false
  if (user.role === 'admin') return true
  if (user.role !== 'component_owner') return false
  return canManageComponent(user, source) || canManageComponent(user, target)
}

export function canManageSubscriptions(user: SessionUser | null): boolean {
  return user !== null
}

export function canManageTags(user: SessionUser | null): boolean {
  if (!user) return false
  return user.role === 'admin' || user.role === 'component_owner'
}
