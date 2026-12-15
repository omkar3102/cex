import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'

function docker(...args: string[]) {
    return execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim()
}

export function verifyIdentity(actual: unknown, expected: string) {
    assert.match(expected, /^cex_test_[a-f0-9]{20}$/)
    if (JSON.stringify(actual) !== JSON.stringify([{ db: expected, role: expected }])) {
        throw new Error('Unexpected PostgreSQL identity. Aborting test setup.')
    }
}

export async function testDatabase(t: TestContext) {
    const name = 'cex_test_' + randomBytes(10).toString('hex')
    const password = randomBytes(24).toString('hex')
    const id = execFileSync('docker', [
        'run', '--detach', '--rm', '--pull=never', '--name', name,
        '--label', 'cex.test=' + name, '--tmpfs', '/var/lib/postgresql/data',
        '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD',
        '-e', 'POSTGRES_USER=' + name, '-e', 'POSTGRES_DB=' + name, 'postgres:17'
    ], { encoding: 'utf8', env: { ...process.env, POSTGRES_PASSWORD: password } }).trim()
    assert.match(id, /^[a-f0-9]{64}$/)
    let disconnect: (() => Promise<void>) | undefined
    t.after(async () => {
        try {
            await disconnect?.()
        } finally {
            assert.equal(JSON.parse(docker('inspect', '-f', '{{json .Config.Labels}}', id))['cex.test'], name)
            docker('stop', '-t', '5', id)
        }
    })

    const address = docker('port', id, '5432/tcp')
    assert.match(address, /^127\.0\.0\.1:\d+$/)
    const url = 'postgresql://' + name + ':' + password + '@' + address + '/' + name
    process.env.DATABASE_URL = url
    process.env.NODE_ENV = 'test'
    process.env.DOTENV_CONFIG_PATH = 'tests/.disabled-env'
    // Load the application client only after replacing any inherited URL.
    const { prisma } = await import('../src/db/prisma.js')
    disconnect = () => prisma.$disconnect()
    const identity = () => prisma.$queryRaw`SELECT current_database() AS db, current_user AS role`
    let result
    for (let attempt = 0; attempt < 60; attempt++) {
        try {
            result = await identity()
            break
        } catch {
            await delay(500)
        }
    }
    verifyIdentity(result, name)
    try {
        execFileSync(process.execPath, [
            'node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', 'tests/prisma.config.ts'
        ], { env: { ...process.env, CEX_TEST_URL: url }, stdio: 'pipe', timeout: 60000 })
    } catch {
        throw new Error('Test migration deployment failed. Check local Prisma installation and migrations.')
    }
    verifyIdentity(await identity(), name)
    return prisma
}
