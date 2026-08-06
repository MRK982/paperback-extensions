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
    CKUrlBuilder,
    CK_API,
    CK_COUNTRIES,
    CK_DEMOGRAPHICS,
    CK_SITE,
    CK_SORTS,
    CK_STATUS,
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
    PROVIDERS,
    ProviderContext,
    providerById,
    providerOrder
} from './ComicKProviders'

import {
    cacheIdentity,
    getAllowFailover,
    getBinding,
    getCachedIdentity,
    getContentRatings,
    getCoverage,
    getHiddenGenres,
    getRequireCover,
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
    getSeeds,
    setBinding,
    getShowAllVersions,
    getShowAltTitles,
    getStaleMonths,
    sourceSettings
} from './ComicKSettings'

import genreData from './external/genres.json'

const GENRES = genreData as unknown as CKGenre[]

export const ComicKInfo: SourceInfo = {
    author: 'Joshua',
    description: 'Aggregator built on the official ComicK catalogue: global chapter-count floor, full tag taxonomy, sorting, time-windowed trending and community recommendations. Page images come from multiple sources, pinned per series so a read never switches mid-manga.',
    icon: 'icon.png',
    name: 'ComicK',
    version: '2.2.0',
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
    paged: boolean
}

const SHELVES: Shelf[] = [
    {
        // Built from /group/{slug} rather than a search query - see
        // scanlatorItems(). This is the closest thing to Asura's own front
        // page: their actual catalogue, ranked by followers.
        id: 'scanlator',
        title: 'From Your Scanlators',
        type: HomeSectionType.featured,
        paged: false
    },
    {
        id: 'popular',
        title: (ctx) => `Most Followed ${ORIGIN_LABEL[ctx.origin] ?? 'Series'}`,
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
        id: 'top_rated',
        title: 'Highest Rated',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => shelf()
            .addQuery('sort', 'rating')
            .addQuery('country', ctx.origin === 'all' ? undefined : ctx.origin)
            .addQuery('minimum', Math.max(100, ctx.minChapters))
            .addQuery('content_rating', ctx.ratings)
            .addQuery('excludes', ctx.hiddenGenres)
            .addQuery('page', page).build()
    },
    {
        id: 'long_runners',
        title: '75+ Chapters',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        // Sorted by views, not follows: follows would return the same list as
        // the Most Followed shelf, since nearly everything popular is already
        // past 75 chapters. Avoid sort=average_rating entirely - unrated
        // series all sit at 5.16 and swamp it.
        url: (page, ctx) => shelf()
            .addQuery('sort', 'view')
            .addQuery('country', ctx.origin === 'all' ? undefined : ctx.origin)
            .addQuery('minimum', Math.max(75, ctx.minChapters))
            .addQuery('content_rating', ctx.ratings)
            .addQuery('excludes', ctx.hiddenGenres)
            .addQuery('page', page).build()
    },
    {
        id: 'recommended',
        title: 'More Like What You Like',
        type: HomeSectionType.singleRowNormal,
        paged: false
    },
    {
        id: 'completed_epics',
        title: 'Completed Epics',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => shelf()
            .addQuery('status', 2).addQuery('completed', 'true')
            .addQuery('country', ctx.origin === 'all' ? undefined : ctx.origin)
            .addQuery('minimum', Math.max(200, ctx.minChapters))
            .addQuery('sort', 'user_follow_count')
            .addQuery('content_rating', ctx.ratings)
            .addQuery('excludes', ctx.hiddenGenres)
            .addQuery('page', page).build()
    },
    {
        id: 'proven_new',
        title: 'Proven Newcomers',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => shelf()
            .addQuery('from', new Date().getFullYear() - 2)
            .addQuery('country', ctx.origin === 'all' ? undefined : ctx.origin)
            .addQuery('minimum', Math.max(40, ctx.minChapters))
            .addQuery('sort', 'follow')
            .addQuery('content_rating', ctx.ratings)
            .addQuery('excludes', ctx.hiddenGenres)
            .addQuery('page', page).build()
    },
    {
        id: 'latest',
        title: 'Latest Updates',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => shelf()
            .addQuery('sort', 'uploaded')
            .addQuery('country', ctx.origin === 'all' ? undefined : ctx.origin)
            .addQuery('minimum', ctx.minChapters || undefined)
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

    requestManager = App.createRequestManager({
        requestsPerSecond: 3,
        requestTimeout: 20000,
        interceptor: {
            interceptRequest: async (request: Request) => {
                // Three hosts are in play. MangaDex is a plain public API and
                // wants no spoofed referer; the other two do.
                const url = request.url
                const headers: Record<string, string> = {
                    ...(request.headers ?? {}),
                    'user-agent': await this.requestManager.getDefaultUserAgent()
                }

                if (!url.includes('mangadex.org')) {
                    const origin = url.includes('comick.dev') ? CK_SITE : await getMirror(this.stateManager)
                    headers['referer'] = `${origin}/`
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
                        const origin = response.request?.url?.includes('comick.dev')
                            ? CK_SITE
                            : await getMirror(this.stateManager)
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
        const ratings = await getContentRatings(this.stateManager)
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
            .addQuery('excludes', excludedGenres)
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

        return App.createPagedResults({
            results: parseSearchList(rows, options, query.title),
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
            hiddenGenres: await getHiddenGenres(this.stateManager),
            preferredGroups: await getPreferredGroups(this.stateManager)
        }

        const promises: Promise<void>[] = []

        for (const shelf of SHELVES) {
            promises.push(
                (async () => {
                    let items: PartialSourceManga[] = []
                    try {
                        items = shelf.id === 'recommended'
                            ? await this.recommendationItems(options)
                            : shelf.id === 'scanlator'
                                ? await this.scanlatorItems(options, ctx)
                                : parseSearchList(await this.fetchJson<CKSearchItem[]>(shelf.url!(1, ctx)) ?? [], options)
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
        if (!shelf?.url) return App.createPagedResults({ results: [] })

        const page = metadata?.page ?? 1
        const options = await this.filterOptions()
        const ctx: ShelfContext = {
            minChapters: options.minChapters,
            ratings: await getContentRatings(this.stateManager),
            origin: await getPreferredOrigin(this.stateManager),
            hiddenGenres: await getHiddenGenres(this.stateManager),
            preferredGroups: await getPreferredGroups(this.stateManager)
        }

        const items = await this.fetchJson<CKSearchItem[]>(shelf.url(page, ctx))
        const rows = Array.isArray(items) ? items : []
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
    private async scanlatorItems(options: ListFilterOptions, ctx: ShelfContext): Promise<PartialSourceManga[]> {
        const groups = ctx.preferredGroups.slice(0, 2)
        if (groups.length === 0) return []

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
                if (!comic?.slug) continue
                if (merged.has(comic.slug)) continue
                if (ctx.origin !== 'all' && comic.country && comic.country !== ctx.origin) continue

                merged.set(comic.slug, {
                    // The group endpoint has no hid; the slug resolves the
                    // series just as well on every downstream call.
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

        // Capped like every other shelf: 300+ entries is 300+ cover requests
        // the moment Discover opens, which is what throttles the image CDN.
        const ranked = [...merged.values()]
            .sort((a, b) => (b.user_follow_count ?? 0) - (a.user_follow_count ?? 0))
            .slice(0, SHELF_PAGE_SIZE)

        // Titles here come from the slug, so the English-title requirement
        // would reject all of them - it only applies to md_titles data.
        return parseSearchList(ranked, { ...options, requireEnglishTitle: false })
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
        const response = await this.fetchJson<CKComicResponse>(
            new CKUrlBuilder(CK_API).addPath('comic').addPath(mangaId).build()
        )

        if (!response?.comic) throw new Error(`Could not load series "${mangaId}" from ComicK.`)

        // Remember slug/title so the first chapter read can resolve the mirror
        // without re-fetching this same document.
        await cacheIdentity(this.stateManager, mangaId, response.comic.slug, response.comic.title, response.comic.hid)

        return parseComicDetails(
            response,
            await getShowAltTitles(this.stateManager),
            await getCoverage(this.stateManager, mangaId),
            await getPreferEnglishTitles(this.stateManager)
        )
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

        const chapters = parseOfficialChapters(
            rows,
            language,
            ranked,
            await getShowAllVersions(this.stateManager)
        )

        if (chapters.length === 0) {
            throw new Error(`ComicK lists no ${language} chapters for this series. Try another chapter language in the source settings.`)
        }

        return chapters
    }

    async getChapterDetails(mangaId: string, chapterId: string): Promise<ChapterDetails> {
        const { chap, lang, group } = decodeChapterId(chapterId)
        const ctx = await this.providerContext()
        const params = { mangaId, chap, lang, group }

        const locked = await getLockProvider(this.stateManager)
        const binding = await getBinding(this.stateManager, mangaId)

        // A pinned series stays on its provider. Switching mid-read would
        // change translation group and image quality partway through, which
        // is exactly what pinning exists to prevent.
        if (binding) {
            const pinned = providerById(binding.p)
            if (pinned) {
                try {
                    const pages = await pinned.pages(ctx, { ...params, key: binding.k })
                    if (pages.length > 0) return App.createChapterDetails({ id: chapterId, mangaId, pages })
                } catch {
                    // fall through to the failover decision below
                }

                if (locked && !(await getAllowFailover(this.stateManager))) {
                    throw new Error(`${pinned.name} has no images for chapter ${chap}. This series is pinned to ${pinned.name}; enable "Fall back if locked source fails" in settings, or use "Unpin all series" to re-scan.`)
                }
            }
        }

        const identity = await this.identityFor(mangaId)
        const order = providerOrder(await getPreferredProvider(this.stateManager))
            .filter(p => p.id !== binding?.p)

        for (const provider of order) {
            try {
                const key = await provider.resolve(ctx, {
                    title: identity.title ?? '',
                    officialSlug: identity.slug,
                    lang
                })
                if (!key) continue

                const pages = await provider.pages(ctx, { ...params, key })
                if (pages.length === 0) continue

                await setBinding(this.stateManager, mangaId, { p: provider.id, k: key })
                return App.createChapterDetails({ id: chapterId, mangaId, pages })
            } catch {
                // try the next provider
            }
        }

        throw new Error(`No image source has chapter ${chap} for this series. ComicK lists it, but neither ${PROVIDERS.map(p => p.name).join(' nor ')} carries readable pages for it.`)
    }

    private async providerContext(): Promise<ProviderContext> {
        return {
            fetchJson: this.fetchJson.bind(this),
            fetchText: this.fetchText.bind(this),
            cheerio: this.cheerio,
            mirror: await getMirror(this.stateManager),
            preferredGroups: await getPreferredGroups(this.stateManager),
            getGroupChoice: async (mangaId: string) => {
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
    private async canonicalId(mangaId: string): Promise<string> {
        if (!mangaId.includes('-')) return mangaId

        const cached = await getCachedIdentity(this.stateManager, mangaId)
        if (cached?.hid) return cached.hid

        const details = await this.fetchJson<CKComicResponse>(
            new CKUrlBuilder(CK_API).addPath('comic').addPath(mangaId).build()
        )
        const hid = details?.comic?.hid
        if (!hid) throw new Error(`Could not resolve series "${mangaId}".`)

        await cacheIdentity(this.stateManager, mangaId, details.comic.slug, details.comic.title, hid)
        return hid
    }

    /** Official slug + title, from cache when the series page loaded it. */
    private async identityFor(mangaId: string): Promise<{ slug?: string, title?: string }> {
        const cached = await getCachedIdentity(this.stateManager, mangaId)
        if (cached?.slug || cached?.title) return cached

        const details = await this.fetchJson<CKComicResponse>(
            new CKUrlBuilder(CK_API).addPath('comic').addPath(mangaId).build()
        )
        const identity = { slug: details?.comic?.slug, title: details?.comic?.title }
        await cacheIdentity(this.stateManager, mangaId, identity.slug, identity.title)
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
