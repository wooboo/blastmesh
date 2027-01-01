// Lists everything marked "@deprecated since X, remove in Y: use Z" and fails
// when the version in package.json has reached Y, or when a mark is malformed.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const FORMAT = /@deprecated since (\d+\.\d+\.\d+), remove in (\d+\.\d+\.\d+): \S/
const SOURCES = ['*.ts', '*.tsx', '*.js', '*.mjs', '*.css', '*.sh', '*.yml', '*.yaml', '*Dockerfile']

const parse = (version) => version.split('-')[0].split('.').map(Number)
const compare = (a, b) => {
  const [x, y] = [parse(a), parse(b)]
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

process.chdir(new URL('..', import.meta.url).pathname)
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...SOURCES],
  { encoding: 'utf8' },
)
  .split('\n')
  .filter((file) => file && file !== 'scripts/check-deprecations.mjs')

const problems = []
const planned = []
for (const file of files) {
  let lines
  try {
    lines = readFileSync(file, 'utf8').split('\n')
  } catch {
    continue // Deleted, but not committed yet.
  }
  lines.forEach((line, index) => {
    if (!line.includes('@deprecated')) return
    const where = `${file}:${index + 1}`
    const match = FORMAT.exec(line)
    if (!match) {
      problems.push(`${where}: write "@deprecated since X.Y.Z, remove in X.Y.Z: use ..."`)
    } else if (compare(match[2], match[1]) <= 0) {
      problems.push(`${where}: the removal has to come after the deprecation`)
    } else if (compare(version, match[2]) >= 0) {
      problems.push(`${where}: due for removal in ${match[2]}, and this is ${version}`)
    } else {
      planned.push(`${where}: remove in ${match[2]}`)
    }
  })
}

console.log(`Version ${version}, ${planned.length} planned removals`)
for (const line of planned) console.log(`  ${line}`)
if (problems.length > 0) {
  console.error(`\n${problems.length} problems`)
  for (const line of problems) console.error(`  ${line}`)
  process.exit(1)
}
