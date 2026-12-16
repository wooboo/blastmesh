import { useEffect, useState } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import {
  CalendarClock,
  KeyRound,
  Layers,
  LogOut,
  Monitor,
  Moon,
  Network,
  Settings,
  Shield,
  Sun,
} from 'lucide-react'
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
import type { Role } from '@/domain/schema'
import { applyTheme, readThemeCookie, type ThemeMode } from '@/lib/theme'
import { cn } from '@/lib/utils'
import type { SessionInfo } from '@/server/functions'

interface AppShellProps {
  readonly session: SessionInfo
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
  onSessionChanged,
  children,
}: AppShellProps) {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const [theme, setTheme] = useState<ThemeMode>('system')
  const [devDialogOpen, setDevDialogOpen] = useState(false)
  const [devToken, setDevToken] = useState('dev-local-token')
  const [devRole, setDevRole] = useState<Role>(session.user?.role ?? 'admin')
  const [authError, setAuthError] = useState<string | null>(null)
  const [authBusy, setAuthBusy] = useState(false)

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
    { to: '/calendar' as const, label: 'Calendar', icon: CalendarClock },
    { to: '/components' as const, label: 'Components', icon: Layers },
    { to: '/settings' as const, label: 'Settings', icon: Settings },
  ]

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur-xs">
        <div className="flex h-14 items-center justify-between gap-1.5 px-2.5 md:px-5">
          <div className="flex min-w-0 items-center gap-2 md:gap-5">
            <Link
              to="/"
              className="flex shrink-0 items-center gap-2 font-semibold tracking-tight"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <Network className="h-4 w-4" />
              </span>
              <span className="hidden text-base xs:inline sm:inline">
                BlastMesh
              </span>
            </Link>

            <nav className="flex items-center gap-1" aria-label="Main navigation">
              {navItems.map((item) => {
                const Icon = item.icon
                const active = pathname === item.to
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={cn(
                      'inline-flex min-h-9 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors',
                      active
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    <span className="hidden sm:inline">{item.label}</span>
                  </Link>
                )
              })}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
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
      </header>

      <main className="flex min-h-0 flex-1 flex-col">{children}</main>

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
