/**
 * Solara 全局常量与配置
 */

export const DEFAULT_RADAR_GENRES = [
    "热歌榜",
    "新歌榜",
    "飙升榜",
];

export const EXPLORE_RADAR_GENRES = [
    "热歌榜",
    "新歌榜",
    "飙升榜",
    "潮流风向榜",
    "原创榜",
    "网易云全球说唱榜",
    "美国Billboard榜",
];

export const SOURCE_OPTIONS = [
    { value: "netease", label: "网易云音乐" },
    { value: "kuwo", label: "酷我音乐" },
    { value: "tencent", label: "QQ音乐" },
    { value: "joox", label: "JOOX音乐" },
    { value: "bilibili", label: "哔哩哔哩" }
];

export const RADAR_PLAYLISTS = [
    { id: "3778678", name: "热歌榜", description: "网易云音乐官方热歌榜" },
    { id: "19723756", name: "飙升榜", description: "网易云音乐官方飙升榜" },
    { id: "3779629", name: "新歌榜", description: "网易云音乐官方新歌榜" },
    { id: "13372522766", name: "潮流风向榜", description: "网易云音乐官方潮流风向榜" },
    { id: "2884035", name: "原创榜", description: "网易云音乐官方原创榜" },
    { id: "14028249541", name: "网易云全球说唱榜", description: "网易云音乐全球说唱榜" },
    { id: "60198", name: "美国Billboard榜", description: "网易云音乐美国Billboard榜" }
];

export function normalizeSource(value) {
    const allowed = SOURCE_OPTIONS.map(option => option.value);
    return allowed.includes(value) ? value : SOURCE_OPTIONS[0].value;
}

export const QUALITY_OPTIONS = [
    { value: "128", label: "标准音质", description: "128 kbps" },
    { value: "192", label: "高品音质", description: "192 kbps" },
    { value: "320", label: "极高音质", description: "320 kbps" },
    { value: "999", label: "无损音质", description: "FLAC" }
];

export function normalizeQuality(value) {
    const match = QUALITY_OPTIONS.find(option => option.value === value);
    return match ? match.value : "320";
}

export const REMOTE_STORAGE_ENDPOINT = "/api/storage";

export const STORAGE_KEYS_TO_SYNC = new Set([
    "playlistSongs",
    "currentTrackIndex",
    "playMode",
    "playbackQuality",
    "playerVolume",
    "currentPlaylist",
    "currentList",
    "currentSong",
    "currentPlaybackTime",
    "favoriteSongs",
    "currentFavoriteIndex",
    "favoritePlayMode",
    "favoritePlaybackTime",
    "searchSource",
    "lastSearchState.v1",
    "radarSettings",
    "rashfordListenStats.v1",
    "rashfordArtistPics.v1",
]);

export const PALETTE_STORAGE_KEY = "paletteCache.v3";
export const LAST_SEARCH_STATE_STORAGE_KEY = "lastSearchState.v1";
export const PLAYLIST_EXPORT_VERSION = 1;
export const FAVORITE_EXPORT_VERSION = 1;

export const BACKGROUND_TRANSITION_DURATION = 850;
export const PALETTE_APPLY_DELAY = 140;
export const PALETTE_MAX_DIMENSION = 96;
export const PALETTE_TARGET_SAMPLE_COUNT = 2400;

export const PLACEHOLDER_HTML = `<div class="placeholder"><i class="fas fa-music"></i></div>`;

// 行内下载按钮统一 SVG 图标（搜索 / 播放列表 / 收藏列表共用）
export const DOWNLOAD_ICON_SVG = '<svg class="apple-svg-icon download-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v13"/><path d="m7 11 5 5 5-5"/><path d="M5 21h14"/></svg>';

export const themeDefaults = {
    light: {
        gradient: "",
        primaryColor: "",
        primaryColorDark: "",
    },
    dark: {
        gradient: "",
        primaryColor: "",
        primaryColorDark: "",
    }
};

/**
 * 核心后端 API 代理接口
 */
export const API = {
    baseUrl: "/proxy",

    generateSignature: () => {
        return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
    },

    fetchJson: async (url, debugLogger = null, options = {}) => {
        try {
            const response = await fetch(url, {
                headers: {
                    "Accept": "application/json",
                },
                signal: options && options.signal ? options.signal : undefined,
            });

            if (!response.ok) {
                throw new Error(`Request failed with status ${response.status}`);
            }

            const cacheStatus = response.headers.get("X-Cache-Status");
            if (cacheStatus && typeof debugLogger === "function") {
                const urlObj = new URL(url, window.location.origin);
                const type = urlObj.searchParams.get("types") || "未知接口";
                if (cacheStatus === "HIT") {
                    debugLogger(`[边缘缓存] 命中接口数据: ${type}`);
                } else if (cacheStatus === "MISS") {
                    debugLogger(`[穿透回源] 拉取接口数据: ${type}`);
                }
            }

            const text = await response.text();
            try {
                return JSON.parse(text);
            } catch (parseError) {
                console.warn("JSON parse failed, returning raw text", parseError);
                return text;
            }
        } catch (error) {
            console.error("API request error:", error);
            throw error;
        }
    },

    search: async (keyword, source = "netease", count = 20, page = 1, debugLogger = null, options = {}) => {
        const signature = API.generateSignature();
        const url = `${API.baseUrl}?types=search&source=${source}&name=${encodeURIComponent(keyword)}&count=${count}&pages=${page}&s=${signature}`;

        try {
            if (typeof debugLogger === "function") debugLogger(`API请求: ${url}`);
            const data = await API.fetchJson(url, debugLogger, options);
            if (typeof debugLogger === "function") debugLogger(`API响应: ${JSON.stringify(data).substring(0, 200)}...`);

            if (!Array.isArray(data)) throw new Error("搜索结果格式错误");

            return data.map(song => ({
                id: song.id,
                name: song.name,
                artist: song.artist,
                album: song.album,
                pic_id: song.pic_id,
                url_id: song.url_id,
                lyric_id: song.lyric_id,
                source: song.source,
                pic: typeof song.pic === "string" && song.pic ? song.pic : "",
                artist_id: song.artist_id != null ? String(song.artist_id) : "",
                duration: Number(song.duration) || 0,
                byArtist: Boolean(song.byArtist),
            }));
        } catch (error) {
            if (typeof debugLogger === "function") debugLogger(`API错误: ${error.message}`);
            throw error;
        }
    },

    getRadarPlaylist: async (playlistId = "3778678", options = {}) => {
        const signature = API.generateSignature();

        let limit = 20;
        let offset = 0;

        if (typeof options === "number") {
            limit = options;
        } else if (options && typeof options === "object") {
            if (Number.isFinite(options.limit)) {
                limit = options.limit;
            } else if (Number.isFinite(options.count)) {
                limit = options.count;
            }
            if (Number.isFinite(options.offset)) {
                offset = options.offset;
            }
        }

        limit = Math.max(1, Math.min(200, Math.trunc(limit)) || 20);
        offset = Math.max(0, Math.trunc(offset) || 0);

        const params = new URLSearchParams({
            types: "playlist",
            id: playlistId,
            limit: String(limit),
            offset: String(offset),
            s: signature,
        });
        const url = `${API.baseUrl}?${params.toString()}`;

        try {
            const data = await API.fetchJson(url);
            const tracks = data && data.playlist && Array.isArray(data.playlist.tracks)
                ? data.playlist.tracks.slice(0, limit)
                : [];

            if (tracks.length === 0) throw new Error("No tracks found");

            return tracks.map(track => {
                const directPicUrl = track.al?.picUrl || (typeof track.al?.pic === "string" && track.al.pic.startsWith("http") ? track.al.pic : "");
                return {
                    id: track.id,
                    name: track.name,
                    artist: Array.isArray(track.ar) ? track.ar.map(artist => artist.name).join(" / ") : (track.ar?.name || "未知艺术家"),
                    album: track.al?.name || "",
                    source: "netease",
                    lyric_id: track.id,
                    pic: directPicUrl,
                    pic_id: track.al?.pic_str || track.al?.pic || "",
                    url_id: track.id,
                };
            });
        } catch (error) {
            console.error("API request failed:", error);
            throw error;
        }
    },

    /** 拉取歌单：元信息（名称/封面/播放量）+ 曲目列表，供发现页使用 */
    getPlaylistFull: async (playlistId, limit = 30, options = {}) => {
        const signature = API.generateSignature();
        const params = new URLSearchParams({
            types: "playlist",
            id: playlistId,
            limit: String(Math.max(1, Math.min(200, Math.trunc(limit) || 30))),
            offset: "0",
            s: signature,
        });
        const url = `${API.baseUrl}?${params.toString()}`;
        const data = await API.fetchJson(url, null, options);
        const pl = data && data.playlist ? data.playlist : {};
        const tracks = Array.isArray(pl.tracks) ? pl.tracks.slice(0, Number(params.get("limit"))) : [];
        return {
            name: pl.name || "",
            cover: pl.coverImgUrl ? String(pl.coverImgUrl).replace(/^http:/, "https:") : "",
            playCount: Number(pl.playCount) || 0,
            trackCount: Number(pl.trackCount) || tracks.length,
            tracks: tracks.map(track => ({
                id: track.id,
                name: track.name,
                artist: Array.isArray(track.ar) ? track.ar.map(a => a && a.name || "").filter(Boolean).join(" / ") : (track.artists || []).map(a => a && a.name || "").filter(Boolean).join(" / "),
                album: (track.al && track.al.name) || (track.album && track.album.name) || "",
                source: "netease",
                lyric_id: track.id,
                pic: (track.al && track.al.picUrl) ? String(track.al.picUrl).replace(/^http:/, "https:") : "",
                pic_id: (track.al && (track.al.picId || track.al.pic)) || "",
                url_id: track.id,
                duration: Number(track.dt || track.duration) || 0,
                popularity: Number(track.pop || track.popularity) || 0,
            })),
        };
    },

    /** QQ 巅峰榜（26=热歌榜 / 62=飙升榜 / 27=新歌榜）：返回 {name, period, list:[{rank,name,artist,pic,albumMid,songId}]} */
    getTencentBoard: async (boardId = "26", options = {}) => {
        const signature = API.generateSignature();
        const url = `${API.baseUrl}?types=board&source=tencent&id=${encodeURIComponent(boardId)}&s=${signature}`;
        return API.fetchJson(url, null, options);
    },

    /** 网易云官方歌单池（歌单广场精选，cat=热门/流行/欧美…，order=hot 按热度）：返回 [{id,name,cover,playCount,trackCount,tags,description}] */
    getTopPlaylists: async (cat = "热门", page = 0, options = {}) => {
        const signature = API.generateSignature();
        const params = new URLSearchParams({
            types: "playlist_top",
            cat,
            order: "hot",
            page: String(Math.max(0, Math.trunc(page) || 0)),
            s: signature,
        });
        const data = await API.fetchJson(`${API.baseUrl}?${params.toString()}`, null, options);
        const list = data && Array.isArray(data.playlists) ? data.playlists : [];
        return list
            .filter((pl) => pl && pl.id && pl.name)
            .map((pl) => ({
                id: String(pl.id),
                name: pl.name,
                cover: String(pl.coverImgUrl || "").replace(/^http:/, "https:"),
                playCount: Number(pl.playCount) || 0,
                trackCount: Number(pl.trackCount) || 0,
                tags: Array.isArray(pl.tags) ? pl.tags : [],
                description: String(pl.description || "").replace(/\s+/g, " ").slice(0, 60),
            }));
    },

    getSongUrl: (song, quality = "320") => {
        const signature = API.generateSignature();
        return `${API.baseUrl}?types=url&id=${song.id}&source=${song.source || "netease"}&br=${quality}&s=${signature}`;
    },

    getLyric: (song) => {
        const signature = API.generateSignature();
        return `${API.baseUrl}?types=lyric&id=${song.lyric_id || song.id}&source=${song.source || "netease"}&s=${signature}`;
    },

    getPicUrl: (song) => {
        const signature = API.generateSignature();
        // sid 供 relay 网易云快路径反查封面（gdstudio 中转时会自动忽略该参数）
        const sidPart = song.id ? `&sid=${encodeURIComponent(song.id)}` : "";
        return `${API.baseUrl}?types=pic&id=${song.pic_id}&source=${song.source || "netease"}&size=300${sidPart}&s=${signature}`;
    }
};

Object.freeze(API);
