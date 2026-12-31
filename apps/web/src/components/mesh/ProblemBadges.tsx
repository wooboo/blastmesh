import { AlertTriangle } from 'lucide-react'
import type { ComponentProblem } from '@/domain/alert-tags'
import { SEVERITY_LABELS, type AlertSeverity } from '@/domain/severity'

const LEVEL_COLORS: Readonly<Record<AlertSeverity, string>> = {
  critical: '#dc2626',
  warning: '#f59e0b',
  info: '#0ea5e9',
}

export function problemColor({ tag, level }: ComponentProblem): string {
  return tag.color ?? LEVEL_COLORS[level]
}

/** Names of the tags that alert, on the component they are about. */
export function ProblemBadges({
  problems,
}: {
  readonly problems: ReadonlyArray<ComponentProblem>
}) {
  if (problems.length === 0) return null
  return (
    <span className="flex flex-wrap gap-1">
      {problems.map((problem) => {
        const color = problemColor(problem)
        return (
          <span
            key={problem.tag.id}
            title={`${SEVERITY_LABELS[problem.level]}\n${problem.reason}`}
            className="inline-flex max-w-full items-center gap-1 rounded px-1.5 py-px text-[11px] leading-4 font-medium text-foreground"
            style={{ backgroundColor: `color-mix(in oklch, ${color} 28%, transparent)` }}
          >
            <AlertTriangle aria-hidden className="h-3 w-3 shrink-0" style={{ color }} />
            <span className="truncate">{problem.tag.name}</span>
          </span>
        )
      })}
    </span>
  )
}
