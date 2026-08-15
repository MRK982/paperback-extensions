/* ------------------------------------------------------------------ *
 * Hosts
 *
 * Official ComicK (comick.dev) is the sole authority for catalogue,
 * filtering, tags, ratings and recommendations - per comick.statuspage.io
 * it is the only official domain. It stopped serving chapter images when
 * it became a tracking/wiki site, so page images (and only page images)
 * are transported through a mirror.
 * ------------------------------------------------------------------ */

export const CK_API = 'https://api.comick.dev'
export const CK_SITE = 'https://comick.dev'
export const CK_COVERS = 'https://meo.comick.pictures'

export const CK_MIRRORS = [
    'https://comick.live',
    'https://comick.art'
]

/**
 * Asura Scans' own API and CDN. First-party, so the images are the ones the
 * scanlator published and the host has no reason to throttle its own readers:
 * 21 images fetched 16-at-once all return 200, where the ComicK mirror's CDN
 * failed 59 of 60 under the same load.
 */
export const ASURA_API = 'https://api.asurascans.com'
export const ASURA_SITE = 'https://asurascans.com'

/** MangaDex: official, documented, pure JSON, no ad layer. */
export const MD_API = 'https://api.mangadex.org'

export const FLAME_SITE = 'https://flamecomics.xyz'
export const FLAME_CDN = 'https://cdn.flamecomics.xyz'

/**
 * Madara is a WordPress theme, so every site running it answers the same
 * search URL and lays its reader out the same way. One implementation
 * therefore covers all of them; adding a site is adding a row here.
 * Only large, manhwa-heavy sites earn a place - a small site adds latency
 * to every lookup without covering anything the others miss.
 */
export const MADARA_SITES: { id: string, name: string, site: string, hosts: string[] }[] = [
    // `hosts` must include the image CDN as well as the site: Toonily serves
    // its pages from data.tnlycdn.com and rejects a request whose referer
    // does not name toonily.com.
    { id: 'toonily', name: 'Toonily', site: 'https://toonily.com', hosts: ['toonily.com', 'tnlycdn.com'] },
    { id: 'mangaread', name: 'MangaRead', site: 'https://www.mangaread.org', hosts: ['mangaread.org'] }
]

/**
 * ComicK expects repeated plain query keys (genres=a&genres=b).
 * Verified against the live API: the bracketed `genres[]=a` form that
 * Paperback's stock URLBuilder emits is silently ignored, as are numeric
 * genre ids - slugs only.
 */
export class CKUrlBuilder {
    private parameters: [string, string][] = []
    private pathComponents: string[] = []
    private baseUrl: string

    constructor(baseUrl: string) {
        this.baseUrl = baseUrl.replace(/\/+$/, '')
    }

    addPath(component: string | number): CKUrlBuilder {
        this.pathComponents.push(String(component).replace(/^\/+|\/+$/g, ''))
        return this
    }

    addQuery(key: string, value: unknown): CKUrlBuilder {
        if (value === undefined || value === null || value === '') return this

        if (Array.isArray(value)) {
            for (const item of value) {
                if (item === undefined || item === null || item === '') continue
                this.parameters.push([key, String(item)])
            }
            return this
        }

        this.parameters.push([key, String(value)])
        return this
    }

    build(): string {
        let url = this.baseUrl
        if (this.pathComponents.length > 0) url += '/' + this.pathComponents.join('/')

        if (this.parameters.length > 0) {
            url += '?' + this.parameters
                .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
                .join('&')
        }

        return url
    }
}

/* ------------------------------------------------------------------ *
 * Value maps
 * ------------------------------------------------------------------ */

export const CK_STATUS: Record<number, string> = {
    1: 'Ongoing',
    2: 'Completed',
    3: 'Cancelled',
    4: 'Hiatus'
}

export const CK_DEMOGRAPHICS: Record<string, string> = {
    '1': 'Shounen',
    '2': 'Josei',
    '3': 'Seinen',
    '4': 'Shoujo'
}

export const CK_COUNTRIES: Record<string, string> = {
    cn: 'Manhua (CN)',
    kr: 'Manhwa (KR)',
    jp: 'Manga (JP)'
}

export const CK_CONTENT_RATINGS: Record<string, string> = {
    safe: 'Safe',
    suggestive: 'Suggestive',
    erotica: 'Erotica',
    pornographic: 'Pornographic'
}

/** Verified enum, returned by the API itself on an invalid value. */
export const CK_SORTS: Record<string, string> = {
    user_follow_count: 'Most Followed',
    follow: 'Trending Follows',
    view: 'Most Viewed',
    rating: 'Highest Rated',
    average_rating: 'Best Average Rating',
    uploaded: 'Recently Updated',
    created_at: 'Newly Added'
}

export function mapStatus(status: number, translationCompleted?: boolean): string {
    if (status === 2) return translationCompleted === false ? 'Publishing Finished' : 'Completed'
    return CK_STATUS[status] ?? 'Unknown'
}

export function coverUrl(b2key: string | undefined | null): string {
    if (!b2key) return ''
    if (b2key.startsWith('http')) return b2key
    return `${CK_COVERS}/${b2key}`
}

/* ------------------------------------------------------------------ *
 * Chapter identity
 *
 * The chapter list comes from official ComicK, whose chapter ids do not
 * exist on the mirror. The id therefore carries what is needed to look
 * the chapter up on the mirror at read time (chapter number + language),
 * plus the scanlation group so the same group's release is preferred
 * when several have published the same chapter.
 * ------------------------------------------------------------------ */

export function encodeChapterId(chap: string, lang: string, group: string): string {
    return [chap, lang, group.replace(/\|/g, '/')].join('|')
}

export function decodeChapterId(chapterId: string): {
    chap: string
    lang: string
    group: string
} {
    const [chap = '', lang = 'en', ...rest] = chapterId.split('|')
    return { chap, lang, group: rest.join('|') }
}

/**
 * Group names differ in spelling between official ComicK and the mirror
 * ("asurascans" vs "Asura", "Flame Scans" vs "flamecomics"), so matching
 * is done on a squashed alphanumeric prefix rather than equality.
 */
export function groupKey(name: string | undefined | null): string {
    return (name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function groupsMatch(a: string | undefined | null, b: string | undefined | null): boolean {
    const x = groupKey(a)
    const y = groupKey(b)
    if (!x || !y) return false
    return x === y || x.startsWith(y) || y.startsWith(x)
}

/* ------------------------------------------------------------------ *
 * Misc
 * ------------------------------------------------------------------ */

export function stripHtml(input: string | undefined | null): string {
    if (!input) return ''
    return input
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n\n')
        .replace(/<[^>]+>/g, '')
        .replace(/\[\/?[a-z]+\]/gi, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, '\'')
        .replace(/&nbsp;/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

/** Months since an ISO timestamp; Infinity when absent. */
export function monthsSince(iso: string | undefined | null): number {
    if (!iso) return Infinity
    const then = new Date(iso).getTime()
    if (isNaN(then)) return Infinity
    return (Date.now() - then) / (1000 * 60 * 60 * 24 * 30.44)
}

export function parseJsonScript<T>(cheerio: any, html: string, selector: string): T {
    const $ = cheerio.load(html)
    const raw = $(selector).html() ?? $(selector).text()
    if (!raw || raw.trim().length === 0) {
        throw new Error(`Could not read embedded data ("${selector}"). The mirror layout may have changed, or a Cloudflare challenge was returned instead of the page.`)
    }
    return JSON.parse(raw) as T
}

/**
 * ComicK's top-level `title` is frequently a romanisation or an old fan
 * translation - "I am the only the one who levels up" for Solo Leveling,
 * "Muhanui Mabeopsa" for The Infinite Mage. The English entry in md_titles is
 * almost always the recognisable name, so prefer it.
 *
 * The exception is abbreviations: Omniscient Reader's Viewpoint has "ORV"
 * flagged as its default English title, which is worse than what it replaces.
 * Anything short and largely uppercase is treated as an acronym and skipped
 * in favour of the longest English title.
 */
export function bestEnglishTitle(
    fallback: string,
    titles: { title: string, lang?: string, is_default?: boolean }[] | undefined
): string {
    const english = (titles ?? [])
        .filter(t => t?.title && (t.lang === 'en' || t.lang === 'en-us'))
        .map(t => ({ title: t.title.trim(), isDefault: !!t.is_default }))
        .filter(t => t.title.length > 0)

    if (english.length === 0) return fallback

    const looksLikeAcronym = (value: string): boolean => {
        const letters = value.replace(/[^A-Za-z]/g, '')
        if (letters.length === 0) return false
        const upper = letters.replace(/[^A-Z]/g, '').length
        return value.length <= 6 && upper / letters.length >= 0.8
    }

    const preferred = english.find(t => t.isDefault) ?? english[0]!
    if (!looksLikeAcronym(preferred.title)) return preferred.title

    const spelled = english
        .filter(t => !looksLikeAcronym(t.title))
        .sort((a, b) => b.title.length - a.title.length)[0]

    return spelled?.title ?? fallback
}

/**
 * Picks the English title that best matches what the reader typed.
 *
 * ComicK often holds many English names for one series - seven for Revenge of
 * the Iron-Blooded Sword Hound - and flags one as canonical, which is
 * frequently not the name people use. Searching "iron blooded sword hound"
 * and being shown "Revenge of the Baskerville Bloodhound" looks like the
 * wrong result. Showing whichever title the query actually matched fixes that
 * generally, with no per-series knowledge.
 */
export function titleForQuery(
    query: string | undefined,
    fallback: string,
    titles: { title: string, lang?: string, is_default?: boolean }[] | undefined
): string {
    const trimmed = (query ?? '').trim().toLowerCase()
    if (trimmed.length < 3) return bestEnglishTitle(fallback, titles)

    const tokens = trimmed.split(/\s+/).filter(t => t.length > 2)
    if (tokens.length === 0) return bestEnglishTitle(fallback, titles)

    const candidates = (titles ?? [])
        .filter(t => t?.title && (t.lang === 'en' || t.lang === 'en-us'))
        .map(t => t.title.trim())
        .filter(t => t.length > 0)

    let best = ''
    let bestScore = 0

    for (const candidate of candidates) {
        const lower = candidate.toLowerCase()
        const score = tokens.filter(token => lower.includes(token)).length
        if (score > bestScore) {
            bestScore = score
            best = candidate
        }
    }

    // Only override the canonical name when the match is meaningful.
    if (best && bestScore >= Math.min(2, tokens.length)) return best
    return bestEnglishTitle(fallback, titles)
}

const CONTRACTIONS = new Set(['s', 't', 'd', 'm', 'll', 're', 've'])

const SMALL_WORDS = new Set(['a', 'an', 'and', 'of', 'the', 'to', 'in', 'is', 'for', 'on', 'at', 'with'])

/**
 * Derives a readable English title from a ComicK slug.
 *
 * The group endpoint returns no md_titles, so romanised names like
 * "Muhanui Mabeopsa" have nothing to fall back on - but the slug is built
 * from the English name: 01-infinite-mage, 00-solo-leveling,
 * 03-return-of-the-iron-blooded-hound. Leading sort prefixes and trailing
 * disambiguators are stripped.
 */
export function titleFromSlug(slug: string): string {
    const cleaned = slug
        .replace(/^\d+-/, '')
        .replace(/-\d+$/, '')

    const words: string[] = []

    for (const raw of cleaned.split('-')) {
        if (!raw) continue

        // Slugs strip apostrophes, so contractions arrive as loose tokens:
        // "reader-s-viewpoint" -> "Reader's Viewpoint",
        // "couldn-t-protect"   -> "Couldn't Protect".
        if (CONTRACTIONS.has(raw) && words.length > 0) {
            words[words.length - 1] += "'" + raw
            continue
        }

        // Vowel-less short tokens are acronyms: sss -> SSS, ss -> SS.
        if (raw.length <= 3 && !/[aeiou]/.test(raw)) {
            words.push(raw.toUpperCase())
            continue
        }

        words.push(SMALL_WORDS.has(raw) && words.length > 0
            ? raw
            : raw.charAt(0).toUpperCase() + raw.slice(1))
    }

    return words.join(' ')
}

/** True when ComicK has any English title on record for this series. */
export function hasEnglishTitle(
    titles: { title: string, lang?: string }[] | undefined
): boolean {
    return (titles ?? []).some(t => t?.title?.trim() && (t.lang === 'en' || t.lang === 'en-us'))
}

export function slugify(title: string): string {
    return title
        .toLowerCase()
        .replace(/['']/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
}

/**
 * Collapses a title to the form used for cross-site comparison. Sites
 * disagree about punctuation but not about words: Asura stores
 * "Omniscient Reader's Viewpoint" with a typographic apostrophe where
 * ComicK uses a straight one, so a plain === never matches.
 */
export function foldTitle(raw: string | undefined | null): string {
    return (raw ?? '')
        .replace(/[‘’ʼ´`]/g, '\'')
        .replace(/[“”]/g, '"')
        .replace(/[‐-―−]/g, '-')
        .replace(/&amp;/g, '&')
        .replace(/&#0?39;|&apos;/g, '\'')
        .replace(/&quot;/g, '"')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '')
}

/**
 * Whether two titles name the same series. Deliberately an equality test
 * rather than a prefix or substring one: a Toonily search for "Solo
 * Leveling" returns "Solo Leveling: Ragnarok" - a different series with a
 * different story - as its first result, and a loose match would silently
 * serve the sequel's pages for every chapter.
 */
export function titlesMatch(a: string | undefined | null, b: string | undefined | null): boolean {
    const left = foldTitle(a)
    return left.length > 0 && left === foldTitle(b)
}

/**
 * Picks the row naming this series from a provider's search results,
 * checking alternative titles because English and romanised names are
 * often filed as aliases rather than as the primary title.
 */
export function matchByTitle<T>(
    rows: T[],
    wanted: string | string[],
    titlesOf: (row: T) => (string | undefined | null)[]
): T | undefined {
    const wanteds = Array.isArray(wanted) ? wanted : [wanted]
    // Earlier names win: the primary title is tried against every row
    // before any alias is, so an alias can never outrank an exact hit.
    for (const name of wanteds) {
        const hit = rows.find(row => titlesOf(row).some(candidate => titlesMatch(candidate, name)))
        if (hit) return hit
    }
    return undefined
}
