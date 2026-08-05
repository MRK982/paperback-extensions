import { SourceStateManager } from '@paperback/types'
import {
    CK_CONTENT_RATINGS,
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

export async function getShowAltTitles(stateManager: SourceStateManager): Promise<boolean> {
    return (await stateManager.retrieve('show_alt_titles') as boolean) ?? true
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

/**
 * Official slug + title, remembered when details are loaded so that the
 * first chapter read does not have to re-fetch the same series document.
 */
export async function getCachedIdentity(stateManager: SourceStateManager, mangaId: string): Promise<{ slug?: string, title?: string } | undefined> {
    const map = (await stateManager.retrieve('identity_map') as Record<string, { slug?: string, title?: string }>) ?? {}
    return map[mangaId]
}

export async function cacheIdentity(stateManager: SourceStateManager, mangaId: string, slug?: string, title?: string): Promise<void> {
    if (!slug && !title) return
    const map = (await stateManager.retrieve('identity_map') as Record<string, { slug?: string, title?: string }>) ?? {}
    map[mangaId] = { slug, title }
    await stateManager.store('identity_map', map)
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
                        App.createDUISelect({
                            id: 'content_ratings',
                            label: 'Content rating',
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
