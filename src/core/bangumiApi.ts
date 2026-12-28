import type {Status} from "./plan";

const BASE_URL = "https://api.bgm.tv";
const REQUEST_TIMEOUT_MS = 30000;
const COLLECTION_PAGE_SIZE = 50;
const EPISODE_PAGE_SIZE = 100;
export const TOKEN_SCOPE_HINT = "生成时请勾选“获取用户收藏”和“修改用户收藏”。";

export interface User {
    username: string;
    nickname?: string;
}

/** 一条收藏，只列出用到的字段 */
export interface Collection {
    subject_id: number;
    /** 条目类型，2 是动画 */
    subject_type: number;
    /** 收藏状态 */
    type: Status;
    ep_status?: number;
    vol_status?: number;
    updated_at: string;
    subject: {
        name: string;
        name_cn: string;
        /** 放送日期 YYYY-MM-DD */
        date?: string | null;
    };
}

/** 搜索到的条目，只列出用到的字段 */
export interface Subject {
    id: number;
    name: string;
    name_cn: string;
}

interface Episode {
    id: number;
    sort: number;
}

interface Page<T> {
    total: number;
    data: T[];
}

type Query = Record<string, string | number>;
/** 每读完一页调用一次 */
type PageProgress = (loaded: number, total: number) => void;

export interface BangumiApiOptions {
    /** Bangumi 访问令牌 */
    token: string;
    /** 扩展版本号，用于请求标识 */
    version: string;
    /** 用户取消时中断请求 */
    signal?: AbortSignal;
}

export class BangumiApiError extends Error {
    /** @param status - HTTP 状态码，没有连上时为 0 */
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
        this.name = "BangumiApiError";
    }
}

export class BangumiApi {
    readonly signal: AbortSignal | undefined;
    private readonly token: string;
    private readonly userAgent: string;

    constructor({token, version, signal}: BangumiApiOptions) {
        this.token = token;
        this.userAgent = `he0119/vscode-bangumiplan/${version}`;
        this.signal = signal;
    }

    /** T 是返回内容的类型。写入接口可能不返回内容，这时结果是 null */
    private async request<T = null>(
        method: string,
        path: string,
        {query = {}, body}: {query?: Query; body?: unknown} = {},
    ): Promise<T> {
        const url = new URL(path, BASE_URL);
        for (const [key, value] of Object.entries(query)) {
            url.searchParams.set(key, String(value));
        }
        const headers: Record<string, string> = {
            Accept: "application/json",
            Authorization: `Bearer ${this.token}`,
            "User-Agent": this.userAgent,
        };
        if (body !== undefined) headers["Content-Type"] = "application/json";

        const signals = [AbortSignal.timeout(REQUEST_TIMEOUT_MS)];
        if (this.signal) signals.push(this.signal);

        let response: Response;
        let text: string;
        try {
            response = await fetch(url, {
                method,
                headers,
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: AbortSignal.any(signals),
            });
            text = await response.text();
        } catch (error) {
            if (this.signal?.aborted) throw error;
            const {name, message, cause} = error as Error & {cause?: {message?: string}};
            const reason = name === "TimeoutError" ? "请求超时" : cause?.message || message;
            throw new BangumiApiError(0, `无法连接 Bangumi：${reason}`);
        }

        if (!response.ok) {
            const detail = `Bangumi 返回错误 ${response.status}：${text.slice(0, 200)}`;
            const messages: Record<number, string> = {
                401: "Bangumi 访问令牌无效或已过期",
                403: `访问令牌可能缺少权限，请重新生成并设置令牌。${TOKEN_SCOPE_HINT}${detail}`,
            };
            throw new BangumiApiError(response.status, messages[response.status] ?? detail);
        }
        if (!text) return null as T;
        try {
            return JSON.parse(text) as T;
        } catch {
            throw new BangumiApiError(response.status, "Bangumi 返回的内容无法识别");
        }
    }

    /** 令牌对应的用户 */
    getMe(): Promise<User> {
        return this.request<User>("GET", "/v0/me");
    }

    /** 依次读取所有分页 */
    private async getAllPages<T>(path: string, query: Query, limit: number, onProgress?: PageProgress): Promise<T[]> {
        const items: T[] = [];
        for (;;) {
            const page = await this.request<Page<T>>("GET", path, {
                query: {...query, limit, offset: items.length},
            });
            items.push(...page.data);
            onProgress?.(items.length, page.total);
            if (page.data.length === 0 || items.length >= page.total) return items;
        }
    }

    /** 用户的全部收藏，包括所有条目类型 */
    getCollections(username: string, onProgress?: PageProgress): Promise<Collection[]> {
        return this.getAllPages<Collection>(
            `/v0/users/${encodeURIComponent(username)}/collections`,
            {},
            COLLECTION_PAGE_SIZE,
            onProgress,
        );
    }

    /** 按名称搜索动画 */
    async searchAnime(keyword: string): Promise<Subject[]> {
        const result = await this.request<Page<Subject>>("POST", "/v0/search/subjects", {
            query: {limit: 10, offset: 0},
            body: {keyword, sort: "match", filter: {type: [2]}},
        });
        return result.data;
    }

    /** 设置收藏状态，还没有收藏时会新建 */
    async setCollectionStatus(subjectId: number, status: Status): Promise<void> {
        await this.request("POST", `/v0/users/-/collections/${subjectId}`, {
            body: {type: status},
        });
    }

    /** 把前 count 集正片标记为看过，返回实际标记的集数 */
    async markEpisodesWatched(subjectId: number, count: number): Promise<number> {
        const episodes = await this.getAllPages<Episode>(
            "/v0/episodes",
            {subject_id: subjectId, type: 0},
            EPISODE_PAGE_SIZE,
        );
        const ids = episodes
            .sort((a, b) => a.sort - b.sort)
            .slice(0, count)
            .map((episode) => episode.id);
        if (ids.length > 0) {
            await this.request("PATCH", `/v0/users/-/collections/${subjectId}/episodes`, {
                body: {episode_id: ids, type: 2},
            });
        }
        return ids.length;
    }
}
