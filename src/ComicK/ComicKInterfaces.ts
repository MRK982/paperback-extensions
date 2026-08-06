/* Shapes verified against live responses from api.comick.dev (official)
 * and the mirror used for page images. Fields the source does not read
 * are omitted even where they exist. */

/* ------------------------------------------------------------------ *
 * Official ComicK - api.comick.dev
 * ------------------------------------------------------------------ */

export interface CKCover {
    b2key?: string
    w?: number
    h?: number
}

export interface CKTitle {
    title: string
    lang?: string
    is_default?: boolean
}

/** Row shape from /v1.0/search */
export interface CKSearchItem {
    hid: string
    slug: string
    title: string
    desc?: string
    status?: number
    last_chapter?: number | null
    translation_completed?: boolean
    content_rating?: string
    demographic?: number | null
    country?: string
    year?: number | null
    rating?: string | null
    bayesian_rating?: string | null
    user_follow_count?: number
    uploaded_at?: string | null
    genres?: number[]
    md_covers?: CKCover[]
    md_titles?: CKTitle[]
}

export interface CKRecommendation {
    up?: number
    down?: number
    total?: number
    relates?: {
        hid: string
        slug: string
        title: string
        country?: string
        content_rating?: string
        bayesian_rating?: string | null
        user_follow_count?: number
        md_covers?: CKCover[]
    }
}

export interface CKRelate {
    relate_to?: {
        hid?: string
        slug: string
        title: string
        md_covers?: CKCover[]
    }
}

/** /comic/{hid} */
export interface CKComicResponse {
    comic: {
        hid: string
        slug: string
        title: string
        country?: string
        status: number
        translation_completed?: boolean
        last_chapter?: number | null
        chapter_count?: number | null
        year?: number | null
        desc?: string
        content_rating?: string
        demographic?: number | null
        bayesian_rating?: string | null
        rating_count?: number
        user_follow_count?: number
        md_titles?: CKTitle[]
        md_covers?: CKCover[]
        md_comic_md_genres?: { md_genres?: { name?: string, slug?: string, group?: string } }[]
        recommendations?: CKRecommendation[]
        relate_from?: CKRelate[]
    }
    authors?: { name: string, slug?: string }[]
    artists?: { name: string, slug?: string }[]
    demographic?: string | null
    langList?: string[]
}

/** Row from /comic/{hid}/chapters - the authoritative chapter list. */
export interface CKChapterItem {
    hid: string
    chap: string | null
    title: string | null
    vol: string | null
    lang: string
    publish_at?: string | null
    created_at?: string | null
    group_name?: string[] | null
    md_chapters_groups?: { md_groups?: { title?: string, slug?: string } }[]
}

export interface CKChapterList {
    chapters?: CKChapterItem[]
    total?: number
    limit?: number
}

/** /v1.0/search?type=group - resolves a scanlator name to its slug. */
export interface CKGroupSearchItem {
    title: string
    slug: string
    chapter_count?: number
    sml?: number
}

/** /group/{slug} - a scanlator's catalogue. Carries no md_titles. */
export interface CKGroupResponse {
    comics?: {
        title: string
        slug: string
        country?: string
        last_chapter?: number | null
        user_follow_count?: number
        status?: number
        uploaded_at?: string | null
        md_covers?: CKCover[]
    }[]
    group?: { title?: string, slug?: string }
    total?: number
}

/** Static taxonomy shipped in external/genres.json, built from /genre/ */
export interface CKGenre {
    slug: string
    name: string
    group: string
    count: number
}

/* ------------------------------------------------------------------ *
 * Mirror - page images only
 * ------------------------------------------------------------------ */

export interface MirrorChapter {
    hid: string
    chap: string | null
    title: string | null
    vol: string | null
    lang: string
    publish_at?: string | null
    created_at?: string | null
    group_name?: string[] | string | null
}

export interface MirrorChapterList {
    data?: MirrorChapter[]
    pagination?: {
        current_page?: number
        per_page?: number
        last_page?: number
        total?: number
    }
}

export interface MirrorSearchItem {
    slug: string
    title: string
    default_thumbnail?: string
}

export interface MirrorSearchResponse {
    data?: MirrorSearchItem[]
}

/** Embedded in the mirror's reader page as <script id="sv-data"> */
export interface MirrorPageList {
    chapter?: {
        images?: { url: string, w?: number, h?: number }[]
    }
}

/* ------------------------------------------------------------------ *
 * MangaDex provider
 * ------------------------------------------------------------------ */

export interface MDMangaList {
    data?: {
        id: string
        attributes?: {
            title?: Record<string, string>
            altTitles?: Record<string, string>[]
        }
    }[]
}

export interface MDChapterList {
    data?: {
        id: string
        attributes?: {
            chapter?: string | null
            translatedLanguage?: string
            pages?: number
        }
        relationships?: { type: string, attributes?: { name?: string } }[]
    }[]
}

export interface MDAtHome {
    baseUrl?: string
    chapter?: {
        hash?: string
        data?: string[]
        dataSaver?: string[]
    }
}

/* ------------------------------------------------------------------ *
 * Asura Scans - first-party API, first-party CDN
 * ------------------------------------------------------------------ */

export interface AsuraSeriesItem {
    id: number
    slug: string
    title: string
    alt_titles?: string[]
}

export interface AsuraSeriesList {
    data?: AsuraSeriesItem[]
}

export interface AsuraChapterDetail {
    data?: {
        chapter?: {
            number?: number
            pages?: { url: string, width?: number, height?: number }[]
        }
    }
}

/* ------------------------------------------------------------------ *
 * Flame Comics - Next.js, data embedded as __NEXT_DATA__
 * ------------------------------------------------------------------ */

/** /api/series returns the whole catalogue in one response. */
export interface FlameSeriesItem {
    id: number
    label: string
    status?: string
    chapter_count?: string
}

export interface FlameChapterRow {
    chapter_id: number
    series_id: number
    /** Zero-padded decimal, e.g. "497.00". */
    chapter: string
    token: string
}

/** Image entries are keyed by their index as a string, not an array. */
export interface FlameImage {
    name: string
    width?: number
    height?: number
}

export interface FlameNextData {
    props?: {
        pageProps?: {
            chapters?: FlameChapterRow[]
            chapter?: {
                series_id?: number
                token?: string
                chapter?: string
                images?: Record<string, FlameImage>
            }
        }
    }
}

/** Which provider a series is pinned to, and its key on that provider. */
export interface ProviderBinding {
    p: string
    k: string
}

/* ------------------------------------------------------------------ *
 * Paging
 * ------------------------------------------------------------------ */

export interface RequestMetadata {
    page?: number
    collected?: string[]
}
