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
    bestEnglishTitle,
    coverUrl,
    hasEnglishTitle,
    titleForQuery,
    encodeChapterId,
    groupsMatch,
    mapStatus,
    monthsSince,
    stripHtml
} from './ComicKHelper'

export interface ListFilterOptions {
    /** Drop rows below this chapter count. 0 disables. */
    minChapters: number
    /** Drop Ongoing rows untouched for longer than this many months. 0 disables. */
    staleMonths: number
    /** Drop rows with no cover art, which render as blank tiles. */
    requireCover?: boolean
    /** Show the recognisable English name instead of ComicK's default title. */
    preferEnglishTitles?: boolean
    /**
     * Drop entries with no English title at all. These are romanisations
     * like "Geu Angnyeo reul Josimhaseyo!" - unreadable if you do not speak
     * the language, and impossible to judge from the shelf.
     */
    requireEnglishTitle?: boolean
    /**
     * Drop entries below this follower count. The single most effective
     * quality signal measured: series worth reading sit at 40,000-200,000
     * followers, while shelf filler sits at 10-60.
     */
    minFollows?: number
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

export function parseSearchList(
    items: CKSearchItem[],
    options: ListFilterOptions,
    query?: string
): PartialSourceManga[] {
    const results: PartialSourceManga[] = []
    const seen = new Set<string>()

    for (const item of items) {
        if (!item?.hid || !item?.title) continue
        if (seen.has(item.hid)) continue
        if (!passesFilters(item, options)) continue

        const cover = coverUrl(item.md_covers?.[0]?.b2key)
        if (options.requireCover && !cover) continue
        if (options.requireEnglishTitle && !hasEnglishTitle(item.md_titles)) continue
        if (options.minFollows && (item.user_follow_count ?? 0) < options.minFollows) continue

        seen.add(item.hid)

        const chapters = Number(item.last_chapter ?? 0)
        const rating = item.bayesian_rating ?? item.rating

        const parts: string[] = []
        if (chapters > 0) parts.push(`${chapters} ch`)
        if (rating) {
            parts.push(`★ ${Number(rating).toFixed(1)}`)
        } else if (item.user_follow_count) {
            // The group endpoint carries followers but no rating, so show the
            // signal that exists rather than an empty subtitle.
            const follows = item.user_follow_count
            parts.push(follows >= 1000 ? `${Math.round(follows / 1000)}k followers` : `${follows} followers`)
        }

        const displayTitle = options.preferEnglishTitles === false
            ? item.title
            : titleForQuery(query, item.title, item.md_titles)

        results.push(App.createPartialSourceManga({
            mangaId: item.hid,
            title: displayTitle,
            image: cover,
            subtitle: parts.join('  ·  ')
        }))
    }

    return results
}

export function parseComicDetails(
    response: CKComicResponse,
    showAltTitles: boolean,
    coverage: GroupCoverage[] = [],
    preferEnglishTitles = true
): SourceManga {
    const comic = response.comic

    const primary = preferEnglishTitles
        ? bestEnglishTitle(comic.title, comic.md_titles)
        : comic.title

    const titles: string[] = [primary]
    if (primary !== comic.title) titles.push(comic.title)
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
export interface GroupCoverage {
    name: string
    /** Distinct chapter numbers this group has released. */
    chapters: number
    /** Share of the series this group covers, 0-1. */
    share: number
    /** Highest chapter number this group has reached. */
    reach: number
    /** Consecutive chapters ending at this group's newest release. */
    tailRun: number
    /** How far short of the series' latest chapter this group stops. */
    shortBy: number
    /**
     * Days between this group's newest upload and the series' newest upload.
     *
     * Chapter numbers are not comparable across groups - one that merges two
     * chapters into one covers the same story with a lower number and looks
     * "behind" when it is not. Upload recency is comparable, and it is also
     * how an abandoned series shows up: a group that dropped a title stops
     * uploading long before the series does.
     */
    daysBehind: number
}

/**
 * Ranks scanlation groups by how much of the series each actually covers.
 *
 * This is what prevents the worst reading experience: pinning a group that
 * only has 190 of 209 chapters means the last 19 silently come from someone
 * else, who renames characters and abilities. Coverage is computed from the
 * official chapter list that has already been fetched, so it costs nothing.
 */
export function analyzeGroups(items: CKChapterItem[], language: string): GroupCoverage[] {
    const perGroup = new Map<string, Set<number>>()
    const lastUpload = new Map<string, number>()
    const allChapters = new Set<number>()
    let seriesNewest = 0

    /**
     * ComicK files the same scanlator under several group records over time -
     * "Asura" and "asurascans" are one team. Counted apart they look like two
     * partial groups; merged they are one complete one. On Omniscient Reader
     * that is the difference between a 282-chapter run and a 313-chapter one.
     */
    const canonical = new Map<string, string>()
    const resolveAlias = (name: string): string => {
        const cached = canonical.get(name)
        if (cached) return cached
        for (const existing of perGroup.keys()) {
            if (groupsMatch(existing, name)) {
                canonical.set(name, existing)
                return existing
            }
        }
        canonical.set(name, name)
        return name
    }

    for (const item of items) {
        if (item.lang && item.lang !== language) continue
        const num = Number(item.chap ?? NaN)
        if (isNaN(num)) continue
        allChapters.add(num)

        const names = [
            item.md_chapters_groups?.[0]?.md_groups?.title,
            ...(Array.isArray(item.group_name) ? item.group_name : [])
        ].filter((n): n is string => !!n)

        const stamp = Date.parse(item.publish_at ?? item.created_at ?? '')
        if (!isNaN(stamp)) seriesNewest = Math.max(seriesNewest, stamp)

        for (const name of names) {
            const identity = resolveAlias(name)
            const set = perGroup.get(identity) ?? new Set<number>()
            set.add(num)
            perGroup.set(identity, set)
            if (!isNaN(stamp)) {
                lastUpload.set(identity, Math.max(lastUpload.get(identity) ?? 0, stamp))
            }
        }
    }

    const ordered = [...allChapters].sort((a, b) => a - b)
    const total = ordered.length || 1
    const latest = ordered[ordered.length - 1] ?? 0
    const position = new Map<number, number>()
    ordered.forEach((n, i) => position.set(n, i))

    return [...perGroup.entries()]
        .map(([name, set]) => {
            const slots = [...set].map(n => position.get(n) ?? -1).filter(i => i >= 0).sort((a, b) => a - b)

            // Consecutive chapters ending at this group's newest release -
            // i.e. how far you can read before being handed to another group.
            let tailRun = slots.length > 0 ? 1 : 0
            for (let i = slots.length - 1; i > 0; i--) {
                if (slots[i]! - slots[i - 1]! === 1) tailRun++
                else break
            }

            const reach = set.size > 0 ? Math.max(...set) : 0

            const newest = lastUpload.get(name) ?? 0
            const daysBehind = newest > 0 && seriesNewest > 0
                ? Math.max(0, (seriesNewest - newest) / 86400000)
                : Infinity

            return {
                name,
                chapters: set.size,
                share: set.size / total,
                reach,
                tailRun,
                shortBy: Math.max(0, latest - reach),
                daysBehind
            }
        })
        .sort((a, b) => b.tailRun - a.tailRun)
}

/**
 * Orders groups so the reader gets the longest uninterrupted run.
 *
 * Ranked by unbroken tail run, NOT by coverage percentage. Measured on
 * Omniscient Reader: the Official release covers 98.1% of chapters but its
 * longest unbroken run is 26, while asurascans covers 94.6% with a run of
 * 282. Higher coverage, far worse read - scattered gaps hand you to another
 * group who renames the characters. Reach breaks ties, because a group that
 * stops 70 chapters short guarantees a switch later no matter how neat its
 * back catalogue is.
 */
/**
 * A group whose newest upload is within this many days of the series' newest
 * counts as caught up, whatever its chapter numbering says.
 */
const RECENCY_TOLERANCE_DAYS = 30

export function rankGroups(
    coverage: GroupCoverage[],
    preferredGroups: string[],
    preferOwnGroups: boolean,
    tieBand = 0.9
): string[] {
    if (coverage.length === 0) return preferredGroups

    const preferenceIndex = (name: string): number => {
        for (let i = 0; i < preferredGroups.length; i++) {
            if (groupsMatch(name, preferredGroups[i])) return i
        }
        return Number.MAX_SAFE_INTEGER
    }

    if (preferOwnGroups) {
        const mine = coverage.filter(c => preferenceIndex(c.name) !== Number.MAX_SAFE_INTEGER)
        const rest = coverage.filter(c => preferenceIndex(c.name) === Number.MAX_SAFE_INTEGER)
        mine.sort((a, b) => preferenceIndex(a.name) - preferenceIndex(b.name))
        return [...mine, ...rest].map(c => c.name)
    }

    // Reach gates before run length. A group with a 31-chapter run that stops
    // 90 chapters short of the latest release is useless for someone reading
    // to the front; a 24-chapter run that reaches the end is not. Measured on
    // Solo Leveling, where ranking by run alone promoted a group covering 18%.
    //
    // "Caught up" is judged on chapter number OR upload recency, because the
    // two disagree legitimately: a group that merges chapters reaches the same
    // point in the story with a lower number. Recency settles it - if their
    // newest upload lands alongside the series' newest, they are current.
    const furthest = Math.min(...coverage.map(c => c.shortBy))
    const reachTolerance = Math.max(1, furthest + 1)

    const isCurrent = (c: GroupCoverage): boolean =>
        c.shortBy <= reachTolerance || c.daysBehind <= RECENCY_TOLERANCE_DAYS

    const current = coverage.filter(isCurrent)
    const behind = coverage.filter(c => !isCurrent(c))

    const bestRun = current.length > 0
        ? Math.max(...current.map(c => c.tailRun))
        : Math.max(...coverage.map(c => c.tailRun))

    const byQuality = (a: GroupCoverage, b: GroupCoverage): number => {
        // Among groups that all give a comparably long uninterrupted read,
        // the reader's own preference decides.
        const aTop = a.tailRun >= bestRun * tieBand
        const bTop = b.tailRun >= bestRun * tieBand
        if (aTop !== bTop) return aTop ? -1 : 1
        if (aTop && bTop) {
            const pa = preferenceIndex(a.name)
            const pb = preferenceIndex(b.name)
            if (pa !== pb) return pa - pb
        }
        return b.tailRun - a.tailRun || a.shortBy - b.shortBy
    }

    current.sort(byQuality)
    behind.sort((a, b) => b.tailRun - a.tailRun || a.shortBy - b.shortBy)

    return [...current, ...behind].map(c => c.name)
}

export function parseOfficialChapters(
    items: CKChapterItem[],
    language: string,
    preferredGroups: string[] = [],
    showAllVersions = false
): Chapter[] {
    const chapters: Chapter[] = []
    const seen = new Set<string>()
    let sortingIndex = 0

    // Rank a release by how far up the preferred-group list its group sits.
    const rank = (item: CKChapterItem): number => {
        if (preferredGroups.length === 0) return 0
        const names = [
            item.md_chapters_groups?.[0]?.md_groups?.title,
            ...(Array.isArray(item.group_name) ? item.group_name : [])
        ].filter(Boolean) as string[]

        for (let i = 0; i < preferredGroups.length; i++) {
            if (names.some(n => groupsMatch(n, preferredGroups[i]))) return i
        }
        return preferredGroups.length + 1
    }

    // Choose the best release per chapter number WITHOUT reordering the list:
    // sorting globally by group would scramble chapter order. Ties keep the
    // earlier (newer) entry, matching ComicK's own ordering.
    const bestPerChapter = new Map<string, CKChapterItem>()
    const bestRank = new Map<string, number>()

    const keyOf = (item: CKChapterItem): string => {
        const n = Number(item.chap ?? 0)
        return isNaN(n) ? `raw:${item.chap ?? item.hid}` : `ch:${n}`
    }

    for (const item of items) {
        if (!item?.hid) continue
        if (item.lang && item.lang !== language) continue

        const key = keyOf(item)
        const r = rank(item)
        if (!bestPerChapter.has(key) || r < (bestRank.get(key) ?? Infinity)) {
            bestPerChapter.set(key, item)
            bestRank.set(key, r)
        }
    }

    if (showAllVersions) {
        // Every scanlation listed separately so the reader picks. Chapter ids
        // already carry the group, so each row is independently addressable.
        const rows: Chapter[] = []
        let index = 0

        for (const item of items) {
            if (!item?.hid) continue
            if (item.lang && item.lang !== language) continue

            const chapNum = Number(item.chap ?? 0)
            const volume = Number(item.vol ?? 0)
            const groupTitle = item.md_chapters_groups?.[0]?.md_groups?.title
            const group = groupTitle
                ?? (Array.isArray(item.group_name) ? item.group_name.filter(Boolean).join(', ') : '')

            const published = item.publish_at ?? item.created_at
            const parsed = published ? new Date(published) : undefined
            const time = parsed && !isNaN(parsed.getTime()) ? parsed : new Date()

            rows.push(App.createChapter({
                id: encodeChapterId(item.chap ?? String(chapNum), item.lang || language, group),
                name: item.title?.trim() ? item.title.trim() : '',
                chapNum: isNaN(chapNum) ? 0 : chapNum,
                volume: isNaN(volume) ? 0 : volume,
                langCode: item.lang || language,
                group,
                time,
                sortingIndex: index--
            }))
        }

        return rows.map(chapter => {
            chapter.sortingIndex += rows.length
            return App.createChapter(chapter)
        })
    }

    for (const item of items) {
        if (!item?.hid) continue
        if (item.lang && item.lang !== language) continue

        // Deliberately keyed on chapter number ALONE, not volume+chapter.
        // The same chapter is filed under several different volume values
        // (Solo Leveling ch.200 appears 7 times), so including volume in the
        // key lets every duplicate through and inflates the list.
        const identifier = keyOf(item)
        if (seen.has(identifier)) continue
        seen.add(identifier)

        // Emit the best release for this chapter, in this chapter's position.
        const chosen = bestPerChapter.get(identifier) ?? item
        const chapNum = Number(chosen.chap ?? 0)
        const volume = Number(chosen.vol ?? 0)

        // Prefer the richer md_chapters_groups title, falling back to group_name.
        const groupTitle = chosen.md_chapters_groups?.[0]?.md_groups?.title
        const group = groupTitle
            ?? (Array.isArray(chosen.group_name) ? chosen.group_name.filter(Boolean).join(', ') : '')

        const published = chosen.publish_at ?? chosen.created_at
        const parsed = published ? new Date(published) : undefined
        const time = parsed && !isNaN(parsed.getTime()) ? parsed : new Date()

        chapters.push(App.createChapter({
            id: encodeChapterId(chosen.chap ?? String(chapNum), chosen.lang || language, group),
            name: chosen.title?.trim() ? chosen.title.trim() : '',
            chapNum: isNaN(chapNum) ? 0 : chapNum,
            volume: isNaN(volume) ? 0 : volume,
            langCode: chosen.lang || language,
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
