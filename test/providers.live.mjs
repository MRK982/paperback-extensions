// Live regression harness for the ComicK extension's image providers.
//
// Bundles are produced with (run from the repo root):
//   npx esbuild src/ComicK/ComicKProviders.ts --bundle --platform=node --format=esm --outfile=<here>/providers.mjs --external:cheerio
//   npx esbuild src/ComicK/ComicKHelper.ts    --bundle --platform=node --format=esm --outfile=<here>/helper.mjs
// Then:  node run.mjs
//
// Network goes through curl (child_process) so the User-Agent is sent with
// browser casing (-A). Nothing is written to disk except a throwaway sink for
// image HEAD-equivalent checks.

import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync, unlinkSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const REPO = process.env.PAPERBACK_REPO ?? join(here, '..')
const require = createRequire(pathToFileURL(join(REPO, 'package.json')))
const cheerio = require('cheerio')

const { PROVIDERS } = await import(pathToFileURL(join(here, 'providers.mjs')).href)
const helper = await import(pathToFileURL(join(here, 'helper.mjs')).href)
const { CK_MIRRORS, foldTitle, titlesMatch, matchByTitle } = helper

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const TIMEOUT_S = 25

function refererFor(url) {
    const host = new URL(url).hostname
    if (host.endsWith('asurascans.com')) return 'https://asurascans.com/'
    if (host.endsWith('flamecomics.xyz')) return 'https://flamecomics.xyz/'
    if (host.endsWith('toonily.com') || host.endsWith('tnlycdn.com')) return 'https://toonily.com/'
    if (host.endsWith('mangaread.org')) return 'https://www.mangaread.org/'
    if (host.endsWith('comick.dev')) return 'https://comick.dev/'
    if (host.endsWith('comick.live')) return 'https://comick.live/'
    if (host.endsWith('comick.art')) return 'https://comick.art/'
    if (host.includes('mangadex')) return undefined
    return undefined
}

function curlArgs(url, extra = []) {
    const args = ['-s', '-L', '-m', String(TIMEOUT_S), '-A', UA]
    const ref = refererFor(url)
    if (ref) args.push('-H', `Referer: ${ref}`)
    args.push('-H', 'Accept: text/html,application/json;q=0.9,*/*;q=0.8')
    return [...args, ...extra, url]
}

const requestLog = []

function fetchRaw(url) {
    // Body first, then a marker line with status + content-type so we can gate on type.
    const out = execFileSync('curl', curlArgs(url, ['-w', '\n__CURL_META__ %{http_code} %{content_type}']), {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe']
    })
    const idx = out.lastIndexOf('\n__CURL_META__ ')
    const body = idx >= 0 ? out.slice(0, idx) : out
    const meta = idx >= 0 ? out.slice(idx + '\n__CURL_META__ '.length).trim() : ''
    const [status = '', ...typeParts] = meta.split(' ')
    const type = typeParts.join(' ')
    requestLog.push({ url, status, type, bytes: body.length })
    return { body, status: Number(status), type }
}

const ctx = {
    async fetchText(url) {
        const { body, status, type } = fetchRaw(url)
        if (status >= 400) throw new Error(`HTTP ${status} (${type}) for ${url}`)
        if (!/text\/html|application\/json|text\/plain/i.test(type)) throw new Error(`Unexpected content-type "${type}" for ${url}`)
        return body
    },
    async fetchJson(url) {
        const { body, status, type } = fetchRaw(url)
        if (status >= 400) throw new Error(`HTTP ${status} (${type}) for ${url}`)
        if (!/json/i.test(type)) throw new Error(`Non-JSON content-type "${type}" for ${url}`)
        try { return JSON.parse(body) } catch (e) { throw new Error(`JSON parse failed for ${url}: ${e.message}`) }
    },
    cheerio,
    mirror: CK_MIRRORS[0],
    preferredGroups: [],
    dataSaver: true,
    getGroupChoice: async () => undefined,
    setGroupChoice: async () => {}
}

const TITLES = [
    'Solo Leveling',
    "The Novel's Extra",
    'Second Life Ranker',
    'FFF-Class Trashero',
    "Omniscient Reader's Viewpoint"
]
const PROVIDER_IDS = (process.env.PROVIDERS ?? 'asura,flame,toonily,mangaread').split(',')

const results = []
const failures = []

async function runProvider(provider) {
    for (const title of TITLES) {
        const row = { provider: provider.id, title, key: '', newest: '', p10: '', p50: '', host: '', error: '' }
        results.push(row)
        try {
            const key = await provider.resolve(ctx, { title, lang: 'en' })
            row.key = key ?? '(none)'
            if (!key) continue

            let cov
            if (provider.coverage) {
                cov = await provider.coverage(ctx, { title, lang: 'en', key })
                row.newest = cov?.newest ?? (cov?.numbers ? `${cov.numbers.size} nums` : '(undef)')
            }

            for (const chap of ['10', '50']) {
                const field = chap === '10' ? 'p10' : 'p50'
                try {
                    const pages = await provider.pages(ctx, { mangaId: 'x', key, chap, lang: 'en', group: '' })
                    row[field] = pages.length
                    if (pages.length > 0 && !row.host) row.host = new URL(pages[0]).hostname
                    if (pages.length > 0) row[`pages${chap}`] = pages
                    const newest = Number(cov?.newest)
                    if (pages.length === 0 && !isNaN(newest) && newest >= Number(chap)) {
                        failures.push(`${provider.id} / ${title}: pages() returned [] for ch.${chap} although coverage.newest=${newest} (key=${key})`)
                    }
                } catch (e) {
                    row[field] = 'ERR'
                    row.error += `[ch${chap}] ${e.message} `
                    failures.push(`${provider.id} / ${title}: pages(ch.${chap}) threw: ${e.message}`)
                }
            }
        } catch (e) {
            row.error += e.message
            failures.push(`${provider.id} / ${title}: ${e.message}`)
        }
    }
}

const providers = PROVIDERS.filter(p => PROVIDER_IDS.includes(p.id))
await Promise.all(providers.map(runProvider))

// ---- table
const cols = ['provider', 'title', 'key', 'newest', 'p10', 'p50', 'host', 'error']
const widths = cols.map(c => Math.max(c.length, ...results.map(r => String(r[c] ?? '').length)))
const line = (vals) => vals.map((v, i) => String(v ?? '').padEnd(Math.min(widths[i], 70))).join(' | ')
console.log('\n=== Provider matrix ===')
console.log(line(cols))
console.log(widths.map(w => '-'.repeat(Math.min(w, 70))).join('-|-'))
for (const r of results) console.log(line(cols.map(c => c === 'key' && String(r[c]).length > 70 ? String(r[c]).slice(0, 67) + '...' : r[c])))

// ---- image verification: 5 URLs from one successful pages() per provider
console.log('\n=== Image checks (5 per provider) ===')
const sinkDir = mkdtempSync(join(tmpdir(), 'ck-harness-'))
const sink = join(sinkDir, 'sink.bin')
for (const p of providers) {
    const r = results.find(x => x.provider === p.id && (x.pages10?.length || x.pages50?.length))
    if (!r) { console.log(`${p.id}: no successful pages() result to verify`); continue }
    const urls = (r.pages10 ?? r.pages50).slice(0, 5)
    for (const u of urls) {
        try {
            const out = execFileSync('curl', curlArgs(u, ['-o', sink, '-w', '%{http_code} %{content_type} %{size_download}']), { encoding: 'utf8' }).trim()
            const [code, type] = out.split(' ')
            const ok = code === '200' && /^image\//.test(type)
            console.log(`${p.id.padEnd(10)} ${ok ? 'OK ' : 'BAD'} ${out.padEnd(40)} ${u}`)
            if (!ok) failures.push(`${p.id}: image URL ${u} -> ${out}`)
        } catch (e) {
            console.log(`${p.id.padEnd(10)} ERR ${e.message} ${u}`)
            failures.push(`${p.id}: image URL ${u} curl error ${e.message}`)
        }
    }
}
rmSync(sinkDir, { recursive: true, force: true })

// ---- helper unit checks
console.log('\n=== Helper unit checks ===')
const asserts = [
    ["titlesMatch(ORV straight, ORV curly)", titlesMatch("Omniscient Reader's Viewpoint", 'Omniscient Reader\u2019s Viewpoint'), true],
    ["titlesMatch(Solo Leveling, Solo Leveling: Ragnarok)", titlesMatch('Solo Leveling', 'Solo Leveling: Ragnarok'), false],
    ["titlesMatch(Novel's Extra, Novel&#039;s Extra)", titlesMatch("The Novel's Extra", 'The Novel&#039;s Extra'), true],
    ['titlesMatch("", "")', titlesMatch('', ''), false],
    ['foldTitle("FFF-Class Trashero")', foldTitle('FFF-Class Trashero'), 'fffclasstrashero'],
    ['matchByTitle picks exact over prefix', matchByTitle([{ t: 'Solo Leveling: Ragnarok' }, { t: 'Solo Leveling' }], 'Solo Leveling', r => [r.t])?.t, 'Solo Leveling']
]
for (const [name, got, want] of asserts) {
    const ok = got === want
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} -> ${JSON.stringify(got)}${ok ? '' : ` (expected ${JSON.stringify(want)})`}`)
    if (!ok) failures.push(`helper: ${name} -> ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`)
}

// ---- request log (status/type per URL) for diagnosis
console.log('\n=== Request log ===')
for (const r of requestLog) console.log(`${String(r.status).padEnd(4)} ${r.type.padEnd(32).slice(0, 32)} ${String(r.bytes).padStart(8)}  ${r.url}`)

console.log('\n=== Failures ===')
if (failures.length === 0) console.log('none')
for (const f of failures) console.log('- ' + f)
process.exitCode = failures.length ? 1 : 0
