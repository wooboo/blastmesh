import { version } from '../../package.json'

/** Version of this build. Every package of the repository has the same one. */
export const APP_VERSION: string = version

/** Full hash of the commit this was built from, or empty when unknown. Set in vite.config.ts. */
export const APP_COMMIT = String(import.meta.env.APP_COMMIT ?? '')
