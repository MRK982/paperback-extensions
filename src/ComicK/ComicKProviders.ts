import { CheerioAPI } from 'cheerio'

import {
    AsuraChapterDetail,
    AsuraSeriesList,
    FlameNextData,
    FlameSeriesItem,
    MirrorChapter,
    MirrorChapterList,
    MirrorSearchResponse,
    MDChapterList,
    MDAtHome,
    MDMangaList
} from './ComicKInterfaces'

import {
    ASURA_API,
    CKUrlBuilder,
    CK_MIRRORS,
    FLAME_CDN,
    FLAME_SITE,
    MADARA_SITES,
    MD_API,
    groupsMatch,
    matchByTitle,
    parseJsonScript,
    slugify,
    titlesMatch
} from './ComicKHelper'

/**
 * Providers supply page images only. The catalogue, filters and the chapter
 * list itself always come from official ComicK, so switching provider can
 * never change which chapters exist - only where their images are fetched.
 */
export interface ProviderContext {
    fetchJson<T>(url: string): Promise<T>
    fetchText(url: string): Promise<string>
    cheerio: CheerioAPI
    mirror: string
    preferredGroups: string[]
    /** Use MangaDex's compressed images; originals are ~10x larger. */
    dataSaver: boolean
    /** Remembers which scanlation group proved most complete for a series. */
    getGroupChoice(mangaId: string): Promise<string | undefined>
    setGroupChoice(mangaId: string, group: string): Promise<void>
}

export interface ResolveParams {
    title: string
    /**
     * Every English name ComicK knows the series by, primary title first.
     * Providers that match strictly should accept any of them; scanlators
     * label a series by whichever variant they publish under.
     */
    titles?: string[]
    officialSlug?: string
    lang: string
}

/** The names a strict resolver should accept, never empty when title is set. */
function namesOf({ title, titles }: ResolveParams): string[] {
    const all = [title, ...(titles ?? [])].filter((t): t is string => !!t && t.trim().length > 0)
    return all.filter((t, i) => all.findIndex(o => o.toLowerCase() === t.toLowerCase()) === i)
}

export interface PageParams {
    mangaId: string
    key: string
    chap: string
    lang: string
    group: string
}

/**
 * How many competing releases to sample before settling on a group.
 * This runs once per series and the winner is cached, so a wider sample
 * costs a few extra requests on the first chapter and nothing afterwards.
 * Solo Leveling ch.200 has 7 releases ranging from 15 to 89 pages - a
 * narrow sample settles on a truncated one.
 */
const COMPLETENESS_SAMPLE = 8

/**
 * A preferred group's release is accepted when it is at least this fraction
 * of the tallest sampled release. Competing rips of the same chapter land
 * within a few percent of each other; a genuine truncation does not.
 */
const COMPLETENESS_TOLERANCE = 0.9

/**
 * How much more fragmented a preferred group's release may be before it is
 * passed over for a leaner one.
 *
 * The image host rejects CONCURRENT requests, not frequent ones: fetching a
 * chapter's images sequentially succeeds 25/25, while 16 at once fails 59/60.
 * Paperback controls that concurrency, not the extension, so the only lever
 * is how many images a chapter is split into. A 114-image release will stall;
 * the same chapter at 14 images will not. Past this ratio, reliability wins
 * over group preference.
 */
const IMAGE_FRAGMENTATION_RATIO = 1.3

/**
 * Beyond this many images a chapter is fragile regardless of ratio, so the
 * leanest available release wins outright. Measured on The Greatest Estate
 * Developer: recent chapters offer only 93-192 image releases, and the old
 * 2.5x ratio let a 192-image release beat a 93-image one of the same chapter.
 */
const IMAGE_HEAVY = 60

export interface ImageProvider {
    id: string
    name: string
    /**
     * What this provider can serve, when it can be established cheaply.
     * `newest` is the highest chapter number it carries; `numbers` is an
     * explicit set where the provider can list it outright.
     */
    coverage?(ctx: ProviderContext, params: ResolveParams & { key: string }): Promise<{ newest?: number, numbers?: Set<string> } | undefined>
    /** Locate the series on this provider; returns an opaque key, or undefined. */
    resolve(ctx: ProviderContext, params: ResolveParams): Promise<string | undefined>
    /** Page image URLs for one chapter number. Empty array means "not here". */
    pages(ctx: ProviderContext, params: PageParams): Promise<string[]>
}

/* ------------------------------------------------------------------ *
 * ComicK mirror - deepest manhua/manhwa catalogue
 * ------------------------------------------------------------------ */

const comickMirror: ImageProvider = {
    id: 'comick-mirror',
    name: 'ComicK Mirror',

    async resolve(ctx, params) {
        const { officialSlug, lang } = params
        const names = namesOf(params)
        const title = names[0] ?? ''
        const candidates: string[] = []

        if (officialSlug) {
            candidates.push(officialSlug)
            // Official slugs are sometimes prefixed for sort order ("00-solo-leveling").
            const stripped = officialSlug.replace(/^\d+-/, '')
            if (stripped !== officialSlug) candidates.push(stripped)
        }
        if (title) {
            const fromTitle = slugify(title)
            if (!candidates.includes(fromTitle)) candidates.push(fromTitle)
        }

        for (const candidate of candidates) {
            try {
                const probe = await ctx.fetchJson<MirrorChapterList>(
                    new CKUrlBuilder(ctx.mirror)
                        .addPath('api').addPath('comics').addPath(candidate).addPath('chapter-list')
                        .addQuery('lang', lang)
                        .build()
                )
                if ((probe?.data ?? []).length > 0) return candidate
            } catch (error) {
                // A rate limit is not evidence the slug is wrong; abort so the
                // caller can retry instead of falsely pinning another provider.
                if ((error as Error)?.name === 'RateLimitedError') throw error
            }
        }

        if (!title) return undefined

        try {
            const found = await ctx.fetchJson<MirrorSearchResponse>(
                new CKUrlBuilder(ctx.mirror).addPath('api').addPath('search').addQuery('q', title).build()
            )
            // Strict, with no first-result fallback: the slug probes above
            // already cover the normal case, so anything reaching here is a
            // guess - and a guess returns another series' chapters.
            return matchByTitle(found?.data ?? [], names, row => [row?.title])?.slug
        } catch {
            return undefined
        }
    },

    /**
     * Only page 1 is read. The listing is newest-first, so its top row is the
     * provider's high-water mark - which is all that is needed, because the
     * chapters that fail are the ones ComicK has indexed and the mirror has
     * not caught up to yet. Enumerating everything would cost ~35 requests
     * per series, since the mirror does not apply its lang filter server-side.
     */
    async coverage(ctx, { key, lang }) {
        const list = await ctx.fetchJson<MirrorChapterList>(
            new CKUrlBuilder(ctx.mirror)
                .addPath('api').addPath('comics').addPath(key).addPath('chapter-list')
                .addQuery('lang', lang)
                .build()
        )

        const rows = (list?.data ?? []).filter(r => !r.lang || r.lang === lang)
        if (rows.length === 0) return undefined

        const numbers = rows
            .map(r => Number(r.chap))
            .filter(n => !isNaN(n))

        return numbers.length > 0 ? { newest: Math.max(...numbers) } : undefined
    },

    async pages(ctx, { mangaId, key, chap, lang, group }) {
        const lookup = await ctx.fetchJson<MirrorChapterList>(
            new CKUrlBuilder(ctx.mirror)
                .addPath('api').addPath('comics').addPath(key).addPath('chapter-list')
                .addQuery('lang', lang)
                .addQuery('chap', chap)
                .build()
        )

        const candidates = lookup?.data ?? []
        if (candidates.length === 0) return []

        const nameOf = (row: MirrorChapter): string => {
            const names = Array.isArray(row.group_name) ? row.group_name : [row.group_name]
            return (names.find(Boolean) as string) ?? ''
        }

        /**
         * Returns the page URLs plus the total pixel height of the release.
         *
         * Height, not page count, is what measures completeness for long-strip
         * manhwa: on Solo Leveling ch.200 the Asura release is 15 images and
         * the Flame Scans release is 89, yet they are 167,721px and 164,924px
         * respectively - the same chapter, sliced differently. Ranking by page
         * count would wrongly discard the taller, fewer-image release.
         */
        const fetchRelease = async (row: MirrorChapter): Promise<{ urls: string[], height: number }> => {
            const path = `${row.hid}-chapter-${row.chap ?? chap}-${row.lang || lang}`
            const html = await ctx.fetchText(`${ctx.mirror}/comic/${key}/${path}`)
            const data = parseJsonScript<{ chapter?: { images?: { url: string, h?: number }[] } }>(ctx.cheerio, html, '#sv-data')
            const images = data?.chapter?.images ?? []
            return {
                urls: images.map(i => i?.url).filter((u): u is string => !!u),
                height: images.reduce((sum, i) => sum + (Number(i?.h) || 0), 0)
            }
        }

        // Once a group has proven itself for this series, reuse it - one fetch
        // per chapter, and the same translator all the way through.
        //
        // The exception is a fragmented release. Group consistency is not
        // worth an unreadable chapter, and a group's split varies chapter to
        // chapter: on The Greatest Estate Developer, Mangakakalot ships ch.222
        // as 93 images and ch.223 as 192, where Asura ships 12 and 21 for the
        // same pixel height. So a heavy settled release falls through to the
        // full comparison instead of being served blindly.
        const settled = await ctx.getGroupChoice(mangaId)
        if (settled) {
            const match = candidates.find(row => groupsMatch(nameOf(row), settled))
            if (match) {
                const release = await fetchRelease(match)
                if (release.urls.length > 0 && release.urls.length <= IMAGE_HEAVY) {
                    return release.urls
                }
            }
        }

        // Rank by position in the reader's preferred-group list, so "Asura
        // first" actually means Asura first - not merely "some preferred
        // group, whichever the mirror happened to list earliest".
        const rankOf = (row: MirrorChapter): number => {
            const name = nameOf(row)
            for (let i = 0; i < ctx.preferredGroups.length; i++) {
                if (groupsMatch(name, ctx.preferredGroups[i])) return i
            }
            return Number.MAX_SAFE_INTEGER
        }

        const isPreferred = (row: MirrorChapter): boolean => rankOf(row) !== Number.MAX_SAFE_INTEGER

        // First read of this series: sample the competing releases, measure
        // each, then settle on one and remember it.
        const ordered = candidates
            .map((row, index) => ({ row, index, rank: rankOf(row) }))
            .sort((a, b) => a.rank !== b.rank ? a.rank - b.rank : a.index - b.index)
            .map(entry => entry.row)
            .slice(0, COMPLETENESS_SAMPLE)

        const sampled: { row: MirrorChapter, urls: string[], height: number, preferred: boolean }[] = []

        for (const row of ordered) {
            try {
                const release = await fetchRelease(row)
                if (release.urls.length > 0) {
                    sampled.push({ row, ...release, preferred: isPreferred(row) })
                }
            } catch {
                // skip this release
            }
        }

        if (sampled.length > 0) {
            // Completeness is judged against the MEDIAN release, not the
            // tallest. One release padded with credit pages skews the maximum
            // and disqualifies everything else: on The Novel's Extra ch.114 the
            // Official release is 231,723px where Flame, Asura and Reaper all
            // agree at ~198,000px, so measuring against the tallest rejected
            // all three and served a 128-image release over a 16-image one.
            const heights = sampled.map(s => s.height).sort((a, b) => a - b)
            const median = heights[Math.floor(heights.length / 2)] ?? 0
            const complete = sampled.filter(s => s.height >= median * COMPLETENESS_TOLERANCE)

            // Among releases carrying the same content, prefer the one split
            // into FEWER images. Every image is a separate CDN request and the
            // image host throttles: Solo Leveling ch.200 is 15 images from
            // Asura and 89 from Flame Scans for the same 167k pixels, so the
            // 89-image version is six times more likely to stall mid-chapter.
            const fewestImages = (rows: typeof sampled) =>
                rows.reduce((a, b) => (b.urls.length < a.urls.length ? b : a))

            const preferredComplete = complete.filter(s => s.preferred)

            const leanest = complete.length > 0 ? fewestImages(complete) : undefined
            const preferredPick = preferredComplete.length > 0 ? fewestImages(preferredComplete) : undefined

            // Prefer the reader's group, unless its release is so much more
            // fragmented that it will not load reliably.
            const preferredIsUnusable = !!preferredPick && !!leanest
                && preferredPick.urls.length > leanest.urls.length * IMAGE_FRAGMENTATION_RATIO
                && preferredPick.urls.length > IMAGE_HEAVY

            const chosen = (preferredPick && !preferredIsUnusable)
                ? preferredPick
                : leanest ?? sampled.reduce((a, b) => (b.height > a.height ? b : a))

            const name = nameOf(chosen.row)
            if (name) await ctx.setGroupChoice(mangaId, name)
            return chosen.urls
        }

        // Nothing sampled cleanly; fall back to the credited group.
        const fallback = candidates.find(row => groupsMatch(nameOf(row), group)) ?? candidates[0]!
        return (await fetchRelease(fallback)).urls
    }
}

/* ------------------------------------------------------------------ *
 * Asura Scans - the scanlator itself, not a re-host
 *
 * Carries chapters the mirror has not caught up to (The Novel's Extra runs to
 * 167 here against the mirror's 143), splits them into far fewer images (21
 * against 128 for a comparable chapter), and serves them from its own CDN,
 * which does not rate-limit its own readers.
 * ------------------------------------------------------------------ */

const asuraScans: ImageProvider = {
    id: 'asura',
    name: 'Asura Scans',

    async resolve(ctx, params) {
        const names = namesOf(params)
        if (names.length === 0) return undefined

        // One search per known name, stopping at the first strict hit. Asura
        // lists most aliases itself, so the primary title usually suffices
        // and later names only run when it does not.
        for (const name of names) {
            const found = await ctx.fetchJson<AsuraSeriesList>(
                new CKUrlBuilder(ASURA_API).addPath('api').addPath('series')
                    .addQuery('limit', 10)
                    .addQuery('offset', 0)
                    .addQuery('search', name)
                    .build()
            )
            const rows = found?.data ?? []
            if (rows.length === 0) continue

            // Match on the folded title only. Falling back to the first result
            // is how a search for "Solo Leveling" ends up serving "Solo
            // Leveling: Ragnarok" - wrong story, right-looking chapter numbers.
            const hit = matchByTitle(rows, names, row => [row.title, ...(row.alt_titles ?? [])])
            if (hit) return hit.slug
        }
        return undefined
    },

    async coverage(ctx, { key }) {
        const list = await ctx.fetchJson<{ data?: { number?: number }[] }>(
            new CKUrlBuilder(ASURA_API).addPath('api').addPath('series').addPath(key).addPath('chapters').build()
        )
        const numbers = (list?.data ?? []).map(c => Number(c.number)).filter(n => !isNaN(n))
        return numbers.length > 0 ? { newest: Math.max(...numbers) } : undefined
    },

    async pages(ctx, { key, chap }) {
        const detail = await ctx.fetchJson<AsuraChapterDetail>(
            new CKUrlBuilder(ASURA_API)
                .addPath('api').addPath('series').addPath(key).addPath('chapters').addPath(chap)
                .build()
        )

        return (detail?.data?.chapter?.pages ?? [])
            .map(p => p?.url)
            .filter((u): u is string => !!u)
    }
}

/* ------------------------------------------------------------------ *
 * MangaDex - official, pure JSON, highest image quality.
 * Weaker on licensed manhwa/manhua (those chapters carry pages: 0),
 * which the page count check below filters out automatically.
 * ------------------------------------------------------------------ */

const mangaDex: ImageProvider = {
    id: 'mangadex',
    name: 'MangaDex',

    async resolve(ctx, params) {
        const names = namesOf(params)
        if (names.length === 0) return undefined

        // One search per known name, first strict hit wins. This used to fall
        // back to the first search result, which is why MangaDex so often
        // resolved to a lookalike and then reported every chapter missing:
        // the key was real, it just belonged to a different series.
        for (const name of names) {
            const found = await ctx.fetchJson<MDMangaList>(
                new CKUrlBuilder(MD_API).addPath('manga')
                    .addQuery('title', name)
                    .addQuery('limit', 10)
                    .build()
            )
            const rows = found?.data ?? []
            if (rows.length === 0) continue

            const hit = matchByTitle(rows, names, row => [
                ...Object.values(row.attributes?.title ?? {}),
                ...(row.attributes?.altTitles ?? []).flatMap(a => Object.values(a))
            ].map(t => String(t)))
            if (hit) return hit.id
        }
        return undefined
    },

    async coverage(ctx, { key, lang }) {
        const numbers = new Set<string>()

        const feed = await ctx.fetchJson<MDChapterList>(
            new CKUrlBuilder(MD_API).addPath('manga').addPath(key).addPath('feed')
                .addQuery('translatedLanguage[]', lang)
                .addQuery('limit', 500)
                .build()
        )

        for (const row of feed?.data ?? []) {
            const chapter = row.attributes?.chapter
            // pages: 0 means an external link, not readable content.
            if (chapter && (row.attributes?.pages ?? 0) > 0) numbers.add(String(Number(chapter)))
        }

        return { numbers }
    },

    async pages(ctx, { key, chap, lang, group }) {
        const list = await ctx.fetchJson<MDChapterList>(
            new CKUrlBuilder(MD_API).addPath('chapter')
                .addQuery('manga', key)
                .addQuery('chapter', chap)
                .addQuery('translatedLanguage[]', lang)
                .addQuery('limit', 20)
                .build()
        )

        // Licensed series list chapters with pages: 0 - they are external links,
        // not readable content. Dropping them is what keeps quality honest.
        const usable = (list?.data ?? []).filter(c => (c.attributes?.pages ?? 0) > 0)
        if (usable.length === 0) return []

        const named = usable.find(c =>
            (c.relationships ?? []).some(r => r.type === 'scanlation_group' && groupsMatch(r.attributes?.name, group))
        )

        // Otherwise take the most complete release rather than the first.
        const best = named ?? usable.reduce((a, b) =>
            (b.attributes?.pages ?? 0) > (a.attributes?.pages ?? 0) ? b : a)

        const server = await ctx.fetchJson<MDAtHome>(
            new CKUrlBuilder(MD_API).addPath('at-home').addPath('server').addPath(best.id).build()
        )

        const base = server?.baseUrl
        const hash = server?.chapter?.hash
        const original = server?.chapter?.data ?? []
        const saver = server?.chapter?.dataSaver ?? []

        // MangaDex serves originals at 3-4 MB per image: a 24-image chapter is
        // ~77 MB, which times out on a phone and reads as a loading error. The
        // dataSaver variant is the same pages at ~10% the size (~8 MB total),
        // which is also lighter than the mirror's 176-image, 11 MB version.
        const useSaver = ctx.dataSaver && saver.length > 0
        const files = useSaver ? saver : original
        const folder = useSaver ? 'data-saver' : 'data'

        if (!base || !hash || files.length === 0) return []

        return files.map(file => `${base}/${folder}/${hash}/${file}`)
    }
}

/**
 * The same mirror code pointed at the other host. The mirror carries by far
 * the broadest catalogue, so it is the provider most chapters actually come
 * from - which makes it the worst single point of failure. When one host is
 * rate-limiting or down, "no source has this chapter" is usually a lie, and
 * the other host answers immediately.
 */
function otherMirror(current: string): string {
    return CK_MIRRORS.find(m => m !== current) ?? CK_MIRRORS[0] ?? current
}

const comickMirrorBackup: ImageProvider = {
    id: 'comick-mirror-alt',
    name: 'ComicK Mirror (backup host)',

    resolve: (ctx, params) => comickMirror.resolve({ ...ctx, mirror: otherMirror(ctx.mirror) }, params),

    coverage: (ctx, params) => comickMirror.coverage
        ? comickMirror.coverage({ ...ctx, mirror: otherMirror(ctx.mirror) }, params)
        : Promise.resolve(undefined),

    pages: (ctx, params) => comickMirror.pages({ ...ctx, mirror: otherMirror(ctx.mirror) }, params)
}

/* ------------------------------------------------------------------ *
 * Flame Comics - first-party CDN, catalogue served whole
 * ------------------------------------------------------------------ */

/** ComicK numbers chapters "497"; Flame stores "497.00". Compare as numbers. */
function sameChapter(a: string | undefined | null, b: string | undefined | null): boolean {
    // Number('') is 0, which would hand the prologue's pages to any chapter
    // whose number is missing. Blank never matches anything.
    if (!a?.trim() || !b?.trim()) return false
    const left = Number(a)
    const right = Number(b)
    return !isNaN(left) && !isNaN(right) && left === right
}

/** Chapter rows and page images both live in the page's __NEXT_DATA__ blob. */
async function flameData(ctx: ProviderContext, path: string): Promise<FlameNextData> {
    const html = await ctx.fetchText(`${FLAME_SITE}${path}`)
    return parseJsonScript<FlameNextData>(ctx.cheerio, html, '#__NEXT_DATA__')
}

const flameComics: ImageProvider = {
    id: 'flame',
    name: 'Flame Comics',

    async resolve(ctx, params) {
        const names = namesOf(params)
        if (names.length === 0) return undefined

        // The whole catalogue arrives in one response, so this is a local
        // match rather than a search - no fuzzy ranking to guard against.
        const all = await ctx.fetchJson<FlameSeriesItem[]>(`${FLAME_SITE}/api/series`)
        const hit = matchByTitle(all ?? [], names, row => [row.label])
        return hit ? String(hit.id) : undefined
    },

    async coverage(ctx, { key }) {
        const data = await flameData(ctx, `/series/${key}`)
        const numbers = (data?.props?.pageProps?.chapters ?? [])
            .map(row => Number(row.chapter))
            .filter(n => !isNaN(n))
        return numbers.length > 0 ? { newest: Math.max(...numbers) } : undefined
    },

    async pages(ctx, { key, chap }) {
        const listing = await flameData(ctx, `/series/${key}`)
        const row = (listing?.props?.pageProps?.chapters ?? []).find(c => sameChapter(c.chapter, chap))
        if (!row?.token) return []

        const detail = await flameData(ctx, `/series/${key}/${row.token}`)
        const images = detail?.props?.pageProps?.chapter?.images
        if (!images) return []

        // Keyed by index as a string, so restore the order numerically.
        return Object.keys(images)
            .sort((a, b) => Number(a) - Number(b))
            .map(index => images[index]?.name)
            .filter((name): name is string => !!name)
            .map(name => `${FLAME_CDN}/uploads/images/series/${key}/${row.token}/${name}`)
    }
}

/* ------------------------------------------------------------------ *
 * Madara sites - one implementation, several hosts
 * ------------------------------------------------------------------ */

/** Madara reader pages lazy-load, so the real URL hides in data-src. */
function madaraImages(ctx: ProviderContext, html: string): string[] {
    const $ = ctx.cheerio.load(html)
    const urls: string[] = []

    $('.reading-content img, .read-container img').each((_: number, element: unknown) => {
        const node = $(element)
        // A page is never a link. Toonily appends its Discord promo as the
        // final image of every chapter, in the same container with the same
        // class as real pages, wrapped in <a href="https://discord.gg/...">.
        if (node.closest('a').length > 0) return
        const src = node.attr('data-src') ?? node.attr('data-lazy-src') ?? node.attr('src') ?? ''
        const trimmed = src.trim()
        // Theme furniture sits in the same container on some skins, and
        // theme assets never live under wp-content/assets.
        if (!trimmed) return
        if (/logo|avatar|icon|banner|placeholder/i.test(trimmed)) return
        if (/\/wp-content\/assets\//i.test(trimmed)) return
        urls.push(trimmed)
    })

    return urls
}

/** Series pages list every chapter inline; the number is in the slug. */
function madaraChapters(ctx: ProviderContext, html: string): { url: string, chap: string }[] {
    const $ = ctx.cheerio.load(html)
    const found: { url: string, chap: string }[] = []
    const seen = new Set<string>()

    $('.wp-manga-chapter a, .listing-chapters_wrap a, li.wp-manga-chapter > a').each((_: number, element: unknown) => {
        const href = ($(element).attr('href') ?? '').trim()
        if (!href || seen.has(href)) return
        seen.add(href)
        // Read the number from the last path segment only. Scanning the
        // whole URL would take a series slug like "the-last-chapter-9f3a"
        // and report chapter 9 for every chapter of that series.
        const last = href.replace(/[?#].*$/, '').split('/').filter(Boolean).pop() ?? ''
        const match = /^chapter[-_ ]?(\d+(?:[.-]\d+)?)/i.exec(last)
        if (match?.[1]) found.push({ url: href, chap: match[1].replace('-', '.') })
    })

    return found
}

function madaraProvider(entry: typeof MADARA_SITES[number]): ImageProvider {
    return {
        id: entry.id,
        name: entry.name,

        async resolve(ctx, params) {
            const names = namesOf(params)
            if (names.length === 0) return undefined

            // One search per known name, first strict hit wins. Madara search
            // is loose enough that a single query usually surfaces the series
            // under any of its names, so later names rarely have to run.
            for (const name of names) {
                const html = await ctx.fetchText(
                    `${entry.site}/?s=${encodeURIComponent(name)}&post_type=wp-manga`
                )
                const $ = ctx.cheerio.load(html)

                let found: string | undefined
                $('.post-title h3 a, .post-title h4 a').each((_: number, element: unknown) => {
                    if (found) return
                    const node = $(element)
                    // Equality only - these searches rank sequels and spin-offs
                    // above the series itself often enough to matter.
                    if (names.some(n => titlesMatch(node.text(), n))) {
                        found = (node.attr('href') ?? '').trim() || undefined
                    }
                })
                if (found) return found
            }
            return undefined
        },

        async coverage(ctx, { key }) {
            const chapters = madaraChapters(ctx, await ctx.fetchText(key))
            const numbers = chapters.map(c => Number(c.chap)).filter(n => !isNaN(n))
            return numbers.length > 0 ? { newest: Math.max(...numbers) } : undefined
        },

        async pages(ctx, { key, chap }) {
            const chapters = madaraChapters(ctx, await ctx.fetchText(key))
            const row = chapters.find(c => sameChapter(c.chap, chap))
            if (!row) return []

            return madaraImages(ctx, await ctx.fetchText(row.url))
        }
    }
}

/**
 * Order is deliberate. Scanlator-run sites come first: they serve their own
 * images from their own CDNs, which is what actually stops the loading
 * failures. Madara aggregators sit behind them to cover the series the
 * scanlators dropped or never carried, and the ComicK mirror and MangaDex
 * remain last as a floor.
 */
export const PROVIDERS: ImageProvider[] = [
    asuraScans,
    flameComics,
    ...MADARA_SITES.map(madaraProvider),
    comickMirror,
    comickMirrorBackup,
    mangaDex
]

export function providerById(id: string): ImageProvider | undefined {
    return PROVIDERS.find(p => p.id === id)
}

/** Preferred provider first, then the rest in declaration order. */
export function providerOrder(preferredId: string): ImageProvider[] {
    const preferred = providerById(preferredId)
    if (!preferred) return [...PROVIDERS]
    return [preferred, ...PROVIDERS.filter(p => p.id !== preferred.id)]
}
