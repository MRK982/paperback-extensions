import {
    Chapter,
    ChapterDetails,
    ChapterProviding,
    ContentRating,
    DUISection,
    HomePageSectionsProviding,
    HomeSection,
    HomeSectionType,
    MangaProviding,
    PagedResults,
    PartialSourceManga,
    Request,
    SearchRequest,
    SearchResultsProviding,
    SourceInfo,
    SourceIntents,
    SourceManga,
    Tag,
    TagSection
} from '@paperback/types'

import { CheerioAPI } from 'cheerio'

import {
    CKChapterItem,
    CKChapterList,
    CKComicResponse,
    CKGenre,
    CKGroupResponse,
    CKGroupSearchItem,
    CKSearchItem,
    RequestMetadata
} from './ComicKInterfaces'

import {
    ASURA_SITE,
    CKUrlBuilder,
    CK_API,
    CK_COUNTRIES,
    CK_DEMOGRAPHICS,
    CK_SITE,
    CK_MIRRORS,
    CK_SORTS,
    CK_STATUS,
    coverUrl,
    FLAME_SITE,
    MADARA_SITES,
    MD_API,
    decodeChapterId,
    groupKey,
    groupsMatch,
    titleFromSlug
} from './ComicKHelper'

import {
    ListFilterOptions,
    analyzeGroups,
    parseComicDetails,
    parseOfficialChapters,
    parseSearchList,
    rankGroups
} from './ComicKParser'

import {
    ImageProvider,
    PROVIDERS,
    ProviderContext,
    providerById,
    providerOrder
} from './ComicKProviders'

import {
    SeriesIdentity,
    cacheIdentity,
    cacheListingIdentities,
    englishNames,
    getAllowFailover,
    getBinding,
    getCachedIdentity,
    getContentRatings,
    getCoverage,
    getBlockedGenres,
    getHiddenGenres,
    getRequireCover,
    getDataSaver,
    getDefaultSort,
    getLanguage,
    getLockProvider,
    getPreferOwnGroups,
    getPreferredGroups,
    getMinFollows,
    getPreferEnglishTitles,
    getRequireEnglishTitle,
    getPreferredOrigin,
    getMinChapters,
    getMirror,
    getPreferredProvider,
    getSearchAllRatings,
    getSeeds,
    setBinding,
    getShowAllVersions,
    getShowAltTitles,
    getStaleMonths,
    sourceSettings
} from './ComicKSettings'

import genreData from './external/genres.json'

const GENRES = genreData as unknown as CKGenre[]

/**
 * Which origin a request should claim to come from. Image CDNs check this,
 * so sending the mirror's referer to Flame's CDN returns a 403 rather than
 * a page. Ordered most specific first; the mirror is the fallback because
 * it is the only host whose address is configurable.
 */
async function refererFor(url: string, stateManager: SourceStateManager): Promise<string> {
    if (url.includes('asurascans.com')) return ASURA_SITE
    if (url.includes('flamecomics.xyz')) return FLAME_SITE
    if (url.includes('comick.dev')) return CK_SITE

    const madara = MADARA_SITES.find(entry => entry.hosts.some(host => url.includes(host)))
    if (madara) return madara.site

    // Name the mirror the request is actually going to. The backup provider
    // talks to the host the reader did not choose, and sending the other
    // mirror's referer to it gets a 403.
    const mirror = CK_MIRRORS.find(m => url.includes(new URL(m).hostname))
    if (mirror) return mirror

    return await getMirror(stateManager)
}

export const ComicKInfo: SourceInfo = {
    author: 'Joshua',
    description: 'Aggregator built on the official ComicK catalogue: global chapter-count floor, full tag taxonomy, sorting, time-windowed trending and community recommendations. Page images come from multiple sources, pinned per series so a read never switches mid-manga.',
    icon: 'icon.png',
    name: 'ComicK',
    version: '5.4.0',
    authorWebsite: 'https://comick.dev',
    websiteBaseURL: CK_SITE,
    contentRating: ContentRating.MATURE,
    sourceTags: [],
    intents: SourceIntents.MANGA_CHAPTERS
        | SourceIntents.HOMEPAGE_SECTIONS
        | SourceIntents.SETTINGS_UI
        | SourceIntents.CLOUDFLARE_BYPASS_REQUIRED
}

const PAGE_SIZE = 40

/**
 * Discover rows request fewer entries than search does. Every entry is a
 * cover image, and the image CDN rate-limits: eight shelves at 40 each meant
 * ~320 simultaneous image requests on opening Discover, which fails silently
 * and only recovers on manual retry. A row only shows a handful at a time.
 */
const SHELF_PAGE_SIZE = 20

/** Official ComicK accepts up to 500 chapter rows per request. */
const CHAPTER_PAGE_SIZE = 500

/** Safety stop; 250 x 500 rows is far beyond any real series. */
const MAX_CHAPTER_PAGES = 250

/**
 * Bumped whenever release-selection changes. Cached per-series group choices
 * are wiped when it moves, otherwise a series picked under the old rules
 * keeps its stale choice forever - which is why chapters kept loading as 79
 * separate images long after the fix that prefers 14-image releases.
 */
const SELECTION_VERSION = 5

/** How long "this provider does not carry the series" is trusted. */
const NEGATIVE_RESOLVE_TTL_MS = 7 * 24 * 60 * 60 * 1000

interface ResolveMemo {
    /** Provider key, or undefined when the provider does not carry the series. */
    k?: string
    /** When the answer was recorded. */
    t: number
}

/** Above this, a chapter is fragmented enough to be worth sourcing elsewhere. */
const HEAVY_CHAPTER = 60

const RATE_LIMIT_RETRIES = 2
const RATE_LIMIT_BACKOFF_MS = 1500

/**
 * Distinguishes "slow down" from "not here" so provider resolution never
 * mistakes a rate limit for a missing series.
 */
export class RateLimitedError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'RateLimitedError'
    }
}

/** 0.8 filter UI is tag-based, so a numeric floor is expressed as buckets. */
const LENGTH_BUCKETS = [20, 50, 100, 200, 300, 500]

interface ShelfContext {
    minChapters: number
    ratings: string[]
    origin: string
    hiddenGenres: string[]
    preferredGroups: string[]
}

const ORIGIN_LABEL: Record<string, string> = {
    kr: 'Manhwa',
    cn: 'Manhua',
    jp: 'Manga',
    all: 'Series'
}

interface Shelf {
    id: string
    title: string | ((ctx: ShelfContext) => string)
    type: HomeSectionType
    /** Absent for shelves that are not a plain search query. */
    url?: (page: number, ctx: ShelfContext) => string
    /**
     * Slices the reader's scanlators' catalogue instead of querying search.
     * The catalogue is fetched once per Discover load and shared, so every
     * pool shelf beyond the first is free.
     */
    pool?: (items: CKSearchItem[]) => CKSearchItem[]
    paged: boolean
}

const byFollows = (a: CKSearchItem, b: CKSearchItem): number =>
    (b.user_follow_count ?? 0) - (a.user_follow_count ?? 0)

const byUpdated = (a: CKSearchItem, b: CKSearchItem): number =>
    Date.parse(b.uploaded_at ?? '') - Date.parse(a.uploaded_at ?? '')

const SHELVES: Shelf[] = [
    {
        id: 'scanlator',
        title: 'From Your Scanlators',
        type: HomeSectionType.featured,
        paged: true,
        pool: items => [...items].sort(byFollows)
    },
    {
        id: 'scanlator_updated',
        title: 'Just Updated',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        pool: items => [...items].sort(byUpdated)
    },
    {
        // Long series, newest chapters first - the useful cut is "what has a
        // fresh chapter waiting", not "what is longest".
        id: 'long_runners',
        title: '75+ Chapters, Just Updated',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        pool: items => items.filter(i => (i.last_chapter ?? 0) >= 75).sort(byUpdated)
    },
    {
        id: 'recommended',
        title: 'More Like What You Like',
        type: HomeSectionType.singleRowNormal,
        paged: false
    },
    {
        id: 'scanlator_completed',
        title: 'Completed',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        pool: items => items.filter(i => i.status === 2).sort(byFollows)
    },
    {
        /**
         * ComicK exposes no trending-by-window metric. `time=N` filters to
         * series ADDED in the last N days, not viewed - every result comes
         * back with 7-60 chapters, which is why the old trending rows were
         * full of unknowns. `sort=follow` is a genuine velocity signal
         * though, and returns a different order to total follower count.
         */
        id: 'trending_now',
        title: 'Trending Now',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => shelf()
            .addQuery('sort', 'follow')
            .addQuery('country', ctx.origin === 'all' ? undefined : ctx.origin)
            .addQuery('minimum', ctx.minChapters || undefined)
            .addQuery('content_rating', ctx.ratings)
            .addQuery('excludes', ctx.hiddenGenres)
            .addQuery('page', page).build()
    },
    {
        id: 'new_month',
        title: 'New This Month',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => shelf()
            .addQuery('time', 30).addQuery('sort', 'view')
            .addQuery('country', ctx.origin === 'all' ? undefined : ctx.origin)
            .addQuery('content_rating', ctx.ratings)
            .addQuery('excludes', ctx.hiddenGenres)
            .addQuery('page', page).build()
    },
    {
        id: 'new_quarter',
        title: 'New in 3 Months',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => shelf()
            .addQuery('time', 90).addQuery('sort', 'view')
            .addQuery('country', ctx.origin === 'all' ? undefined : ctx.origin)
            .addQuery('content_rating', ctx.ratings)
            .addQuery('excludes', ctx.hiddenGenres)
            .addQuery('page', page).build()
    },
    {
        id: 'new_year',
        title: 'New This Year',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => shelf()
            .addQuery('time', 365).addQuery('sort', 'view')
            .addQuery('country', ctx.origin === 'all' ? undefined : ctx.origin)
            .addQuery('content_rating', ctx.ratings)
            .addQuery('excludes', ctx.hiddenGenres)
            .addQuery('page', page).build()
    },
    {
        // The only shelf that reaches beyond the reader's scanlators, so the
        // catalogue is not a closed loop. Still origin- and quality-filtered.
        id: 'top_rated',
        title: 'Highest Rated Elsewhere',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => shelf()
            .addQuery('sort', 'rating')
            .addQuery('country', ctx.origin === 'all' ? undefined : ctx.origin)
            .addQuery('minimum', Math.max(100, ctx.minChapters))
            .addQuery('content_rating', ctx.ratings)
            .addQuery('excludes', ctx.hiddenGenres)
            .addQuery('page', page).build()
    }
]

function search(limit: number = PAGE_SIZE): CKUrlBuilder {
    return new CKUrlBuilder(CK_API).addPath('v1.0').addPath('search').addQuery('limit', limit)
}

/** Shelf queries: same builder, smaller page. */
function shelf(): CKUrlBuilder {
    return search(SHELF_PAGE_SIZE)
}

export class ComicK implements ChapterProviding, HomePageSectionsProviding, MangaProviding, SearchResultsProviding {

    constructor(public cheerio: CheerioAPI) { }

    stateManager = App.createSourceStateManager()

    /** Scanlator catalogue, shared across shelves within one Discover load. */
    private poolCache?: CKSearchItem[]

    requestManager = App.createRequestManager({
        requestsPerSecond: 3,
        requestTimeout: 20000,
        interceptor: {
            interceptRequest: async (request: Request) => {
                // Several hosts are in play. MangaDex is a plain public API and
                // wants no spoofed referer; every other host serves its images
                // only to what looks like its own reader page.
                const url = request.url
                const headers: Record<string, string> = {
                    ...(request.headers ?? {}),
                    'user-agent': await this.requestManager.getDefaultUserAgent()
                }

                if (!url.includes('mangadex.org')) {
                    headers['referer'] = `${await refererFor(url, this.stateManager)}/`
                }

                request.headers = headers
                return request
            },
            interceptResponse: async (response) => {
                // Both hosts sit behind Cloudflare. Remember which one was
                // challenged so the bypass webview is pointed at the right
                // domain rather than a fixed guess.
                if (response.status === 403 || response.status === 503) {
                    const body = typeof response.data === 'string' ? response.data : ''
                    if (body.includes('Just a moment') || body.includes('cf-browser-verification') || body.includes('challenge-platform')) {
                        // Point the bypass at whichever host actually challenged,
                        // not at the mirror by default - a Toonily challenge can
                        // never be cleared by solving one on comick.live.
                        const origin = await refererFor(response.request?.url ?? '', this.stateManager)
                        await this.stateManager.store('cf_blocked_origin', origin)
                    }
                }
                return response
            }
        }
    })

    /* -------------------------------------------------------------- *
     * Source plumbing
     * -------------------------------------------------------------- */

    async getSourceMenu(): Promise<DUISection> {
        return App.createDUISection({
            id: 'main',
            header: 'Source Settings',
            isHidden: false,
            rows: async () => [sourceSettings(this.stateManager)]
        })
    }

    getMangaShareUrl(mangaId: string): string {
        return `${CK_SITE}/comic/${mangaId}`
    }

    async supportsTagExclusion(): Promise<boolean> {
        return true
    }

    async getCloudflareBypassRequestAsync(): Promise<Request> {
        // Target whichever host actually got challenged; default to official.
        const origin = (await this.stateManager.retrieve('cf_blocked_origin') as string) ?? CK_SITE

        return App.createRequest({
            url: `${origin}/`,
            method: 'GET',
            headers: {
                referer: `${origin}/`,
                origin,
                'user-agent': await this.requestManager.getDefaultUserAgent()
            }
        })
    }

    /* -------------------------------------------------------------- *
     * Filters
     * -------------------------------------------------------------- */

    async getSearchTags(): Promise<TagSection[]> {
        const sections: TagSection[] = []

        // Sort is exposed as a tag group because 0.8's filter UI is tag-based.
        // Picking one overrides the default set in settings for that search.
        sections.push(App.createTagSection({
            id: 'sort',
            label: 'Sort By',
            tags: Object.entries(CK_SORTS).map(([id, label]) => App.createTag({ id: `sort:${id}`, label }))
        }))

        sections.push(App.createTagSection({
            id: 'length',
            label: 'Length',
            tags: LENGTH_BUCKETS.map(n => App.createTag({ id: `len:${n}`, label: `${n}+ chapters` }))
        }))

        sections.push(App.createTagSection({
            id: 'type',
            label: 'Type',
            tags: Object.entries(CK_COUNTRIES).map(([id, label]) => App.createTag({ id: `country:${id}`, label }))
        }))

        sections.push(App.createTagSection({
            id: 'status',
            label: 'Status',
            tags: Object.entries(CK_STATUS).map(([id, label]) => App.createTag({ id: `status:${id}`, label }))
        }))

        sections.push(App.createTagSection({
            id: 'demographic',
            label: 'Demographic',
            tags: Object.entries(CK_DEMOGRAPHICS).map(([id, label]) => App.createTag({ id: `demo:${id}`, label }))
        }))

        // ComicK's own taxonomy: Genre / Theme / Format / Content.
        // The Demographic group is dropped here - it has a dedicated parameter above.
        const grouped: Record<string, Tag[]> = {}
        for (const genre of GENRES) {
            if (genre.group === 'Demographic') continue
            const bucket = grouped[genre.group] ?? (grouped[genre.group] = [])
            bucket.push(App.createTag({ id: `genre:${genre.slug}`, label: genre.name }))
        }

        for (const group of ['Genre', 'Theme', 'Format', 'Content']) {
            const tags = grouped[group]
            if (tags && tags.length > 0) {
                sections.push(App.createTagSection({ id: group.toLowerCase(), label: group, tags }))
            }
        }

        return sections
    }

    /* -------------------------------------------------------------- *
     * Search
     * -------------------------------------------------------------- */

    async getSearchResults(query: SearchRequest, metadata: RequestMetadata): Promise<PagedResults> {
        const page = metadata?.page ?? 1
        const options = await this.filterOptions()
        // Search deliberately does not inherit the Discover rating filter -
        // it would make Erotica and Hentai tags return nothing at all.
        const ratings = await getSearchAllRatings(this.stateManager)
            ? []
            : await getContentRatings(this.stateManager)
        let sort = await getDefaultSort(this.stateManager)

        const includedGenres: string[] = []
        const excludedGenres: string[] = []
        const countries: string[] = []
        const demographics: string[] = []
        let status: string | undefined
        let minimum = options.minChapters

        for (const tag of query.includedTags ?? []) {
            const separator = tag.id.indexOf(':')
            const prefix = tag.id.slice(0, separator)
            const value = tag.id.slice(separator + 1)

            switch (prefix) {
                case 'genre': includedGenres.push(value); break
                case 'country': countries.push(value); break
                case 'status': status = value; break
                case 'demo': demographics.push(value); break
                case 'sort': if (CK_SORTS[value]) sort = value; break
                // A bucket may raise the floor but never lower the global setting.
                case 'len': minimum = Math.max(minimum, Number(value)); break
            }
        }

        for (const tag of query.excludedTags ?? []) {
            if (tag.id.startsWith('genre:')) excludedGenres.push(tag.id.slice('genre:'.length))
        }

        const url = search()
            .addQuery('q', query.title?.trim())
            .addQuery('genres', includedGenres)
            .addQuery('excludes', [...excludedGenres, ...await getBlockedGenres(this.stateManager)])
            .addQuery('country', countries)
            .addQuery('demographic', demographics)
            .addQuery('status', status)
            .addQuery('minimum', minimum > 0 ? minimum : undefined)
            .addQuery('content_rating', ratings)
            .addQuery('sort', sort)
            .addQuery('page', page)
            .build()

        const items = await this.fetchJson<CKSearchItem[]>(url)
        const rows = Array.isArray(items) ? items : []

        // A deliberate search is not browsing. The follower floor and the
        // English-title requirement keep Discover clean, but applied here they
        // make whole tags look empty: ComicK has 1 Erotica and 4 Hentai series
        // in total, all below the floor, so the tag returned nothing at all.
        const deliberate = !!query.title?.trim() || (query.includedTags ?? []).length > 0
        const searchOptions: ListFilterOptions = deliberate
            ? { ...options, minFollows: 0, requireEnglishTitle: false }
            : options

        return App.createPagedResults({
            results: (await this.rememberListing(rows), parseSearchList(rows, searchOptions, query.title)),
            metadata: rows.length >= PAGE_SIZE ? { page: page + 1 } : undefined
        })
    }

    /* -------------------------------------------------------------- *
     * Discover
     * -------------------------------------------------------------- */

    async getHomePageSections(sectionCallback: (section: HomeSection) => void): Promise<void> {
        const options = await this.filterOptions()
        const ctx: ShelfContext = {
            minChapters: options.minChapters,
            ratings: await getContentRatings(this.stateManager),
            origin: await getPreferredOrigin(this.stateManager),
            hiddenGenres: [
                ...await getHiddenGenres(this.stateManager),
                ...await getBlockedGenres(this.stateManager)
            ],
            preferredGroups: await getPreferredGroups(this.stateManager)
        }

        this.poolCache = undefined
        const pool = SHELVES.some(sh => sh.pool) ? await this.scanlatorPool(ctx) : []

        const promises: Promise<void>[] = []

        for (const shelf of SHELVES) {
            promises.push(
                (async () => {
                    let items: PartialSourceManga[] = []
                    try {
                        if (shelf.id === 'recommended') {
                            items = await this.recommendationItems(options)
                        } else if (shelf.pool) {
                            // Titles here come from the slug, so the
                            // English-title requirement would reject them all.
                            items = parseSearchList(
                                shelf.pool(pool).slice(0, SHELF_PAGE_SIZE),
                                { ...options, requireEnglishTitle: false }
                            )
                        } else {
                            // "New" rows are newly-added series by definition,
                            // so the standard follower floor would empty them.
                            const isNew = shelf.id.startsWith('new_')
                            items = parseSearchList(
                                await this.fetchJson<CKSearchItem[]>(shelf.url!(1, ctx)) ?? [],
                                isNew ? { ...options, minFollows: 500, minChapters: 0 } : options
                            )
                        }
                    } catch {
                        // One failing shelf must not blank the whole Discover page.
                        items = []
                    }

                    // Shelves are only published once they have content. A high
                    // chapter floor legitimately empties narrow shelves (nothing
                    // with 100+ chapters trends in a 7-day window), and an empty
                    // row on Discover just reads as broken.
                    if (items.length === 0) return

                    const section = App.createHomeSection({
                        id: shelf.id,
                        title: typeof shelf.title === 'function' ? shelf.title(ctx) : shelf.title,
                        containsMoreItems: shelf.paged,
                        type: shelf.type
                    })
                    section.items = items
                    sectionCallback(section)
                })()
            )
        }

        await Promise.all(promises)
    }

    async getViewMoreItems(homepageSectionId: string, metadata: RequestMetadata): Promise<PagedResults> {
        const shelf = SHELVES.find(s => s.id === homepageSectionId)
        if (!shelf || (!shelf.url && !shelf.pool)) return App.createPagedResults({ results: [] })

        const page = metadata?.page ?? 1
        const options = await this.filterOptions()
        const ctx: ShelfContext = {
            minChapters: options.minChapters,
            ratings: await getContentRatings(this.stateManager),
            origin: await getPreferredOrigin(this.stateManager),
            hiddenGenres: [
                ...await getHiddenGenres(this.stateManager),
                ...await getBlockedGenres(this.stateManager)
            ],
            preferredGroups: await getPreferredGroups(this.stateManager)
        }

        if (shelf.pool) {
            const pool = shelf.pool(await this.scanlatorPool(ctx))
            const from = (page - 1) * SHELF_PAGE_SIZE
            const slice = pool.slice(from, from + SHELF_PAGE_SIZE)
            return App.createPagedResults({
                results: parseSearchList(slice, { ...options, requireEnglishTitle: false }),
                metadata: from + SHELF_PAGE_SIZE < pool.length ? { page: page + 1 } : undefined
            })
        }

        const items = await this.fetchJson<CKSearchItem[]>(shelf.url!(page, ctx))
        const rows = Array.isArray(items) ? items : []
        await this.rememberListing(rows)
        const results: PartialSourceManga[] = parseSearchList(rows, options)

        // Shelves request SHELF_PAGE_SIZE, not PAGE_SIZE - comparing against
        // the larger number would report "no more pages" on every full page
        // and silently break Load More.
        return App.createPagedResults({
            results,
            metadata: rows.length >= SHELF_PAGE_SIZE ? { page: page + 1 } : undefined
        })
    }

    /**
     * Merges ComicK's community recommendations across the user's seed
     * series, ranked by net vote score, minus the seeds themselves.
     */
    /**
     * The reader's preferred scanlators' own catalogues, merged and ranked by
     * followers. ComicK credits every chapter to a group, so /group/{slug}
     * gives Asura's real library without touching their Cloudflare-walled
     * site. Their entries carry no md_titles, so display names are derived
     * from the slug, which encodes the English title.
     */
    /**
     * The reader's preferred scanlators' catalogues, merged.
     *
     * ComicK credits every chapter to a group, so /group/{slug} is Asura's
     * real library - without touching their Cloudflare-walled site. Fetched
     * once and reused by every pool shelf, so six shelves cost two requests,
     * not twelve. Their entries carry no md_titles, so display names come
     * from the slug, which encodes the English title.
     */
    private async scanlatorPool(ctx: ShelfContext): Promise<CKSearchItem[]> {
        if (this.poolCache) return this.poolCache

        const groups = ctx.preferredGroups.slice(0, 2)
        const merged = new Map<string, CKSearchItem>()

        for (const group of groups) {
            const slug = await this.groupSlug(group)
            if (!slug) continue

            let response: CKGroupResponse | undefined
            try {
                response = await this.fetchJson<CKGroupResponse>(
                    new CKUrlBuilder(CK_API).addPath('group').addPath(slug).build()
                )
            } catch {
                continue
            }

            for (const comic of response?.comics ?? []) {
                if (!comic?.slug || merged.has(comic.slug)) continue
                if (ctx.origin !== 'all' && comic.country && comic.country !== ctx.origin) continue

                merged.set(comic.slug, {
                    // No hid here; the slug resolves the series and is turned
                    // into a hid before the chapters endpoint sees it.
                    hid: comic.slug,
                    slug: comic.slug,
                    title: titleFromSlug(comic.slug) || comic.title,
                    country: comic.country,
                    status: comic.status,
                    last_chapter: comic.last_chapter,
                    user_follow_count: comic.user_follow_count,
                    uploaded_at: comic.uploaded_at,
                    md_covers: comic.md_covers
                })
            }
        }

        this.poolCache = [...merged.values()]
        return this.poolCache
    }

    /**
     * Resolves a scanlator name to its ComicK group slug - "asurascans" is
     * filed as "asura", "flamecomics" as "flame-comics".
     *
     * The search ranks fuzzily and will happily return a different group:
     * querying "Lagoonscans" returns Orionscans as the top hit. Candidates
     * are therefore gated on the same name matcher used elsewhere, and the
     * result is cached so this costs one request per group, once.
     */
    private async groupSlug(name: string): Promise<string | undefined> {
        const cache = (await this.stateManager.retrieve('group_slugs') as Record<string, string>) ?? {}
        const key = groupKey(name)
        if (cache[key]) return cache[key]

        let matches: CKGroupSearchItem[] = []
        try {
            matches = await this.fetchJson<CKGroupSearchItem[]>(
                new CKUrlBuilder(CK_API).addPath('v1.0').addPath('search')
                    .addQuery('type', 'group')
                    .addQuery('q', name)
                    .addQuery('limit', 5)
                    .build()
            )
        } catch {
            return undefined
        }

        const viable = (Array.isArray(matches) ? matches : [])
            .filter(m => m?.slug && (groupsMatch(m.title, name) || groupsMatch(m.slug, name)))
            .sort((a, b) => (b.chapter_count ?? 0) - (a.chapter_count ?? 0))

        const best = viable[0]?.slug
        if (!best) return undefined

        cache[key] = best
        await this.stateManager.store('group_slugs', cache)
        return best
    }

    private async recommendationItems(options: ListFilterOptions): Promise<PartialSourceManga[]> {
        const seeds = await getSeeds(this.stateManager)
        if (seeds.length === 0) return []

        const scores = new Map<string, { item: CKSearchItem, score: number }>()
        const seedIds = new Set<string>()

        for (const seed of seeds) {
            let response: CKComicResponse | undefined
            try {
                response = await this.fetchJson<CKComicResponse>(
                    new CKUrlBuilder(CK_API).addPath('comic').addPath(seed).build()
                )
            } catch {
                continue
            }

            if (!response?.comic) continue
            seedIds.add(response.comic.hid)

            for (const rec of response.comic.recommendations ?? []) {
                const related = rec?.relates
                if (!related?.hid || !related.title) continue

                const candidate: CKSearchItem = {
                    hid: related.hid,
                    slug: related.slug,
                    title: related.title,
                    country: related.country,
                    content_rating: related.content_rating,
                    bayesian_rating: related.bayesian_rating,
                    user_follow_count: related.user_follow_count,
                    md_covers: related.md_covers
                }

                const existing = scores.get(related.hid)
                const score = (rec.total ?? rec.up ?? 0) + (existing?.score ?? 0)
                scores.set(related.hid, { item: candidate, score })
            }
        }

        const ranked = [...scores.values()]
            .filter(entry => !seedIds.has(entry.item.hid))
            .sort((a, b) => b.score - a.score)
            .map(entry => entry.item)

        // Recommendation payloads carry no chapter count, so the floor cannot
        // be applied here without a lookup per entry. Rating/status filters
        // that do not need it are still honoured.
        return parseSearchList(ranked, { minChapters: 0, staleMonths: options.staleMonths })
    }

    /* -------------------------------------------------------------- *
     * Series
     * -------------------------------------------------------------- */

    async getMangaDetails(mangaId: string): Promise<SourceManga> {
        let response: CKComicResponse | undefined
        try {
            response = await this.fetchJson<CKComicResponse>(
                new CKUrlBuilder(CK_API).addPath('comic').addPath(mangaId).build()
            )
        } catch (error) {
            if ((error as Error)?.name === 'RateLimitedError') throw error
        }

        // ComicK answers "Not Found" on this endpoint for part of its own
        // catalogue - adult series in particular - while still listing those
        // titles in search and still serving their chapters. Stepmother's
        // Friends returns 525 chapters and no series document. Treating that
        // as fatal is what made a listed title error the moment it was
        // opened, so the page is rebuilt from what does answer instead.
        if (!response?.comic) return await this.detailsWithoutDocument(mangaId)

        await cacheIdentity(this.stateManager, mangaId, response.comic.slug, response.comic.title, response.comic.hid, englishNames(response.comic))

        return parseComicDetails(
            response,
            await getShowAltTitles(this.stateManager),
            await getCoverage(this.stateManager, mangaId),
            await getPreferEnglishTitles(this.stateManager)
        )
    }

    /**
     * Builds a series page for a title ComicK will not describe. Everything
     * here comes from endpoints that do answer: the identity captured when
     * the series was listed, a title search to recover it otherwise, and the
     * chapter list, which works even when the series document does not.
     */
    private async detailsWithoutDocument(mangaId: string): Promise<SourceManga> {
        const cached = await getCachedIdentity(this.stateManager, mangaId)
        let title = cached?.title
        let slug = cached?.slug
        let cover: string | undefined = cached?.cover
        let names = cached?.aliases

        if (!title) {
            // Nothing cached: recover the row from search, which still
            // carries this series even though the detail endpoint does not.
            const guess = titleFromSlug(slug ?? mangaId)
            const rows = await this.fetchJson<CKSearchItem[]>(
                new CKUrlBuilder(CK_API).addPath('v1.0').addPath('search')
                    .addQuery('q', guess)
                    .addQuery('limit', 20)
                    .addQuery('tachiyomi', 'true')
                    .build()
            )
            const row = (rows ?? []).find(r => r?.hid === mangaId)
            if (row) {
                title = row.title
                slug = row.slug
                cover = coverUrl(row.md_covers?.[0]?.b2key)
                names = englishNames(row)
            }
        }

        if (!title) throw new Error(`ComicK will not describe series "${mangaId}", and it is not in search either.`)

        await cacheIdentity(this.stateManager, mangaId, slug, title, mangaId, names, cover)

        return App.createSourceManga({
            id: mangaId,
            mangaInfo: App.createMangaInfo({
                titles: [title],
                image: cover ?? '',
                status: 'Ongoing',
                desc: 'ComicK does not publish a description for this series.'
            })
        })
    }

    /* -------------------------------------------------------------- *
     * Chapters - sourced from the mirror, since official ComicK no
     * longer serves readable chapters.
     * -------------------------------------------------------------- */

    async getChapters(mangaId: string): Promise<Chapter[]> {
        const language = await getLanguage(this.stateManager)
        const seriesId = await this.canonicalId(mangaId)
        const rows: CKChapterItem[] = []

        // Official ComicK serves up to 500 rows per request and reports the
        // true total, so even a 5,000-chapter series costs ~11 calls. The
        // mirror is fixed at 60 per page and would have cost 200+.
        let page = 1
        let total = Infinity

        while (rows.length < total && page <= MAX_CHAPTER_PAGES) {
            const batch = await this.fetchJson<CKChapterList>(
                new CKUrlBuilder(CK_API)
                    .addPath('comic').addPath(seriesId).addPath('chapters')
                    .addQuery('lang', language)
                    .addQuery('page', page)
                    .addQuery('limit', CHAPTER_PAGE_SIZE)
                    .build()
            )

            const chapters = batch?.chapters ?? []
            if (chapters.length === 0) break

            rows.push(...chapters)
            total = batch?.total ?? rows.length
            page++
        }

        // Rank groups by how much of THIS series each actually covers, then
        // let that ranking drive which release each chapter is credited to.
        // Pinning a 90%-coverage group means the missing 10% silently comes
        // from someone who renames the characters.
        const coverage = analyzeGroups(rows, language)
        const ranked = rankGroups(
            coverage,
            await getPreferredGroups(this.stateManager),
            await getPreferOwnGroups(this.stateManager)
        )

        // Store in the order actually used for selection, so the series page
        // shows the best group first rather than the longest raw run.
        const byRank = new Map(ranked.map((name, i) => [name, i]))
        const displayed = [...coverage]
            .sort((a, b) => (byRank.get(a.name) ?? 999) - (byRank.get(b.name) ?? 999))
            .slice(0, 6)
        await this.stateManager.store('coverage_' + mangaId, displayed)

        // ComicK indexes chapters ahead of what any provider can serve: The
        // Novel's Extra is listed to 167 while the mirror stops at 143, and
        // The Extra's Academy Survival Guide to 118 against the mirror's 104.
        // Those entries are guaranteed errors, so they are dropped.
        const unreadable = await this.unreadableAbove(mangaId, language)

        const chapters = parseOfficialChapters(
            rows,
            language,
            ranked,
            await getShowAllVersions(this.stateManager)
        )

        if (chapters.length === 0) {
            throw new Error(`ComicK lists no ${language} chapters for this series. Try another chapter language in the source settings.`)
        }

        if (!unreadable) return chapters

        const readable = chapters.filter(c => !unreadable(c.chapNum))

        // Never hide a whole series behind this: if it would remove most of
        // the list, the coverage data is wrong and everything is shown.
        return readable.length >= chapters.length * 0.5 ? readable : chapters
    }

    async getChapterDetails(mangaId: string, chapterId: string): Promise<ChapterDetails> {
        const { chap, lang, group } = decodeChapterId(chapterId)
        const ctx = await this.providerContext()
        const params = { mangaId, chap, lang, group }

        // Before reading the pin, not after: a binding written under the old
        // provider list must not decide where this chapter loads from.
        await this.wipedStaleCaches()
        const binding = await getBinding(this.stateManager, mangaId)

        // A pinned series stays on its provider. Switching mid-read would
        // change translation group and image quality partway through, which
        // is exactly what pinning exists to prevent.
        if (binding) {
            const pinned = providerById(binding.p)
            if (pinned) {
                try {
                    const pages = await pinned.pages(ctx, { ...params, key: binding.k })
                    if (pages.length > 0) {
                        // A release split into hundreds of images will stall on
                        // the mirror's CDN. If another provider carries the same
                        // chapter in fewer pieces, take it - one chapter from a
                        // different source beats a chapter that will not load.
                        const leaner = pages.length > HEAVY_CHAPTER
                            ? await this.leanerElsewhere(ctx, mangaId, params, binding.p, pages.length)
                            : undefined
                        return App.createChapterDetails({
                            id: chapterId,
                            mangaId,
                            pages: leaner ?? pages
                        })
                    }
                } catch {
                    // fall through to the failover decision below
                }

                // Deliberately NOT blocked by the pin here.
                //
                // Pinning exists to stop the translator changing mid-read, not
                // to withhold chapters. Providers hold different ranges of the
                // same series - the mirror's catalogue for The Extra's Academy
                // Survival Guide stops at chapter 104 while MangaDex carries
                // only the newest 13 - so a series pinned from a recent chapter
                // would refuse every older one. A chapter from the other source
                // beats no chapter at all, so this falls through to the search
                // below and only errors if nothing has it.
            }
        }

        const order = providerOrder(await getPreferredProvider(this.stateManager))
            .filter(p => p.id !== binding?.p)

        for (const provider of order) {
            try {
                const key = await this.resolveCached(ctx, provider, mangaId, lang)
                if (!key) continue

                const pages = await provider.pages(ctx, { ...params, key })
                if (pages.length === 0) continue

                // Only claim the series if it had no provider yet. A fallback
                // covering one missing chapter must not repin the whole series.
                if (!binding || !(await getLockProvider(this.stateManager))) {
                    await setBinding(this.stateManager, mangaId, { p: provider.id, k: key })
                }
                return App.createChapterDetails({ id: chapterId, mangaId, pages })
            } catch {
                // try the next provider
            }
        }

        throw new Error(`No image source has chapter ${chap} for this series. ComicK lists it, but neither ${PROVIDERS.map(p => p.name).join(' nor ')} carries readable pages for it.`)
    }

    /**
     * Looks for the same chapter on another provider when the current one
     * returns a heavily fragmented release.
     *
     * Measured on The Extra's Academy Survival Guide: the mirror serves
     * chapters 99-104 as 135-176 images each, because it holds only one
     * release for them. Where a second provider has the chapter it is often
     * far leaner - chapter 116 is 86 images on MangaDex.
     */
    private async leanerElsewhere(
        ctx: ProviderContext,
        mangaId: string,
        params: { chap: string, lang: string, group: string },
        currentProviderId: string,
        currentCount: number
    ): Promise<string[] | undefined> {
        for (const provider of PROVIDERS) {
            if (provider.id === currentProviderId) continue
            try {
                const key = await this.resolveCached(ctx, provider, mangaId, params.lang)
                if (!key) continue

                const pages = await provider.pages(ctx, { ...params, mangaId, key })
                if (pages.length > 0 && pages.length < currentCount) return pages
            } catch {
                // keep the current release
            }
        }

        return undefined
    }

    /**
     * Drops cached choices that were made under older rules, and reports
     * whether it did. Provider bindings go with the group choice: a series
     * pinned to the mirror before Asura, Flame and the Madara sites existed
     * would otherwise keep loading from the mirror forever, which is the
     * stale-pin problem that kept chapters fragmented long after the fix.
     */
    /** Captures title/cover for every row a listing returned. */
    private async rememberListing(rows: CKSearchItem[]): Promise<void> {
        try {
            await cacheListingIdentities(this.stateManager, rows ?? [], coverUrl)
        } catch {
            // Identity capture is an optimisation; never fail a listing for it.
        }
    }

    private async wipedStaleCaches(): Promise<boolean> {
        const stamp = Number(await this.stateManager.retrieve('selection_version') ?? 0)
        if (stamp === SELECTION_VERSION) return false

        await this.stateManager.store('group_choice', {})
        await this.stateManager.store('provider_bindings', {})
        await this.stateManager.store('resolve_cache', {})
        await this.stateManager.store('selection_version', SELECTION_VERSION)
        return true
    }

    /**
     * provider.resolve() with the answer remembered per series. Without this,
     * every chapter read past the pinned provider's coverage - the exact case
     * an aggregator exists for - re-runs resolve on every provider before
     * finding pages: Flame downloads its whole catalogue, each Madara site
     * runs a search. "Not on this provider" is remembered too, with an
     * expiry, since a series absent today may be picked up later. A thrown
     * error is never cached: a rate limit is not the same as "not here".
     */
    private async resolveCached(
        ctx: ProviderContext,
        provider: ImageProvider,
        mangaId: string,
        lang: string
    ): Promise<string | undefined> {
        const map = (await this.stateManager.retrieve('resolve_cache') as Record<string, Record<string, ResolveMemo>>) ?? {}
        const memo = map[mangaId]?.[provider.id]
        if (memo) {
            if (memo.k) return memo.k
            if (Date.now() - memo.t < NEGATIVE_RESOLVE_TTL_MS) return undefined
        }

        const identity = await this.identityFor(mangaId)
        const key = await provider.resolve(ctx, {
            title: identity.title ?? '',
            titles: identity.aliases,
            officialSlug: identity.slug,
            lang
        })

        map[mangaId] = { ...(map[mangaId] ?? {}), [provider.id]: { k: key, t: Date.now() } }
        await this.stateManager.store('resolve_cache', map)
        return key
    }

    private async providerContext(): Promise<ProviderContext> {
        return {
            fetchJson: this.fetchJson.bind(this),
            fetchText: this.fetchText.bind(this),
            cheerio: this.cheerio,
            mirror: await getMirror(this.stateManager),
            preferredGroups: await getPreferredGroups(this.stateManager),
            dataSaver: await getDataSaver(this.stateManager),
            getGroupChoice: async (mangaId: string) => {
                if (await this.wipedStaleCaches()) return undefined
                const map = (await this.stateManager.retrieve('group_choice') as Record<string, string>) ?? {}
                return map[mangaId]
            },
            setGroupChoice: async (mangaId: string, group: string) => {
                const map = (await this.stateManager.retrieve('group_choice') as Record<string, string>) ?? {}
                map[mangaId] = group
                await this.stateManager.store('group_choice', map)
            }
        }
    }

    /**
     * The chapters endpoint accepts only the hid - passing a slug returns an
     * empty list rather than an error. Entries sourced from /group/{slug}
     * carry slugs, so they are resolved (and cached) before use.
     */
    /**
     * Builds a predicate for chapters no provider can serve.
     *
     * Deliberately conservative: it only rules out chapters NEWER than the
     * mirror's newest, which is the failure everyone actually hits when the
     * mirror lags ComicK's index. Mid-range gaps are left alone rather than
     * risk hiding chapters that do exist. Any probe failure abandons the whole
     * idea, because silence is not evidence of absence.
     */
    private async unreadableAbove(mangaId: string, language: string): Promise<((chap: number) => boolean) | undefined> {
        const ctx = await this.providerContext()
        const identity = await this.identityFor(mangaId)

        let mirrorNewest: number | undefined
        const explicit = new Set<string>()

        for (const provider of PROVIDERS) {
            if (!provider.coverage) continue
            try {
                const key = await this.resolveCached(ctx, provider, mangaId, language)
                if (!key) continue

                const cov = await provider.coverage(ctx, {
                    key,
                    title: identity.title ?? '',
                    officialSlug: identity.slug,
                    lang: language
                })
                if (!cov) continue

                if (typeof cov.newest === 'number') {
                    mirrorNewest = Math.max(mirrorNewest ?? 0, cov.newest)
                }
                for (const n of cov.numbers ?? []) explicit.add(n)
            } catch {
                return undefined
            }
        }

        if (mirrorNewest === undefined) return undefined
        const ceiling = mirrorNewest

        return (chap: number) => chap > ceiling && !explicit.has(String(chap))
    }

    private async canonicalId(mangaId: string): Promise<string> {
        if (!mangaId.includes('-')) return mangaId

        const cached = await getCachedIdentity(this.stateManager, mangaId)
        if (cached?.hid) return cached.hid

        const details = await this.fetchJson<CKComicResponse>(
            new CKUrlBuilder(CK_API).addPath('comic').addPath(mangaId).build()
        )
        const hid = details?.comic?.hid
        if (!hid) throw new Error(`Could not resolve series "${mangaId}".`)

        await cacheIdentity(this.stateManager, mangaId, details.comic.slug, details.comic.title, hid, englishNames(details.comic))
        return hid
    }

    /** Official slug + title, from cache when the series page loaded it. */
    private async identityFor(mangaId: string): Promise<SeriesIdentity> {
        const cached = await getCachedIdentity(this.stateManager, mangaId)
        // An identity cached before aliases existed is refreshed once, so
        // strict resolvers get the full name list rather than the primary
        // title alone.
        if ((cached?.slug || cached?.title) && cached.aliases) return cached

        const details = await this.fetchJson<CKComicResponse>(
            new CKUrlBuilder(CK_API).addPath('comic').addPath(mangaId).build()
        )
        const identity: SeriesIdentity = {
            slug: details?.comic?.slug,
            title: details?.comic?.title,
            hid: details?.comic?.hid,
            aliases: englishNames(details?.comic)
        }
        await cacheIdentity(this.stateManager, mangaId, identity.slug, identity.title, identity.hid, identity.aliases)
        return identity
    }

    /**
     * Official ComicK ids do not exist on the mirror, so the two catalogues
     * are joined on slug, with a title search as fallback. Results are
     * cached to keep this to one extra request per series.
     */
    private async filterOptions(): Promise<ListFilterOptions> {
        return {
            minChapters: await getMinChapters(this.stateManager),
            staleMonths: await getStaleMonths(this.stateManager),
            requireCover: await getRequireCover(this.stateManager),
            preferEnglishTitles: await getPreferEnglishTitles(this.stateManager),
            requireEnglishTitle: await getRequireEnglishTitle(this.stateManager),
            minFollows: await getMinFollows(this.stateManager)
        }
    }

    private async fetchJson<T>(url: string): Promise<T> {
        const data = await this.fetchText(url)
        try {
            return JSON.parse(data) as T
        } catch {
            throw new Error(`ComicK returned a non-JSON response for ${url}. If this persists, run the Cloudflare bypass from the source menu.`)
        }
    }

    private async fetchText(url: string): Promise<string> {
        let response = await this.requestManager.schedule(App.createRequest({ url, method: 'GET' }), 1)

        // A 429 means "ask again later", not "this does not exist". Treating it
        // as a miss is actively harmful here: series resolution walks a list of
        // candidate slugs, so a rate-limited probe would look like a dead end
        // and pin the series to the wrong provider permanently.
        for (let attempt = 0; attempt < RATE_LIMIT_RETRIES && response.status === 429; attempt++) {
            await new Promise(resolve => setTimeout(resolve, RATE_LIMIT_BACKOFF_MS * (attempt + 1)))
            response = await this.requestManager.schedule(App.createRequest({ url, method: 'GET' }), 1)
        }

        const body = typeof response.data === 'string' ? response.data : String(response.data ?? '')

        if (response.status < 200 || response.status >= 300) {
            const host = url.includes('comick.dev') ? 'comick.dev' : 'the image mirror'
            if (body.includes('Just a moment') || body.includes('challenge-platform')) {
                throw new Error(`Cloudflare is challenging ${host}. Open the source settings and run the Cloudflare bypass, then retry.`)
            }
            if (response.status === 429) {
                throw new RateLimitedError(`${host} is rate limiting requests. Wait a moment and try again.`)
            }
            throw new Error(`Request to ${host} failed (${response.status}).`)
        }

        return body
    }
}
