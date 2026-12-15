const url = process.env.CEX_TEST_URL
if (!url || !/^postgresql:\/\/(cex_test_[a-f0-9]{20}):[a-f0-9]{48}@127\.0\.0\.1:\d+\/\1$/.test(url)) {
    throw new Error('Test database configuration missing or invalid')
}
export default {
    schema: '../prisma/schema.prisma',
    migrations: { path: '../prisma/migrations' },
    datasource: { url },
}
