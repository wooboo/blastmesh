import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
  useRouter,
} from '@tanstack/react-router'
import { TanStackRouterDevtoolsPanel } from '@tanstack/react-router-devtools'
import { TanStackDevtools } from '@tanstack/react-devtools'
import { AppShell } from '@/components/AppShell'
import { TooltipProvider } from '@/components/ui/tooltip'
import { RealtimeProvider } from '@/lib/realtime'
import { THEME_INIT_SCRIPT } from '@/lib/theme'
import { getSessionInfoFn, listGraphsFn } from '@/server/functions'
import appCss from '../styles.css?url'

export const Route = createRootRoute({
  loader: async () => {
    const [session, graphs] = await Promise.all([
      getSessionInfoFn(),
      listGraphsFn(),
    ])
    return { session, graphs }
  },
  head: () => ({
    meta: [
      {
        charSet: 'utf-8',
      },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1',
      },
      {
        title: 'BlastMesh — Dependency & Downtime Impact Map',
      },
    ],
    links: [
      {
        rel: 'stylesheet',
        href: appCss,
      },
    ],
  }),
  shellComponent: RootDocument,
  component: RootLayout,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <TanStackDevtools
          config={{
            position: 'bottom-right',
          }}
          plugins={[
            {
              name: 'TanStack Router',
              render: <TanStackRouterDevtoolsPanel />,
            },
          ]}
        />
        <Scripts />
      </body>
    </html>
  )
}

function RootLayout() {
  const { session, graphs } = Route.useLoaderData()
  const router = useRouter()

  return (
    <TooltipProvider delayDuration={200}>
      <RealtimeProvider>
        <AppShell
          session={session}
          graphs={graphs}
          onSessionChanged={async () => {
            await router.invalidate()
          }}
        >
          <Outlet />
        </AppShell>
      </RealtimeProvider>
    </TooltipProvider>
  )
}
