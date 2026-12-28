const BASE_URL = "https://api.bgm.tv";
const REQUEST_TIMEOUT_MS = 30000;
const COLLECTION_PAGE_SIZE = 50;
const EPISODE_PAGE_SIZE = 100;
const TOKEN_SCOPE_HINT = "生成时请勾选“获取用户收藏”和“修改用户收藏”。";

class BangumiApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "BangumiApiError";
    this.status = status;
  }
}

class BangumiApi {
  /**
   * @param {object} options
   * @param {string} options.token - Bangumi 访问令牌
   * @param {string} options.version - 扩展版本号，用于请求标识
   * @param {AbortSignal} [options.signal] - 用户取消时中断请求
   */
  constructor({ token, version, signal }) {
    this.token = token;
    this.userAgent = `he0119/vscode-bangumiplan/${version}`;
    this.signal = signal;
  }

  async request(method, path, { query = {}, body } = {}) {
    const url = new URL(path, BASE_URL);
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, String(value));
    }
    const headers = {
      Accept: "application/json",
      Authorization: `Bearer ${this.token}`,
      "User-Agent": this.userAgent,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const signals = [AbortSignal.timeout(REQUEST_TIMEOUT_MS)];
    if (this.signal) signals.push(this.signal);

    let response;
    let text;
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
      const reason =
        error.name === "TimeoutError"
          ? "请求超时"
          : error.cause?.message || error.message;
      throw new BangumiApiError(0, `无法连接 Bangumi：${reason}`);
    }

    if (!response.ok) {
      const detail = `Bangumi 返回错误 ${response.status}：${text.slice(0, 200)}`;
      const messages = {
        401: "Bangumi 访问令牌无效或已过期",
        403: `访问令牌可能缺少权限，请重新生成并设置令牌。${TOKEN_SCOPE_HINT}${detail}`,
      };
      throw new BangumiApiError(
        response.status,
        messages[response.status] ?? detail
      );
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new BangumiApiError(response.status, "Bangumi 返回的内容无法识别");
    }
  }

  /** 令牌对应的用户 */
  getMe() {
    return this.request("GET", "/v0/me");
  }

  /**
   * 依次读取所有分页
   * @param {(loaded: number, total: number) => void} [onProgress] - 每读完一页调用一次
   */
  async getAllPages(path, query, limit, onProgress) {
    const items = [];
    for (;;) {
      const page = await this.request("GET", path, {
        query: { ...query, limit, offset: items.length },
      });
      items.push(...page.data);
      onProgress?.(items.length, page.total);
      if (page.data.length === 0 || items.length >= page.total) return items;
    }
  }

  /** 用户的全部收藏，包括所有条目类型 */
  getCollections(username, onProgress) {
    return this.getAllPages(
      `/v0/users/${encodeURIComponent(username)}/collections`,
      {},
      COLLECTION_PAGE_SIZE,
      onProgress
    );
  }

  /** 按名称搜索动画 */
  async searchAnime(keyword) {
    const result = await this.request("POST", "/v0/search/subjects", {
      query: { limit: 10, offset: 0 },
      body: { keyword, sort: "match", filter: { type: [2] } },
    });
    return result.data;
  }

  /** 设置收藏状态，还没有收藏时会新建 */
  async setCollectionStatus(subjectId, status) {
    await this.request("POST", `/v0/users/-/collections/${subjectId}`, {
      body: { type: status },
    });
  }

  /**
   * 把前 count 集正片标记为看过
   * @returns {Promise<number>} - 实际标记的集数
   */
  async markEpisodesWatched(subjectId, count) {
    const episodes = await this.getAllPages(
      "/v0/episodes",
      { subject_id: subjectId, type: 0 },
      EPISODE_PAGE_SIZE
    );
    const ids = episodes
      .sort((a, b) => a.sort - b.sort)
      .slice(0, count)
      .map((episode) => episode.id);
    if (ids.length > 0) {
      await this.request(
        "PATCH",
        `/v0/users/-/collections/${subjectId}/episodes`,
        { body: { episode_id: ids, type: 2 } }
      );
    }
    return ids.length;
  }
}

module.exports = { BangumiApi, BangumiApiError, TOKEN_SCOPE_HINT };
