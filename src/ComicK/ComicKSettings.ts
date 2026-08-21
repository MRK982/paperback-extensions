import { SourceStateManager } from '@paperback/types'
import { ProviderBinding } from './ComicKInterfaces'
import { PROVIDERS } from './ComicKProviders'
import {
    CK_CONTENT_RATINGS,
    CK_COUNTRIES,
    CK_MIRRORS,
    CK_SORTS
} from './ComicKHelper'

/* ------------------------------------------------------------------ *
 * Getters
 * ------------------------------------------------------------------ */

/** Global chapter floor. Applied as `minimum=` on every search and shelf. */
export async function getMinChapters(stateManager: SourceStateManager): Promise<number> {
    const value = await stateManager.retrieve('min_chapters')
    const parsed = Number(value)
    return isNaN(parsed) || parsed < 0 ? 0 : Math.floor(parsed)
}

/**
 * Hide series still marked Ongoing whose newest chapter is older than N
 * months - abandoned scanlations. 0 disables the check.
 */
export async function getStaleMonths(stateManager: SourceStateManager): Promise<number> {
    const value = await stateManager.retrieve('stale_months')
    const parsed = Number(value)
    return isNaN(parsed) || parsed < 0 ? 0 : Math.floor(parsed)
}

export async function getLanguage(stateManager: SourceStateManager): Promise<string> {
    return (await stateManager.retrieve('language') as string) ?? 'en'
}

export async function getContentRatings(stateManager: SourceStateManager): Promise<string[]> {
    const value = await stateManager.retrieve('content_ratings') as string[] | undefined
    return value && value.length > 0 ? value : ['safe', 'suggestive']
}

/**
 * Search ignores the Discover content-rating filter by default.
 *
 * Those ratings exist to keep the home page clean, but applying them to
 * search makes whole tags dead: selecting Erotica returns 0 of 1 results and
 * Hentai 0 of 4, because safe+suggestive excludes them before the tag is
 * even considered. Browsing and looking something up are different acts.
 */
export async function getSearchAllRatings(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('search_all_ratings') as boolean) ?? true
}

export async function getDefaultSort(stateManager: SourceStateManager): Promise<string> {
    return (await stateManager.retrieve('default_sort') as string) ?? 'user_follow_count'
}

export async function getMirror(stateManager: SourceStateManager): Promise<string> {
    return (await stateManager.retrieve('mirror') as string) ?? CK_MIRRORS[0] as string
}

/** Comma-separated series slugs used to seed the "More Like What You Like" shelf. */
export async function getSeeds(stateManager: SourceStateManager): Promise<string[]> {
    const raw = (await stateManager.retrieve('rec_seeds') as string) ?? ''
    return raw
        .split(',')
        .map(s => s.trim())
        .filter(s => s.length > 0)
        .slice(0, 5)
}

/**
 * Prefer the recognisable English name over ComicK's default title, which is
 * often a romanisation or a stale fan translation.
 */
export async function getPreferEnglishTitles(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('prefer_english_titles') as boolean) ?? true
}

/**
 * Hide entries with no English title on record - romanisations like
 * "Geu Angnyeo reul Josimhaseyo!" that cannot be judged from a shelf.
 */
export async function getRequireEnglishTitle(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('require_english_title') as boolean) ?? true
}

/**
 * Follower floor. The strongest quality signal in the data: series worth
 * reading sit at 40,000-200,000 followers, shelf filler at 10-60.
 */
export async function getMinFollows(stateManager: SourceStateManager): Promise<number> {
    const value = await stateManager.retrieve('min_follows')
    const parsed = Number(value)
    return isNaN(parsed) || parsed < 0 ? 1000 : Math.floor(parsed)
}

/**
 * MangaDex originals run 3-4 MB per image - a 24-image chapter is ~77 MB and
 * times out on mobile. The compressed variant is ~8 MB for the same chapter.
 */
export async function getDataSaver(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('data_saver') as boolean) ?? true
}

export async function getShowAltTitles(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('show_alt_titles') as boolean) ?? true
}

/**
 * Origin behind the dedicated Discover shelf. kr = manhwa, which is where
 * the Asura / Flame / Leviatan releases live.
 */
export async function getPreferredOrigin(stateManager: SourceStateManager): Promise<string> {
    return (await stateManager.retrieve('preferred_origin') as string) ?? 'kr'
}

/**
 * When several scanlation groups released the same chapter, these win, in
 * order. Defaults to the groups that actually supply most English manhwa -
 * measured against ComicK's own chapter credits.
 */
/**
 * Off (default): the group covering the most of a series wins, and your
 * preferred groups only break near-ties. On: your groups always win, even
 * when they are missing chapters that others have.
 */
export async function getPreferOwnGroups(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('prefer_own_groups') as boolean) ?? false
}

/** Cached per-series group coverage, written when the chapter list loads. */
export async function getCoverage(stateManager: SourceStateManager, mangaId: string): Promise<{ name: string, chapters: number, share: number }[]> {
    return (await stateManager.retrieve('coverage_' + mangaId) as { name: string, chapters: number, share: number }[]) ?? []
}

/**
 * On: every scanlation of every chapter is listed separately so you can pick
 * per chapter. Off (default): one curated entry per chapter.
 */
/**
 * Genres kept off the Discover shelves. Ecchi is a genre tag, not a content
 * rating, so safe/suggestive never excluded it - 22,677 series carry it.
 * Search is deliberately unaffected: hiding it from browsing is not the same
 * as making it unfindable.
 */
export async function getHiddenGenres(stateManager: SourceStateManager): Promise<string[]> {
    const raw = (await stateManager.retrieve('hidden_genres') as string) ?? 'ecchi'
    return raw.split(',').map(g => g.trim().toLowerCase()).filter(g => g.length > 0)
}

/**
 * Genres excluded everywhere - Discover AND search - rather than merely kept
 * off the front page. Slugs come from ComicK's own taxonomy, so this is a
 * plain exclusion list the reader can edit, not a fixed policy.
 */
export async function getBlockedGenres(stateManager: SourceStateManager): Promise<string[]> {
    const raw = (await stateManager.retrieve('blocked_genres') as string)
        ?? 'yaoi, boys-love, shounen-ai, yuri, girls-love, shoujo-ai'
    return raw.split(',').map(g => g.trim().toLowerCase()).filter(g => g.length > 0)
}

/** Drop shelf entries that have no cover art. */
export async function getRequireCover(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('require_cover') as boolean) ?? true
}

export async function getShowAllVersions(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('show_all_versions') as boolean) ?? false
}

export async function getPreferredGroups(stateManager: SourceStateManager): Promise<string[]> {
    const raw = (await stateManager.retrieve('preferred_groups') as string)
        ?? 'asurascans, flamecomics, Flame Scans, leviatanscans, Lagoonscans'
    return raw.split(',').map(s => s.trim()).filter(s => s.length > 0)
}

/* ------------------------------------------------------------------ *
 * Cached mirror slug resolution (official slug -> mirror slug)
 * ------------------------------------------------------------------ */

export async function getCachedMirrorSlug(stateManager: SourceStateManager, mangaId: string): Promise<string | undefined> {
    const map = (await stateManager.retrieve('mirror_slug_map') as Record<string, string>) ?? {}
    return map[mangaId]
}

export async function cacheMirrorSlug(stateManager: SourceStateManager, mangaId: string, slug: string): Promise<void> {
    const map = (await stateManager.retrieve('mirror_slug_map') as Record<string, string>) ?? {}
    map[mangaId] = slug
    await stateManager.store('mirror_slug_map', map)
}

/* ------------------------------------------------------------------ *
 * Image providers
 * ------------------------------------------------------------------ */

export async function getPreferredProvider(stateManager: SourceStateManager): Promise<string> {
    return (await stateManager.retrieve('preferred_provider') as string) ?? 'asura'
}

/** When on, a series keeps the provider it first resolved to. Default on. */
export async function getLockProvider(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('lock_provider') as boolean) ?? true
}

/** Only consulted when the pinned provider fails. Default off. */
export async function getAllowFailover(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('allow_failover') as boolean) ?? false
}

export async function getBinding(stateManager: SourceStateManager, mangaId: string): Promise<ProviderBinding | undefined> {
    const map = (await stateManager.retrieve('provider_bindings') as Record<string, ProviderBinding>) ?? {}
    return map[mangaId]
}

export async function setBinding(stateManager: SourceStateManager, mangaId: string, binding: ProviderBinding): Promise<void> {
    const map = (await stateManager.retrieve('provider_bindings') as Record<string, ProviderBinding>) ?? {}
    map[mangaId] = binding
    await stateManager.store('provider_bindings', map)
}

/**
 * Official slug + title, remembered when details are loaded so that the
 * first chapter read does not have to re-fetch the same series document.
 */
export interface SeriesIdentity {
    slug?: string
    title?: string
    hid?: string
    /**
     * ComicK's English aliases. Scanlators label a series by whichever
     * variant they publish under - "The Novel's Extra (Remake)" on Flame
     * where ComicK's primary title is "The Novel's Extra" - and ComicK's own
     * alias list usually contains that exact string. Matching against every
     * English name a series is known by is what makes strict comparison
     * safe to keep strict.
     */
    aliases?: string[]
    /** Cover URL, so a series ComicK will not describe still shows one. */
    cover?: string
}

export async function getCachedIdentity(stateManager: SourceStateManager, mangaId: string): Promise<SeriesIdentity | undefined> {
    const map = (await stateManager.retrieve('identity_map') as Record<string, SeriesIdentity>) ?? {}
    return map[mangaId]
}

export async function cacheIdentity(
    stateManager: SourceStateManager,
    mangaId: string,
    slug?: string,
    title?: string,
    hid?: string,
    aliases?: string[],
    cover?: string
): Promise<void> {
    if (!slug && !title && !hid) return
    const map = (await stateManager.retrieve('identity_map') as Record<string, SeriesIdentity>) ?? {}
    const previous = map[mangaId] ?? {}
    map[mangaId] = {
        ...previous,
        // Never replace a known value with nothing: listings carry the title
        // and cover, the series document carries the aliases, and whichever
        // ran last must not erase what the other learned.
        slug: slug ?? previous.slug,
        title: title ?? previous.title,
        hid: hid ?? previous.hid,
        aliases: aliases && aliases.length > 0 ? aliases : previous.aliases,
        cover: cover ?? previous.cover
    }
    await stateManager.store('identity_map', map)
}

/**
 * Records what a listing already knows about each series it returned.
 * ComicK's search carries titles and covers for series its own detail
 * endpoint refuses to describe, so capturing them here is what lets those
 * titles open at all.
 */
export async function cacheListingIdentities(
    stateManager: SourceStateManager,
    items: { hid?: string, slug?: string, title?: string, md_covers?: { b2key?: string }[], md_titles?: { title: string, lang?: string }[] }[],
    coverOf: (b2key: string | undefined) => string
): Promise<void> {
    const map = (await stateManager.retrieve('identity_map') as Record<string, SeriesIdentity>) ?? {}
    let changed = false

    for (const item of items) {
        if (!item?.hid || !item.title) continue
        const previous = map[item.hid]
        if (previous?.title && previous.cover) continue
        map[item.hid] = {
            ...previous,
            slug: item.slug ?? previous?.slug,
            title: item.title,
            hid: item.hid,
            aliases: englishNames(item).length > 0 ? englishNames(item) : previous?.aliases,
            cover: coverOf(item.md_covers?.[0]?.b2key) || previous?.cover
        }
        changed = true
    }

    if (changed) await stateManager.store('identity_map', map)
}

/** English names ComicK knows a series by, primary title first, deduplicated. */
export function englishNames(comic: { title?: string, md_titles?: { title: string, lang?: string }[] } | undefined): string[] {
    const seen = new Set<string>()
    const out: string[] = []
    const push = (t: string | undefined | null): void => {
        const clean = (t ?? '').trim()
        if (!clean || seen.has(clean.toLowerCase())) return
        seen.add(clean.toLowerCase())
        out.push(clean)
    }
    push(comic?.title)
    for (const t of comic?.md_titles ?? []) {
        if (t?.lang === 'en' || t?.lang === 'en-us') push(t.title)
    }
    return out
}

/* ------------------------------------------------------------------ *
 * Option tables
 * ------------------------------------------------------------------ */

const LANGUAGES: Record<string, string> = {
    en: 'English',
    es: 'Spanish',
    'es-la': 'Spanish (LATAM)',
    'pt-br': 'Portuguese (BR)',
    pt: 'Portuguese',
    fr: 'French',
    de: 'German',
    it: 'Italian',
    ru: 'Russian',
    pl: 'Polish',
    tr: 'Turkish',
    id: 'Indonesian',
    vi: 'Vietnamese',
    th: 'Thai',
    ar: 'Arabic',
    ko: 'Korean',
    ja: 'Japanese',
    zh: 'Chinese',
    'zh-hk': 'Chinese (HK)'
}

/* ------------------------------------------------------------------ *
 * Settings UI
 * ------------------------------------------------------------------ */

export function sourceSettings(stateManager: SourceStateManager) {
    return App.createDUINavigationButton({
        id: 'comick_settings',
        label: 'Source Settings',
        form: App.createDUIForm({
            sections: async () => [

                App.createDUISection({
                    id: 'length',
                    header: 'Series Length',
                    footer: 'Applies to search and every Discover shelf. Set 100 and series shorter than 100 chapters stop appearing anywhere. 0 disables it.',
                    isHidden: false,
                    rows: async () => [
                        App.createDUIStepper({
                            id: 'min_chapters',
                            label: 'Minimum chapters',
                            min: 0,
                            max: 1000,
                            step: 10,
                            value: App.createDUIBinding({
                                get: async () => getMinChapters(stateManager),
                                set: async (newValue) => { await stateManager.store('min_chapters', newValue) }
                            })
                        })
                    ]
                }),

                App.createDUISection({
                    id: 'stale',
                    header: 'Abandoned Series',
                    footer: 'Hides series still marked Ongoing whose newest chapter is older than this many months - dead scanlations. 0 disables it.',
                    isHidden: false,
                    rows: async () => [
                        App.createDUIStepper({
                            id: 'stale_months',
                            label: 'Hide ongoing, untouched for (months)',
                            min: 0,
                            max: 60,
                            step: 1,
                            value: App.createDUIBinding({
                                get: async () => getStaleMonths(stateManager),
                                set: async (newValue) => { await stateManager.store('stale_months', newValue) }
                            })
                        })
                    ]
                }),

                App.createDUISection({
                    id: 'content',
                    header: 'Content',
                    isHidden: false,
                    rows: async () => [
                        App.createDUISwitch({
                            id: 'search_all_ratings',
                            label: 'Search ignores content rating',
                            value: App.createDUIBinding({
                                get: async () => getSearchAllRatings(stateManager),
                                set: async (newValue) => { await stateManager.store('search_all_ratings', newValue) }
                            })
                        }),

                        App.createDUISelect({
                            id: 'content_ratings',
                            label: 'Content rating (Discover)',
                            options: Object.keys(CK_CONTENT_RATINGS),
                            labelResolver: async (option) => CK_CONTENT_RATINGS[option] ?? option,
                            value: App.createDUIBinding({
                                get: async () => getContentRatings(stateManager),
                                set: async (newValue) => { await stateManager.store('content_ratings', newValue) }
                            }),
                            allowsMultiselect: true
                        }),

                        App.createDUISelect({
                            id: 'default_sort',
                            label: 'Default search order',
                            options: Object.keys(CK_SORTS),
                            labelResolver: async (option) => CK_SORTS[option] ?? option,
                            value: App.createDUIBinding({
                                get: async () => [await getDefaultSort(stateManager)],
                                set: async (newValue) => { await stateManager.store('default_sort', Array.isArray(newValue) ? newValue[0] : newValue) }
                            }),
                            allowsMultiselect: false
                        }),

                        App.createDUISelect({
                            id: 'language',
                            label: 'Chapter language',
                            options: Object.keys(LANGUAGES),
                            labelResolver: async (option) => LANGUAGES[option] ?? option,
                            value: App.createDUIBinding({
                                get: async () => [await getLanguage(stateManager)],
                                set: async (newValue) => { await stateManager.store('language', Array.isArray(newValue) ? newValue[0] : newValue) }
                            }),
                            allowsMultiselect: false
                        }),

                        App.createDUIStepper({
                            id: 'min_follows',
                            label: 'Minimum followers',
                            min: 0,
                            max: 100000,
                            step: 1000,
                            value: App.createDUIBinding({
                                get: async () => getMinFollows(stateManager),
                                set: async (newValue) => { await stateManager.store('min_follows', newValue) }
                            })
                        }),

                        App.createDUISwitch({
                            id: 'require_english_title',
                            label: 'English titles only',
                            value: App.createDUIBinding({
                                get: async () => getRequireEnglishTitle(stateManager),
                                set: async (newValue) => { await stateManager.store('require_english_title', newValue) }
                            })
                        }),

                        App.createDUISwitch({
                            id: 'prefer_english_titles',
                            label: 'Use English titles',
                            value: App.createDUIBinding({
                                get: async () => getPreferEnglishTitles(stateManager),
                                set: async (newValue) => { await stateManager.store('prefer_english_titles', newValue) }
                            })
                        }),

                        App.createDUISwitch({
                            id: 'show_alt_titles',
                            label: 'Include alternative titles',
                            value: App.createDUIBinding({
                                get: async () => getShowAltTitles(stateManager),
                                set: async (newValue) => { await stateManager.store('show_alt_titles', newValue) }
                            })
                        })
                    ]
                }),

                App.createDUISection({
                    id: 'taste',
                    header: 'Your Taste',
                    footer: 'Origin filters EVERY Discover shelf, not just one - set it to Manhwa and trending, latest and completed rows all stay manhwa. By default the group covering the MOST chapters of a series wins, so a read does not switch translator partway through; your preferred groups only break near-ties. Turn on "My groups beat coverage" to force your list even when it means gaps.',
                    isHidden: false,
                    rows: async () => [
                        App.createDUISelect({
                            id: 'preferred_origin',
                            label: 'Preferred origin',
                            options: ['kr', 'cn', 'jp', 'all'],
                            labelResolver: async (option) => option === 'all' ? 'Everything' : (CK_COUNTRIES[option] ?? option),
                            value: App.createDUIBinding({
                                get: async () => [await getPreferredOrigin(stateManager)],
                                set: async (newValue) => { await stateManager.store('preferred_origin', Array.isArray(newValue) ? newValue[0] : newValue) }
                            }),
                            allowsMultiselect: false
                        }),

                        App.createDUIInputField({
                            id: 'blocked_genres',
                            label: 'Never show (search too)',
                            value: App.createDUIBinding({
                                get: async () => (await stateManager.retrieve('blocked_genres') as string)
                                    ?? 'yaoi, boys-love, shounen-ai, yuri, girls-love, shoujo-ai',
                                set: async (newValue) => { await stateManager.store('blocked_genres', newValue) }
                            })
                        }),

                        App.createDUIInputField({
                            id: 'hidden_genres',
                            label: 'Hide from Discover',
                            value: App.createDUIBinding({
                                get: async () => (await stateManager.retrieve('hidden_genres') as string) ?? 'ecchi',
                                set: async (newValue) => { await stateManager.store('hidden_genres', newValue) }
                            })
                        }),

                        App.createDUISwitch({
                            id: 'data_saver',
                            label: 'Compressed images (faster)',
                            value: App.createDUIBinding({
                                get: async () => getDataSaver(stateManager),
                                set: async (newValue) => { await stateManager.store('data_saver', newValue) }
                            })
                        }),

                        App.createDUISwitch({
                            id: 'require_cover',
                            label: 'Hide entries without cover art',
                            value: App.createDUIBinding({
                                get: async () => getRequireCover(stateManager),
                                set: async (newValue) => { await stateManager.store('require_cover', newValue) }
                            })
                        }),

                        App.createDUISwitch({
                            id: 'show_all_versions',
                            label: 'List every scanlation separately',
                            value: App.createDUIBinding({
                                get: async () => getShowAllVersions(stateManager),
                                set: async (newValue) => { await stateManager.store('show_all_versions', newValue) }
                            })
                        }),

                        App.createDUISwitch({
                            id: 'prefer_own_groups',
                            label: 'My groups beat coverage',
                            value: App.createDUIBinding({
                                get: async () => getPreferOwnGroups(stateManager),
                                set: async (newValue) => { await stateManager.store('prefer_own_groups', newValue) }
                            })
                        }),

                        App.createDUIInputField({
                            id: 'preferred_groups',
                            label: 'Preferred groups',
                            value: App.createDUIBinding({
                                get: async () => (await stateManager.retrieve('preferred_groups') as string)
                                    ?? 'asurascans, flamecomics, Flame Scans, leviatanscans, Lagoonscans',
                                set: async (newValue) => { await stateManager.store('preferred_groups', newValue) }
                            })
                        })
                    ]
                }),

                App.createDUISection({
                    id: 'recommendations',
                    header: 'Recommendations',
                    footer: 'Comma-separated series slugs, up to 5. Take a slug from a series URL: comick.dev/comic/THIS-PART. The "More Like What You Like" shelf merges ComicK\'s community recommendations for each, ranked by vote score and filtered by your chapter minimum.',
                    isHidden: false,
                    rows: async () => [
                        App.createDUIInputField({
                            id: 'rec_seeds',
                            label: 'Seed series',
                            value: App.createDUIBinding({
                                get: async () => (await stateManager.retrieve('rec_seeds') as string) ?? '',
                                set: async (newValue) => { await stateManager.store('rec_seeds', newValue) }
                            })
                        })
                    ]
                }),

                App.createDUISection({
                    id: 'providers',
                    header: 'Image Sources',
                    footer: 'The catalogue, filters and chapter list always come from official ComicK, so changing source can never change which chapters exist - only where their images load from. With locking on, a series keeps whichever source it first resolved to, so a long read never switches translation or quality partway through.',
                    isHidden: false,
                    rows: async () => [
                        App.createDUISelect({
                            id: 'preferred_provider',
                            label: 'Preferred source',
                            options: PROVIDERS.map(p => p.id),
                            labelResolver: async (option) => PROVIDERS.find(p => p.id === option)?.name ?? option,
                            value: App.createDUIBinding({
                                get: async () => [await getPreferredProvider(stateManager)],
                                set: async (newValue) => { await stateManager.store('preferred_provider', Array.isArray(newValue) ? newValue[0] : newValue) }
                            }),
                            allowsMultiselect: false
                        }),

                        App.createDUISwitch({
                            id: 'lock_provider',
                            label: 'Lock source per series',
                            value: App.createDUIBinding({
                                get: async () => getLockProvider(stateManager),
                                set: async (newValue) => { await stateManager.store('lock_provider', newValue) }
                            })
                        }),

                        App.createDUISwitch({
                            id: 'allow_failover',
                            label: 'Fall back if locked source fails',
                            value: App.createDUIBinding({
                                get: async () => getAllowFailover(stateManager),
                                set: async (newValue) => { await stateManager.store('allow_failover', newValue) }
                            })
                        }),

                        App.createDUIButton({
                            id: 'clear_bindings',
                            label: 'Unpin all series',
                            onTap: async () => { await stateManager.store('provider_bindings', {}) }
                        })
                    ]
                }),

                App.createDUISection({
                    id: 'mirror',
                    header: 'Image Mirror',
                    footer: 'Official ComicK (comick.dev) supplies the catalogue, filters and recommendations, but no longer hosts chapter images. Page images are fetched from this mirror. Switch if one stops resolving.',
                    isHidden: false,
                    rows: async () => [
                        App.createDUISelect({
                            id: 'mirror',
                            label: 'Mirror',
                            options: CK_MIRRORS,
                            labelResolver: async (option) => option.replace('https://', ''),
                            value: App.createDUIBinding({
                                get: async () => [await getMirror(stateManager)],
                                set: async (newValue) => { await stateManager.store('mirror', Array.isArray(newValue) ? newValue[0] : newValue) }
                            }),
                            allowsMultiselect: false
                        }),

                        App.createDUIButton({
                            id: 'clear_slug_cache',
                            label: 'Clear mirror lookup cache',
                            onTap: async () => { await stateManager.store('mirror_slug_map', {}) }
                        })
                    ]
                })
            ]
        })
    })
}
