import { useEffect, useState } from 'react'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import {
  BellRing,
  CalendarClock,
  Check,
  ChevronsUpDown,
  FolderGit2,
  History,
  KeyRound,
  Layers,
  LogOut,
  Monitor,
  Moon,
  Network,
  Pause,
  Pencil,
  Plus,
  Radio,
  Settings,
  Shield,
  Sun,
  Trash2,
} from 'lucide-react'
import { AppVersion } from '@/components/AppVersion'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import type { GraphItem, Role } from '@/domain/schema'
import { useRealtime } from '@/lib/realtime'
import { applyTheme, readThemeCookie, type ThemeMode } from '@/lib/theme'
import { cn } from '@/lib/utils'
import {
  createGraphFn,
  deleteGraphFn,
  updateGraphFn,
  type SessionInfo,
} from '@/server/functions'
import { canManageTags } from '@/server/rbac'

interface AppShellProps {
  readonly session: SessionInfo
  readonly graphs: ReadonlyArray<GraphItem>
  readonly onSessionChanged: () => Promise<void>
  readonly children: React.ReactNode
}

const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  component_owner: 'Owner',
  user: 'User',
}

export function AppShell({
  session,
  graphs,
  onSessionChanged,
  children,
}: AppShellProps) {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const searchObj = useRouterState({
    select: (s) => s.location.search as Record<string, unknown>,
  })
  const navigate = useNavigate()
  const realtime = useRealtime()
  const [theme, setTheme] = useState<ThemeMode>('system')
  const [devDialogOpen, setDevDialogOpen] = useState(false)
  const [devToken, setDevToken] = useState('dev-local-token')
  const [devRole, setDevRole] = useState<Role>(session.user?.role ?? 'admin')
  const [authError, setAuthError] = useState<string | null>(null)
  const [authBusy, setAuthBusy] = useState(false)

  // Multi-graph management dialog state
  const [graphDialogMode, setGraphDialogMode] = useState<
    'create' | 'rename' | null
  >(null)
  const [graphName, setGraphName] = useState('')
  const [graphSlugInput, setGraphSlugInput] = useState('')
  const [graphDesc, setGraphDesc] = useState('')
  const [graphBusy, setGraphBusy] = useState(false)
  const [graphError, setGraphError] = useState<string | null>(null)

  const [deleteGraphOpen, setDeleteGraphOpen] = useState(false)
  const [deleteOwnComponents, setDeleteOwnComponents] = useState(false)
  const canManageGraphs = canManageTags(session.user)
  const requestedGraphSlug =
    typeof searchObj.graph === 'string' && searchObj.graph.trim()
      ? searchObj.graph.trim().toLowerCase()
      : 'default'
  const activeGraph =
    graphs.find((g) => g.slug === requestedGraphSlug) ?? graphs[0] ?? null
  const activeGraphSlug = activeGraph?.slug ?? 'default'
  const navSearch =
    activeGraphSlug !== 'default' ? { graph: activeGraphSlug } : {}

  function switchGraph(slug: string) {
    const targetPath =
      pathname === '/' ||
      pathname === '/calendar' ||
      pathname === '/alerts' ||
      pathname === '/history' ||
      pathname === '/components' ||
      pathname === '/settings'
        ? pathname
        : '/'
    void navigate({
      to: targetPath,
      search: slug !== 'default' ? { graph: slug } : {},
    })
  }

  function openCreateGraph() {
    setGraphName('')
    setGraphSlugInput('')
    setGraphDesc('')
    setGraphError(null)
    setGraphDialogMode('create')
  }

  function openRenameGraph() {
    if (!activeGraph) return
    setGraphName(activeGraph.name)
    setGraphSlugInput(activeGraph.slug)
    setGraphDesc(activeGraph.description)
    setGraphError(null)
    setGraphDialogMode('rename')
  }

  async function handleSaveGraph(e: React.FormEvent) {
    e.preventDefault()
    setGraphBusy(true)
    setGraphError(null)
    try {
      if (graphDialogMode === 'create') {
        const slug =
          graphSlugInput.trim() ||
          graphName
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/(^-|-$)/g, '')
        const created = await createGraphFn({
          data: {
            name: graphName,
            slug,
            description: graphDesc,
          },
        })
        setGraphDialogMode(null)
        await onSessionChanged()
        switchGraph(created.slug)
      } else if (graphDialogMode === 'rename' && activeGraph) {
        await updateGraphFn({
          data: {
            id: activeGraph.id,
            name: graphName,
            description: graphDesc,
          },
        })
        setGraphDialogMode(null)
        await onSessionChanged()
      }
    } catch (err) {
      setGraphError(
        err instanceof Error ? err.message : 'Failed to save graph.',
      )
    } finally {
      setGraphBusy(false)
    }
  }

  function openDeleteGraph() {
    setGraphError(null)
    setDeleteOwnComponents(false)
    setDeleteGraphOpen(true)
  }

  async function handleDeleteActiveGraph() {
    if (!activeGraph || graphs.length <= 1) return
    setGraphBusy(true)
    setGraphError(null)
    try {
      await deleteGraphFn({ data: { id: activeGraph.id, deleteOwnComponents } })
      setDeleteGraphOpen(false)
      const fallback = graphs.find((g) => g.id !== activeGraph.id)
      await onSessionChanged()
      switchGraph(fallback?.slug ?? 'default')
    } catch (err) {
      setGraphError(err instanceof Error ? err.message : 'Failed to delete graph.')
    } finally {
      setGraphBusy(false)
    }
  }

  useEffect(() => {
    setTheme(readThemeCookie())
  }, [])

  function handleThemeChange(next: ThemeMode) {
    setTheme(next)
    applyTheme(next)
  }

  async function handleDevLogin(e: React.FormEvent) {
    e.preventDefault()
    setAuthBusy(true)
    setAuthError(null)
    try {
      const res = await fetch('/api/auth/dev-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: devToken, role: devRole }),
      })
      const payload = (await res.json()) as { error?: string }
      if (!res.ok) {
        setAuthError(payload.error ?? 'Dev sign-in failed.')
        return
      }
      setDevDialogOpen(false)
      await onSessionChanged()
    } catch {
      setAuthError('Could not reach dev auth endpoint.')
    } finally {
      setAuthBusy(false)
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' })
    await onSessionChanged()
  }

  const navItems = [
    { to: '/' as const, label: 'Mesh', icon: Network },
    { to: '/history' as const, label: 'History', icon: History },
    { to: '/calendar' as const, label: 'Calendar', icon: CalendarClock },
    { to: '/alerts' as const, label: 'Alerts', icon: BellRing },
    { to: '/components' as const, label: 'Components', icon: Layers },
    { to: '/settings' as const, label: 'Settings', icon: Settings },
  ]

  const renderNav = (className: string) => (
    <nav
      className={cn('items-center gap-1', className)}
      aria-label="Main navigation"
    >
      {navItems.map((item) => {
        const Icon = item.icon
        const active = pathname === item.to
        return (
          <Link
            key={item.to}
            to={item.to}
            search={navSearch}
            aria-label={item.label}
            className={cn(
              'inline-flex min-h-9 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors',
              active
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
            )}
          >
            <Icon className="h-4 w-4" />
            <span className="hidden sm:inline md:hidden xl:inline">
              {item.label}
            </span>
          </Link>
        )
      })}
    </nav>
  )

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur-xs">
        <div className="flex h-14 items-center justify-between gap-1.5 px-2.5 md:px-5">
          <div className="flex min-w-0 items-center gap-2 md:gap-5">
            <Link
              to="/"
              search={navSearch}
              className="flex shrink-0 items-center gap-2 font-semibold tracking-tight"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <Network className="h-4 w-4" />
              </span>
              <span className="hidden text-base xs:inline sm:inline">
                BlastMesh
              </span>
            </Link>

            {/* Graph Switcher */}
            {graphs.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 max-w-44 gap-1.5 px-2.5 text-xs font-medium"
                    aria-label="Switch graph"
                  >
                    <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">
                      {activeGraph?.name ?? 'Default Graph'}
                    </span>
                    <ChevronsUpDown className="h-3 w-3 shrink-0 opacity-60" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-60">
                  <DropdownMenuLabel className="text-xs text-muted-foreground">
                    Graphs ({graphs.length})
                  </DropdownMenuLabel>
                  {graphs.map((g) => (
                    <DropdownMenuItem
                      key={g.id}
                      onClick={() => switchGraph(g.slug)}
                      className="flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">
                          {g.name}
                        </div>
                        <div className="truncate font-mono text-[10px] text-muted-foreground">
                          {g.slug}
                        </div>
                      </div>
                      {g.slug === activeGraphSlug && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                      )}
                    </DropdownMenuItem>
                  ))}
                  {canManageGraphs && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={openCreateGraph}>
                        <Plus className="mr-2 h-3.5 w-3.5" />
                        New Graph
                      </DropdownMenuItem>
                      {activeGraph && (
                        <DropdownMenuItem onClick={openRenameGraph}>
                          <Pencil className="mr-2 h-3.5 w-3.5" />
                          Rename &ldquo;{activeGraph.name}&rdquo;
                        </DropdownMenuItem>
                      )}
                      {activeGraph && graphs.length > 1 && (
                        <DropdownMenuItem
                          onClick={openDeleteGraph}
                          className="text-destructive focus:text-destructive"
                        >
                          <Trash2 className="mr-2 h-3.5 w-3.5" />
                          Delete &ldquo;{activeGraph.name}&rdquo;
                        </DropdownMenuItem>
                      )}
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {renderNav('hidden md:flex')}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* Only where the navigation leaves room. It is always at the bottom of Settings. */}
            <AppVersion className="mr-1 hidden lg:max-xl:inline min-[1400px]:inline" />

            {/* Live SSE indicator / pause toggle */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={realtime.togglePaused}
                  className="h-8 gap-1.5 px-2 text-xs font-medium"
                  aria-label={
                    realtime.paused
                      ? 'Resume live SSE updates'
                      : 'Pause live SSE updates'
                  }
                >
                  {realtime.status === 'live' ? (
                    <>
                      <span className="relative flex h-2 w-2">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-70" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                      </span>
                      <span className="hidden text-emerald-600 dark:text-emerald-400 sm:inline">
                        Live
                      </span>
                    </>
                  ) : realtime.status === 'connecting' ? (
                    <>
                      <Radio className="h-3.5 w-3.5 animate-pulse text-amber-500" />
                      <span className="hidden text-amber-600 dark:text-amber-400 sm:inline">
                        Syncing
                      </span>
                    </>
                  ) : (
                    <>
                      <Pause className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="hidden text-muted-foreground sm:inline">
                        Paused
                      </span>
                    </>
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {realtime.status === 'live'
                  ? 'Live updates connected (SSE). Click to pause.'
                  : realtime.status === 'connecting'
                    ? 'Connecting to live event stream (SSE)...'
                    : 'Live updates paused. Click to resume.'}
              </TooltipContent>
            </Tooltip>

            {/* Theme menu */}
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-9 w-9"
                      aria-label="Toggle theme"
                    >
                      {theme === 'dark' ? (
                        <Moon className="h-4 w-4" />
                      ) : theme === 'light' ? (
                        <Sun className="h-4 w-4" />
                      ) : (
                        <Monitor className="h-4 w-4" />
                      )}
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>Theme ({theme})</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => handleThemeChange('system')}>
                  <Monitor className="mr-2 h-4 w-4" />
                  System
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleThemeChange('light')}>
                  <Sun className="mr-2 h-4 w-4" />
                  Light
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleThemeChange('dark')}>
                  <Moon className="mr-2 h-4 w-4" />
                  Dark
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Auth / Role menu */}
            {session.user ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9 gap-2 px-2.5"
                  >
                    <Shield className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="hidden max-w-28 truncate sm:inline">
                      {session.user.name}
                    </span>
                    <Badge variant="secondary" className="text-[11px]">
                      {ROLE_LABELS[session.user.role]}
                    </Badge>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuLabel>
                    <div className="text-sm font-medium">
                      {session.user.name}
                    </div>
                    <div className="text-xs font-normal text-muted-foreground">
                      {session.user.email ?? session.user.sub}
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {session.authMode === 'dev' && (
                    <DropdownMenuItem onClick={() => setDevDialogOpen(true)}>
                      <KeyRound className="mr-2 h-4 w-4" />
                      Switch dev role / token
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={handleLogout}>
                    <LogOut className="mr-2 h-4 w-4" />
                    Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : session.authMode === 'oidc' ? (
              <Button asChild size="sm" className="h-9">
                <a href="/api/auth/login">Sign in with OIDC</a>
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="h-9 gap-1.5"
                onClick={() => setDevDialogOpen(true)}
              >
                <KeyRound className="h-3.5 w-3.5" />
                Dev sign in
              </Button>
            )}
          </div>
        </div>
        {renderNav('flex justify-around border-t px-2.5 py-1 md:hidden')}
      </header>

      <main className="flex min-h-0 flex-1 flex-col">{children}</main>

      <Dialog open={deleteGraphOpen} onOpenChange={setDeleteGraphOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete &ldquo;{activeGraph?.name}&rdquo;</DialogTitle>
            <DialogDescription>
              Its components stay, with their dependencies, history and alerts. You find them under
              Components.
            </DialogDescription>
          </DialogHeader>
          {session.user?.role === 'admin' && (
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="delete-own-components">
                Also delete the components that are on no other graph
              </Label>
              <Switch
                id="delete-own-components"
                checked={deleteOwnComponents}
                onCheckedChange={setDeleteOwnComponents}
              />
            </div>
          )}
          {graphError && <p className="text-xs text-destructive">{graphError}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleteGraphOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={graphBusy} onClick={handleDeleteActiveGraph}>
              Delete graph
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={graphDialogMode !== null}
        onOpenChange={(open) => !open && setGraphDialogMode(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {graphDialogMode === 'create' ? 'Create New Graph' : 'Rename Graph'}
            </DialogTitle>
            <DialogDescription>
              {graphDialogMode === 'create'
                ? 'A graph is a view: it shows the components you add to it and the dependencies between them. Graphs can share components.'
                : 'Update the display name and description for this graph.'}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveGraph} className="space-y-4">
            {graphError && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {graphError}
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="graph-name">Graph name</Label>
              <Input
                id="graph-name"
                required
                placeholder="e.g. Banking Core / Homelab"
                value={graphName}
                onChange={(e) => setGraphName(e.target.value)}
              />
            </div>
            {graphDialogMode === 'create' && (
              <div className="space-y-1.5">
                <Label htmlFor="graph-slug">Slug (URL &amp; API id)</Label>
                <Input
                  id="graph-slug"
                  placeholder="auto-generated from name"
                  value={graphSlugInput}
                  onChange={(e) => setGraphSlugInput(e.target.value)}
                />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="graph-desc">Description (optional)</Label>
              <Input
                id="graph-desc"
                placeholder="What systems does this graph map?"
                value={graphDesc}
                onChange={(e) => setGraphDesc(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setGraphDialogMode(null)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={graphBusy}>
                {graphDialogMode === 'create' ? 'Create Graph' : 'Save'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={devDialogOpen} onOpenChange={setDevDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Development Token Sign-In</DialogTitle>
            <DialogDescription>
              Local development auth (replaced by OIDC in production). Choose a
              role to test RBAC permissions.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleDevLogin} className="space-y-4">
            {authError && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {authError}
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="dev-token">DEV_AUTH_TOKEN</Label>
              <Input
                id="dev-token"
                type="password"
                required
                value={devToken}
                onChange={(e) => setDevToken(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="dev-role">Role</Label>
              <Select
                value={devRole}
                onValueChange={(v) => setDevRole(v as Role)}
              >
                <SelectTrigger id="dev-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="admin">
                    Admin (manage all components &amp; events)
                  </SelectItem>
                  <SelectItem value="component_owner">
                    Component Owner (manage owned teams)
                  </SelectItem>
                  <SelectItem value="user">
                    User (view &amp; monitor components)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setDevDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={authBusy}>
                Apply Session
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
