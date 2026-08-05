import { CheerioAPI } from 'cheerio'

import {
    MirrorChapterList,
    MirrorSearchResponse,
    MDChapterList,
    MDAtHome,
    MDMangaList
} from './ComicKInterfaces'

import {
    CKUrlBuilder,
    MD_API,
    groupsMatch,
    parseJsonScript,
    slugify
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
}

export interface ResolveParams {
    title: string
    officialSlug?: string
    lang: string
}

export interface PageParams {
    key: string
    chap: string
    lang: string
    group: string
}

export interface ImageProvider {
    id: string
    name: string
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

    async resolve(ctx, { title, officialSlug, lang }) {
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
            } catch {
                // next candidate
            }
        }

        if (!title) return undefined

        try {
            const found = await ctx.fetchJson<MirrorSearchResponse>(
                new CKUrlBuilder(ctx.mirror).addPath('api').addPath('search').addQuery('q', title).build()
            )
            const match = (found?.data ?? []).find(row =>
                row?.title?.toLowerCase() === title.toLowerCase()
            ) ?? found?.data?.[0]
            return match?.slug
        } catch {
            return undefined
        }
    },

    async pages(ctx, { key, chap, lang, group }) {
        const lookup = await ctx.fetchJson<MirrorChapterList>(
            new CKUrlBuilder(ctx.mirror)
                .addPath('api').addPath('comics').addPath(key).addPath('chapter-list')
                .addQuery('lang', lang)
                .addQuery('chap', chap)
                .build()
        )

        const candidates = lookup?.data ?? []
        if (candidates.length === 0) return []

        // Prefer the group official ComicK credited so translations stay
        // consistent from one chapter to the next.
        const preferred = candidates.find(row => {
            const names = Array.isArray(row.group_name) ? row.group_name : [row.group_name]
            return names.some(name => groupsMatch(name, group))
        }) ?? candidates[0]!

        const path = `${preferred.hid}-chapter-${preferred.chap ?? chap}-${preferred.lang || lang}`
        const html = await ctx.fetchText(`${ctx.mirror}/comic/${key}/${path}`)

        const data = parseJsonScript<{ chapter?: { images?: { url: string }[] } }>(ctx.cheerio, html, '#sv-data')
        return (data?.chapter?.images ?? []).map(i => i?.url).filter((u): u is string => !!u)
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

    async resolve(ctx, { title }) {
        if (!title) return undefined

        const found = await ctx.fetchJson<MDMangaList>(
            new CKUrlBuilder(MD_API).addPath('manga')
                .addQuery('title', title)
                .addQuery('limit', 5)
                .build()
        )

        const rows = found?.data ?? []
        if (rows.length === 0) return undefined

        const wanted = title.toLowerCase().trim()
        const exact = rows.find(row => {
            const titles = Object.values(row.attributes?.title ?? {})
            const alts = (row.attributes?.altTitles ?? []).flatMap(a => Object.values(a))
            return [...titles, ...alts].some(t => String(t).toLowerCase().trim() === wanted)
        })

        return (exact ?? rows[0])?.id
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
        const files = server?.chapter?.data ?? []
        if (!base || !hash || files.length === 0) return []

        // `data` is original quality; `dataSaver` is the compressed variant.
        return files.map(file => `${base}/data/${hash}/${file}`)
    }
}

export const PROVIDERS: ImageProvider[] = [comickMirror, mangaDex]

export function providerById(id: string): ImageProvider | undefined {
    return PROVIDERS.find(p => p.id === id)
}

/** Preferred provider first, then the rest in declaration order. */
export function providerOrder(preferredId: string): ImageProvider[] {
    const preferred = providerById(preferredId)
    if (!preferred) return [...PROVIDERS]
    return [preferred, ...PROVIDERS.filter(p => p.id !== preferred.id)]
}
