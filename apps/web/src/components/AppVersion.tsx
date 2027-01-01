import { APP_COMMIT, APP_VERSION } from '@/lib/version'
import { cn } from '@/lib/utils'

const REPOSITORY_URL = 'https://github.com/wooboo/blastmesh'

/** Version and commit of this build, linked to its source. */
export function AppVersion({ className }: { readonly className?: string }) {
  return (
    <a
      href={APP_COMMIT ? `${REPOSITORY_URL}/commit/${APP_COMMIT}` : REPOSITORY_URL}
      target="_blank"
      rel="noreferrer"
      title={`BlastMesh ${APP_VERSION}${APP_COMMIT ? `, commit ${APP_COMMIT}` : ''}`}
      className={cn(
        'font-mono text-[11px] whitespace-nowrap text-muted-foreground hover:text-foreground hover:underline',
        className,
      )}
    >
      v{APP_VERSION}
      {APP_COMMIT && ` · ${APP_COMMIT.slice(0, 7)}`}
    </a>
  )
}
