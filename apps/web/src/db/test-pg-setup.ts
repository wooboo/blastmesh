import crypto from 'node:crypto'
import { Client } from 'pg'

/**
 * Generates a unique database-name prefix for this Vitest run when TEST_DATABASE_URL is set,
 * and drops every temporary test database created under that prefix after all workers finish.
 */
export default function setup() {
  const adminUrl = process.env['TEST_DATABASE_URL']?.trim()
  if (!adminUrl) return

  const prefix = `bm_test_${crypto.randomBytes(4).toString('hex')}_`
  process.env['BLASTMESH_TEST_PG_PREFIX'] = prefix

  return async () => {
    const client = new Client({ connectionString: adminUrl })
    await client.connect()
    try {
      const { rows } = await client.query<{ datname: string }>(
        `SELECT datname FROM pg_database WHERE datname LIKE $1`,
        [`${prefix}%`],
      )
      for (const { datname } of rows) {
        await client.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [datname],
        )
        const quoted = `"${datname.replace(/"/g, '""')}"`
        await client.query(`DROP DATABASE IF EXISTS ${quoted}`)
      }
    } finally {
      await client.end()
    }
  }
}
