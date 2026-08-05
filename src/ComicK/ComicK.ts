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
    CKSearchItem,
    MirrorChapterList,
    MirrorPageList,
    MirrorSearchResponse,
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
    decodeChapterId,
    groupsMatch,
    parseJsonScript,
    slugify
} from './ComicKHelper'

import {
    ListFilterOptions,
    parseComicDetails,
    parseOfficialChapters,
    parseSearchList
} from './ComicKParser'

import {
    cacheMirrorSlug,
    cacheIdentity,
    getCachedIdentity,
    getCachedMirrorSlug,
    getContentRatings,
    getDefaultSort,
    getLanguage,
    getMinChapters,
    getMirror,
    getSeeds,
    getShowAltTitles,
    getStaleMonths,
    sourceSettings
} from './ComicKSettings'

import genreData from './external/genres.json'

const GENRES = genreData as unknown as CKGenre[]

export const ComicKInfo: SourceInfo = {
    author: 'Joshua',
    description: 'Official ComicK catalogue with a global chapter-count floor, the full tag taxonomy, time-windowed trending and community recommendations. Page images are transported via a mirror.',
    icon: 'icon.png',
    name: 'ComicK',
    version: '1.0.0',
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

/** Official ComicK accepts up to 500 chapter rows per request. */
const CHAPTER_PAGE_SIZE = 500

/** Safety stop; 250 x 500 rows is far beyond any real series. */
const MAX_CHAPTER_PAGES = 250

interface MirrorResolution {
    slug: string
    /** Populated when resolution probed with a chapter number. */
    lookup?: MirrorChapterList
}

/** 0.8 filter UI is tag-based, so a numeric floor is expressed as buckets. */
const LENGTH_BUCKETS = [20, 50, 100, 200, 300, 500]

interface ShelfContext {
    minChapters: number
    ratings: string[]
}

interface Shelf {
    id: string
    title: string
    type: HomeSectionType
    /** Absent for shelves that are not a plain search query. */
    url?: (page: number, ctx: ShelfContext) => string
    paged: boolean
}

const SHELVES: Shelf[] = [
    {
        id: 'trend_week',
        title: 'Trending This Week',
        type: HomeSectionType.featured,
        paged: true,
        url: (page, ctx) => search()
            .addQuery('time', 7).addQuery('sort', 'view')
            .addQuery('minimum', ctx.minChapters || undefined)
            .addQuery('content_rating', ctx.ratings)
            .addQuery('page', page).build()
    },
    {
        id: 'trend_month',
        title: 'Trending This Month',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => search()
            .addQuery('time', 30).addQuery('sort', 'view')
            .addQuery('minimum', ctx.minChapters || undefined)
            .addQuery('content_rating', ctx.ratings)
            .addQuery('page', page).build()
    },
    {
        id: 'trend_halfyear',
        title: 'Trending - Last 6 Months',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => search()
            .addQuery('time', 180).addQuery('sort', 'view')
            .addQuery('minimum', ctx.minChapters || undefined)
            .addQuery('content_rating', ctx.ratings)
            .addQuery('page', page).build()
    },
    {
        id: 'recommended',
        title: 'More Like What You Like',
        type: HomeSectionType.singleRowNormal,
        paged: false
    },
    {
        id: 'long_manhua',
        title: 'Long Manhua, Highly Rated',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => search()
            .addQuery('country', 'cn')
            .addQuery('minimum', Math.max(100, ctx.minChapters))
            .addQuery('sort', 'rating')
            .addQuery('content_rating', ctx.ratings)
            .addQuery('page', page).build()
    },
    {
        id: 'completed_epics',
        title: 'Completed Epics',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => search()
            .addQuery('status', 2).addQuery('completed', 'true')
            .addQuery('minimum', Math.max(200, ctx.minChapters))
            .addQuery('sort', 'user_follow_count')
            .addQuery('content_rating', ctx.ratings)
            .addQuery('page', page).build()
    },
    {
        id: 'proven_new',
        title: 'Proven Newcomers',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => search()
            .addQuery('from', new Date().getFullYear() - 2)
            .addQuery('minimum', Math.max(40, ctx.minChapters))
            .addQuery('sort', 'follow')
            .addQuery('content_rating', ctx.ratings)
            .addQuery('page', page).build()
    },
    {
        id: 'latest',
        title: 'Latest Updates',
        type: HomeSectionType.singleRowNormal,
        paged: true,
        url: (page, ctx) => search()
            .addQuery('sort', 'uploaded')
            .addQuery('minimum', ctx.minChapters || undefined)
            .addQuery('content_rating', ctx.ratings)
            .addQuery('page', page).build()
    }
]

function search(): CKUrlBuilder {
    return new CKUrlBuilder(CK_API).addPath('v1.0').addPath('search').addQuery('limit', PAGE_SIZE)
}

export class ComicK implements ChapterProviding, HomePageSectionsProviding, MangaProviding, SearchResultsProviding {

    constructor(public cheerio: CheerioAPI) { }

    stateManager = App.createSourceStateManager()

    requestManager = App.createRequestManager({
        requestsPerSecond: 3,
        requestTimeout: 20000,
        interceptor: {
            interceptRequest: async (request: Request) => {
                // Two hosts are in play; each needs its own referer.
                const isMirror = !request.url.includes('comick.dev')
                const origin = isMirror ? await getMirror(this.stateManager) : CK_SITE

                request.headers = {
                    ...(request.headers ?? {}),
                    referer: `${origin}/`,
                    'user-agent': await this.requestManager.getDefaultUserAgent()
                }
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
            results: parseSearchList(rows, options),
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
            ratings: await getContentRatings(this.stateManager)
        }

        const promises: Promise<void>[] = []

        for (const shelf of SHELVES) {
            promises.push(
                (async () => {
                    let items: PartialSourceManga[] = []
                    try {
                        items = shelf.id === 'recommended'
                            ? await this.recommendationItems(options)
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
                        title: shelf.title,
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
            ratings: await getContentRatings(this.stateManager)
        }

        const items = await this.fetchJson<CKSearchItem[]>(shelf.url(page, ctx))
        const rows = Array.isArray(items) ? items : []
        const results: PartialSourceManga[] = parseSearchList(rows, options)

        return App.createPagedResults({
            results,
            metadata: rows.length >= PAGE_SIZE ? { page: page + 1 } : undefined
        })
    }

    /**
     * Merges ComicK's community recommendations across the user's seed
     * series, ranked by net vote score, minus the seeds themselves.
     */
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
        await cacheIdentity(this.stateManager, mangaId, response.comic.slug, response.comic.title)

        return parseComicDetails(response, await getShowAltTitles(this.stateManager))
    }

    /* -------------------------------------------------------------- *
     * Chapters - sourced from the mirror, since official ComicK no
     * longer serves readable chapters.
     * -------------------------------------------------------------- */

    async getChapters(mangaId: string): Promise<Chapter[]> {
        const language = await getLanguage(this.stateManager)
        const rows: CKChapterItem[] = []

        // Official ComicK serves up to 500 rows per request and reports the
        // true total, so even a 5,000-chapter series costs ~11 calls. The
        // mirror is fixed at 60 per page and would have cost 200+.
        let page = 1
        let total = Infinity

        while (rows.length < total && page <= MAX_CHAPTER_PAGES) {
            const batch = await this.fetchJson<CKChapterList>(
                new CKUrlBuilder(CK_API)
                    .addPath('comic').addPath(mangaId).addPath('chapters')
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

        const chapters = parseOfficialChapters(rows, language)

        if (chapters.length === 0) {
            throw new Error(`ComicK lists no ${language} chapters for this series. Try another chapter language in the source settings.`)
        }

        return chapters
    }

    async getChapterDetails(mangaId: string, chapterId: string): Promise<ChapterDetails> {
        const mirror = await getMirror(this.stateManager)
        const { chap, lang, group } = decodeChapterId(chapterId)
        const resolved = await this.resolveMirrorSlug(mangaId, chap)
        const slug = resolved.slug

        // The mirror can be queried for a single chapter number, which returns
        // one row per scanlation group. Prefer the same group the official list
        // credited, so the reader stays consistent release to release.
        const lookup = resolved.lookup ?? await this.fetchJson<MirrorChapterList>(
            new CKUrlBuilder(mirror)
                .addPath('api').addPath('comics').addPath(slug).addPath('chapter-list')
                .addQuery('lang', lang)
                .addQuery('chap', chap)
                .build()
        )

        const candidates = lookup?.data ?? []
        if (candidates.length === 0) {
            throw new Error(`Chapter ${chap} is not available on the image mirror yet. It may have been published on ComicK but not mirrored.`)
        }

        const preferred = candidates.find(row => {
            const names = Array.isArray(row.group_name) ? row.group_name : [row.group_name]
            return names.some(name => groupsMatch(name, group))
        }) ?? candidates[0]!

        const path = `${preferred.hid}-chapter-${preferred.chap ?? chap}-${preferred.lang || lang}`
        const html = await this.fetchText(`${mirror}/comic/${slug}/${path}`)

        const data = parseJsonScript<MirrorPageList>(this.cheerio, html, '#sv-data')
        const pages = (data?.chapter?.images ?? [])
            .map(image => image?.url)
            .filter((url): url is string => !!url)

        if (pages.length === 0) {
            throw new Error('This chapter returned no pages. It may be hosted externally by the scanlation group.')
        }

        return App.createChapterDetails({ id: chapterId, mangaId, pages })
    }

    /**
     * Official ComicK ids do not exist on the mirror, so the two catalogues
     * are joined on slug, with a title search as fallback. Results are
     * cached to keep this to one extra request per series.
     */
    private async resolveMirrorSlug(mangaId: string, probeChap?: string): Promise<MirrorResolution> {
        const language = await getLanguage(this.stateManager)
        const mirror = await getMirror(this.stateManager)

        const cached = await getCachedMirrorSlug(this.stateManager, mangaId)
        if (cached) return { slug: cached }

        // Details were almost certainly loaded moments ago to render the series
        // page; reuse that instead of fetching the document again.
        let identity = await getCachedIdentity(this.stateManager, mangaId)

        if (!identity?.slug && !identity?.title) {
            const details = await this.fetchJson<CKComicResponse>(
                new CKUrlBuilder(CK_API).addPath('comic').addPath(mangaId).build()
            )
            identity = { slug: details?.comic?.slug, title: details?.comic?.title }
        }

        const officialSlug = identity?.slug
        const title = identity?.title
        if (!officialSlug && !title) throw new Error(`Could not resolve series "${mangaId}".`)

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

        // When resolving on the way to reading a chapter, the probe carries the
        // chapter number so a successful match doubles as the chapter lookup
        // instead of costing a second round trip.
        for (const candidate of candidates) {
            try {
                const probe = await this.fetchJson<MirrorChapterList>(
                    new CKUrlBuilder(mirror)
                        .addPath('api').addPath('comics').addPath(candidate).addPath('chapter-list')
                        .addQuery('lang', language)
                        .addQuery('chap', probeChap)
                        .build()
                )
                if ((probe?.data ?? []).length > 0) {
                    await cacheMirrorSlug(this.stateManager, mangaId, candidate)
                    return { slug: candidate, lookup: probeChap ? probe : undefined }
                }
            } catch {
                // try the next candidate
            }
        }

        // Last resort: search the mirror by title.
        if (title) {
            try {
                const found = await this.fetchJson<MirrorSearchResponse>(
                    new CKUrlBuilder(mirror).addPath('api').addPath('search').addQuery('q', title).build()
                )
                const match = (found?.data ?? []).find(row =>
                    row?.title?.toLowerCase() === title.toLowerCase()
                ) ?? found?.data?.[0]

                if (match?.slug) {
                    await cacheMirrorSlug(this.stateManager, mangaId, match.slug)
                    return { slug: match.slug }
                }
            } catch {
                // fall through
            }
        }

        throw new Error(`"${title ?? mangaId}" could not be matched on the image mirror, so its chapters cannot be read. The series may not exist there.`)
    }

    /* -------------------------------------------------------------- *
     * Transport
     * -------------------------------------------------------------- */

    private async filterOptions(): Promise<ListFilterOptions> {
        return {
            minChapters: await getMinChapters(this.stateManager),
            staleMonths: await getStaleMonths(this.stateManager)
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
        const response = await this.requestManager.schedule(App.createRequest({ url, method: 'GET' }), 1)
        const body = typeof response.data === 'string' ? response.data : String(response.data ?? '')

        if (response.status < 200 || response.status >= 300) {
            const host = url.includes('comick.dev') ? 'comick.dev' : 'the image mirror'
            if (body.includes('Just a moment') || body.includes('challenge-platform')) {
                throw new Error(`Cloudflare is challenging ${host}. Open the source settings and run the Cloudflare bypass, then retry.`)
            }
            throw new Error(`Request to ${host} failed (${response.status}).`)
        }

        return body
    }
}
