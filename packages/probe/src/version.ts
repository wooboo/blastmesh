import { readFileSync } from 'node:fs'

// The package file lies one level above both `src` and `dist`.
const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { readonly version: string }

/** Version of this build. Every package of the repository has the same one. */
export const PROBE_VERSION = pkg.version
