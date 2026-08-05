import {
    Chapter,
    PartialSourceManga,
    SourceManga,
    Tag
} from '@paperback/types'

import {
    CKChapterItem,
    CKComicResponse,
    CKSearchItem
} from './ComicKInterfaces'

import {
    CK_DEMOGRAPHICS,
    coverUrl,
    encodeChapterId,
    mapStatus,
    monthsSince,
    stripHtml
} from './ComicKHelper'

export interface ListFilterOptions {
    /** Drop rows below this chapter count. 0 disables. */
    minChapters: number
    /** Drop Ongoing rows untouched for longer than this many months. 0 disables. */
    staleMonths: number
}

/**
 * The chapter floor is enforced server-side via `minimum=`, but shelves
 * backed by endpoints without that parameter (and recommendation payloads)
 * still need it applied here.
 */
export function passesFilters(item: CKSearchItem, options: ListFilterOptions): boolean {
    if (options.minChapters > 0) {
        const chapters = Number(item.last_chapter ?? 0)
        if (!chapters || chapters < options.minChapters) return false
    }

    if (options.staleMonths > 0 && item.status === 1) {
        if (monthsSince(item.uploaded_at) > options.staleMonths) return false
    }

    return true
}

export function parseSearchList(items: CKSearchItem[], options: ListFilterOptions): PartialSourceManga[] {
    const results: PartialSourceManga[] = []
    const seen = new Set<string>()

    for (const item of items) {
        if (!item?.hid || !item?.title) continue
        if (seen.has(item.hid)) continue
        if (!passesFilters(item, options)) continue
        seen.add(item.hid)

        const chapters = Number(item.last_chapter ?? 0)
        const rating = item.bayesian_rating ?? item.rating

        const parts: string[] = []
        if (chapters > 0) parts.push(`${chapters} ch`)
        if (rating) parts.push(`★ ${Number(rating).toFixed(1)}`)

        results.push(App.createPartialSourceManga({
            mangaId: item.hid,
            title: item.title,
            image: coverUrl(item.md_covers?.[0]?.b2key),
            subtitle: parts.join('  ·  ')
        }))
    }

    return results
}

export function parseComicDetails(response: CKComicResponse, showAltTitles: boolean): SourceManga {
    const comic = response.comic

    const titles: string[] = [comic.title]
    if (showAltTitles) {
        for (const alt of comic.md_titles ?? []) {
            if (alt?.title && !titles.includes(alt.title)) titles.push(alt.title)
        }
    }

    const tags: Tag[] = []
    const seenTags = new Set<string>()
    for (const entry of comic.md_comic_md_genres ?? []) {
        const genre = entry?.md_genres
        if (!genre?.name) continue
        const id = genre.slug ?? genre.name
        if (seenTags.has(id)) continue
        seenTags.add(id)
        tags.push(App.createTag({ id: `genre:${id}`, label: genre.name }))
    }

    // Facts ComicK exposes that Paperback has no dedicated field for.
    const facts: string[] = []
    if (comic.year) facts.push(`Year: ${comic.year}`)
    if (comic.chapter_count ?? comic.last_chapter) {
        facts.push(`Chapters: ${comic.chapter_count ?? comic.last_chapter}`)
    }
    if (comic.bayesian_rating) {
        facts.push(`Rating: ${Number(comic.bayesian_rating).toFixed(2)}${comic.rating_count ? ` (${comic.rating_count} votes)` : ''}`)
    }
    if (comic.user_follow_count) facts.push(`Follows: ${comic.user_follow_count.toLocaleString()}`)
    if (comic.demographic && CK_DEMOGRAPHICS[String(comic.demographic)]) {
        facts.push(`Demographic: ${CK_DEMOGRAPHICS[String(comic.demographic)]}`)
    }

    const related = (comic.relate_from ?? [])
        .map(r => r?.relate_to?.title)
        .filter((t): t is string => !!t)

    const descriptionParts: string[] = []
    const body = stripHtml(comic.desc)
    if (body) descriptionParts.push(body)
    if (facts.length > 0) descriptionParts.push(facts.join('\n'))
    if (related.length > 0) descriptionParts.push(`Related series:\n${related.map(t => `- ${t}`).join('\n')}`)

    return App.createSourceManga({
        id: comic.hid,
        mangaInfo: App.createMangaInfo({
            titles: titles.length > 0 ? titles : ['Unknown'],
            image: coverUrl(comic.md_covers?.[0]?.b2key),
            author: (response.authors ?? []).map(a => a.name).filter(Boolean).join(', '),
            artist: (response.artists ?? []).map(a => a.name).filter(Boolean).join(', '),
            desc: descriptionParts.length > 0 ? descriptionParts.join('\n\n') : 'No description available.',
            status: mapStatus(comic.status, comic.translation_completed),
            tags: tags.length > 0
                ? [App.createTagSection({ id: 'genres', label: 'Genres', tags })]
                : []
        })
    })
}

/**
 * Chapters come from official ComicK - it is authoritative, carries proper
 * group and volume data, and serves up to 500 rows per request (the mirror
 * is fixed at 60, which meant 200+ requests for a long series).
 *
 * Duplicate chapter numbers from competing scanlation groups are collapsed,
 * keeping the first (newest) upload.
 */
export function parseOfficialChapters(
    items: CKChapterItem[],
    language: string
): Chapter[] {
    const chapters: Chapter[] = []
    const seen = new Set<string>()
    let sortingIndex = 0

    for (const item of items) {
        if (!item?.hid) continue
        if (item.lang && item.lang !== language) continue

        const chapNum = Number(item.chap ?? 0)
        const volume = Number(item.vol ?? 0)

        // Deliberately keyed on chapter number ALONE, not volume+chapter.
        // The mirror files the same chapter under several different volume
        // values (Solo Leveling ch.200 appears 7 times), so including volume
        // in the key lets every duplicate through and inflates the list.
        const identifier = isNaN(chapNum) ? `raw:${item.chap ?? item.hid}` : `ch:${chapNum}`
        if (seen.has(identifier)) continue
        seen.add(identifier)

        // Prefer the richer md_chapters_groups title, falling back to group_name.
        const groupTitle = item.md_chapters_groups?.[0]?.md_groups?.title
        const group = groupTitle
            ?? (Array.isArray(item.group_name) ? item.group_name.filter(Boolean).join(', ') : '')

        const published = item.publish_at ?? item.created_at
        const parsed = published ? new Date(published) : undefined
        const time = parsed && !isNaN(parsed.getTime()) ? parsed : new Date()

        chapters.push(App.createChapter({
            id: encodeChapterId(item.chap ?? String(chapNum), item.lang || language, group),
            name: item.title?.trim() ? item.title.trim() : '',
            chapNum: isNaN(chapNum) ? 0 : chapNum,
            volume: isNaN(volume) ? 0 : volume,
            langCode: item.lang || language,
            group,
            time,
            sortingIndex
        }))

        sortingIndex--
    }

    return chapters.map(chapter => {
        chapter.sortingIndex += chapters.length
        return App.createChapter(chapter)
    })
}
