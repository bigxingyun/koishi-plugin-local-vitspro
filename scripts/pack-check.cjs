const { execSync } = require('node:child_process')
const { readFileSync } = require('node:fs')

/**
 * npm 包内容检查（D05）：必须带 lib/presets/docs/readme，不能带 tests/密钥。
 */
const output = execSync('npm pack --dry-run --json', {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
})
const parsed = JSON.parse(output)
const pkg = parsed[Object.keys(parsed)[0]]
const files = pkg.files.map((item) => String(item.path).replaceAll('\\', '/'))

const required = [
    'lib/index.js',
    'presets/vits-simple-api/adapter.json',
    'presets/qq-voice/adapter.js',
    'docs/adapter-spec.md',
    'docs/migration-0.2.md',
    'docs/quickstart.md',
    'readme.md',
    'CHANGELOG.md'
]

const forbidden = [/^tests\//, /^node_modules\//, /密钥/, /\.npmrc/, /^src\//, /^scripts\//]

const missing = required.filter((item) => !files.includes(item))
const leaked = files.filter((file) => forbidden.some((rule) => rule.test(file)))
const secrets = files.filter(
    (file) => /(secret|token|key).*\.(txt|json|ya?ml)$/i.test(file) && !file.startsWith('presets/')
)

console.log(`包内文件：${files.length}（${pkg.version}）`)
if (missing.length) console.error(`缺少：${missing.join(', ')}`)
if (leaked.length) console.error(`不应包含：${leaked.slice(0, 20).join(', ')}`)
if (secrets.length) console.error(`可疑密钥文件：${secrets.join(', ')}`)

const changelog = readFileSync('CHANGELOG.md', 'utf8')
const changelogOk = changelog.includes('0.2.0-alpha')
if (!changelogOk) console.error('CHANGELOG 缺少 0.2.0-alpha 条目')

if (missing.length || leaked.length || secrets.length || !changelogOk) {
    process.exitCode = 1
} else {
    console.log('npm pack 内容检查通过')
}
