import { config } from 'dotenv'
import { Client } from 'pg'
import { reconcile } from './db/reconciliation.js'

config({ quiet: true })
async function main() {
    if (!process.env.DATABASE_URL) throw new Error('Missing database configuration')
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    try {
        await client.connect()
        await client.query('BEGIN READ ONLY')
        const issues = await reconcile(client)
        await client.query('COMMIT')
        console.log(JSON.stringify({ ok: issues.length === 0, issues }, null, 2))
        if (issues.length) process.exitCode = 1
    } finally {
        await client.end()
    }
}

main().catch(error => {
    // Never log connection strings or database credentials.
    const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'CONFIG_OR_CONNECTION'
    console.error('Reconciliation could not complete (' + code + '). Check DATABASE_URL and migrations.')
    process.exitCode = 2
})
