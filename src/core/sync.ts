import type {Collection, Subject} from "./bangumiApi";
import {ANIME, DEFAULT_HEADING, formatEntry, STATUS} from "./plan";
import type {FileEntry, PlanEntry, Season, Status} from "./plan";

export const DIRECTION = {
    BOTH: "both",
    TO_BANGUMI: "toBangumi",
    FROM_BANGUMI: "fromBangumi",
} as const;
export type Direction = (typeof DIRECTION)[keyof typeof DIRECTION];

/** 由收藏转换来的条目 */
export interface RemoteEntry extends Omit<PlanEntry, "id" | "category"> {
    id: number;
    /** 动画以外的类型没有对应的分类 */
    category: typeof ANIME | null;
}
type RemoteAnime = RemoteEntry & {category: typeof ANIME};

interface ChangeBase {
    /** 是否默认勾选 */
    picked: boolean;
    label: string;
    detail: string;
}

/** 更新本地条目 */
interface UpdateChange extends ChangeBase {
    type: "update";
    entry: FileEntry;
    next: PlanEntry;
}

/** 在本地添加条目 */
interface AddChange extends ChangeBase {
    type: "add";
    entry?: undefined;
    next: PlanEntry;
}

/** 设置 Bangumi 收藏状态，progress 大于 0 时同时更新进度 */
interface CollectChange extends ChangeBase {
    type: "collect";
    entry: FileEntry;
    subjectId: number;
    status: Status;
    progress: number;
    /** 需要同时写回本地时的新条目 */
    next?: PlanEntry;
}

/** 只更新 Bangumi 进度 */
interface ProgressChange extends ChangeBase {
    type: "progress";
    entry: FileEntry;
    subjectId: number;
    progress: number;
    next?: undefined;
}

export type LocalChange = UpdateChange | AddChange;
export type RemoteChange = CollectChange | ProgressChange;
export type SyncChange = LocalChange | RemoteChange;

export interface SyncConflict {
    /** 所在行，从 0 开始 */
    line: number;
    name: string;
    message: string;
}

export interface SyncPlan {
    localChanges: LocalChange[];
    remoteChanges: RemoteChange[];
    conflicts: SyncConflict[];
    notes: string[];
}

export interface SyncOptions {
    /** parsePlan 得到的本地条目 */
    entries: readonly FileEntry[];
    /** 接口返回的全部收藏（所有类型） */
    collections: readonly Collection[];
    direction: Direction;
    /** 按名称搜索动画条目，index 从 1 开始，total 是需要搜索的总数 */
    search: (name: string, index: number, total: number) => Promise<Subject[]>;
}

// Bangumi 接口里“动画”的条目类型编号
const SUBJECT_TYPE_ANIME = 2;
// 与收藏里的名称模糊匹配时要求的最低相似度
const COLLECTION_MATCH_THRESHOLD = 0.8;
// 搜索结果低于这个相似度时，默认不勾选，由用户决定
const SEARCH_MATCH_THRESHOLD = 0.7;

function normalizeName(name: string): string {
    return name.replace(/[[\]()（）【】\s]/g, "").toLowerCase();
}

/**
 * 两个名称的相似度，0 到 1。
 * 做法与 Python 的 difflib.SequenceMatcher 相同：反复取最长公共片段。
 */
export function similarity(name1: string, name2: string): number {
    const a = [...normalizeName(name1)];
    const b = [...normalizeName(name2)];
    if (a.length + b.length === 0) return 1;

    let matched = 0;
    const pending: [aStart: number, aEnd: number, bStart: number, bEnd: number][] = [[0, a.length, 0, b.length]];
    for (let range = pending.pop(); range; range = pending.pop()) {
        const [aStart, aEnd, bStart, bEnd] = range;
        let bestA = aStart;
        let bestB = bStart;
        let bestSize = 0;
        // lengths[j + 1]：以 a[i]、b[j] 结尾的公共片段长度
        let lengths = new Array<number>(b.length + 1).fill(0);
        for (let i = aStart; i < aEnd; i++) {
            const next = new Array<number>(b.length + 1).fill(0);
            for (let j = bStart; j < bEnd; j++) {
                if (a[i] !== b[j]) continue;
                const size = lengths[j] + 1;
                next[j + 1] = size;
                if (size > bestSize) {
                    bestA = i - size + 1;
                    bestB = j - size + 1;
                    bestSize = size;
                }
            }
            lengths = next;
        }
        if (bestSize === 0) continue;
        matched += bestSize;
        pending.push([aStart, bestA, bStart, bestB]);
        pending.push([bestA + bestSize, aEnd, bestB + bestSize, bEnd]);
    }
    return (2 * matched) / (a.length + b.length);
}

/** 在候选里找名称最相似的一个，都达不到最低相似度时返回 null */
function findBestMatch<T>(
    name: string,
    candidates: Iterable<T>,
    getNames: (candidate: T) => string[],
    threshold: number,
): T | null {
    let best: T | null = null;
    let bestRatio = 0;
    for (const candidate of candidates) {
        for (const candidateName of getNames(candidate)) {
            if (!candidateName) continue;
            const ratio = similarity(name, candidateName);
            if (ratio >= threshold && ratio > bestRatio) {
                best = candidate;
                bestRatio = ratio;
            }
        }
    }
    return best;
}

/**
 * 按放送日期推算季度。季度前一个月 25 日及以后开播的，算到下一季度。
 * @param date - YYYY-MM-DD
 */
export function seasonFromDate(date: string | null | undefined): Season | null {
    const m = date?.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    let [year, month, day] = m.slice(1).map(Number);
    if (!year || month < 1 || month > 12) return null;
    if (month % 3 === 0 && day >= 25) month += 1;
    if (month > 12) return [year + 1, 1];
    return [year, Math.floor((month - 1) / 3) * 3 + 1];
}

/** 把接口返回的收藏转换成与本地条目相同的结构 */
export function entryFromCollection(collection: Collection): RemoteEntry {
    const {subject} = collection;
    const isAnime = collection.subject_type === SUBJECT_TYPE_ANIME;
    return {
        raw: null,
        id: collection.subject_id,
        name: (subject.name_cn || subject.name || "").trim(),
        status: collection.type,
        category: isAnime ? ANIME : null,
        season: isAnime ? seasonFromDate(subject.date) : null,
        progress: Math.max(collection.ep_status ?? 0, collection.vol_status ?? 0),
        progressText: null,
        progressNote: "",
        date: collection.type === STATUS.COMPLETED ? Date.parse(collection.updated_at) : null,
        dateText: null,
        dateNote: "",
    };
}

/**
 * 合并同一部作品的本地条目和 Bangumi 收藏。
 * 名称和收藏状态以 Bangumi 为准，进度取较大值，完成时间取较早值，备注保留本地的。
 */
export function mergeEntry(local: FileEntry, remote: RemoteEntry): PlanEntry {
    const merged: PlanEntry = {
        ...local,
        raw: null,
        id: remote.id,
        name: remote.name || local.name,
        status: remote.status,
        season: local.season ?? (local.category === ANIME ? remote.season : null),
    };

    // 不含集数的进度（例如“CW-2”）没法和 Bangumi 的集数比较，保留原文
    const hasUncountedProgress = local.progressText !== null && local.progress === 0;
    if (remote.progress > local.progress) {
        merged.progress = remote.progress;
        if (!hasUncountedProgress && merged.status !== STATUS.COMPLETED) {
            merged.progressText = null;
        }
    }

    const justCompleted = remote.status === STATUS.COMPLETED && local.status !== STATUS.COMPLETED;
    if (remote.date !== null && (local.date === null ? justCompleted : remote.date < local.date)) {
        merged.date = remote.date;
        merged.dateText = null;
    }
    return merged;
}

function statusName(status: Status): string {
    return DEFAULT_HEADING.get(status) ?? `未知状态 ${status}`;
}

function seasonName(season: Season): string {
    return `${season[0]}年${season[1]}月`;
}

/**
 * 比较本地条目和 Bangumi 收藏，列出需要做的更改。这里只读取数据，不做任何修改。
 */
export async function buildSyncPlan({entries, collections, direction, search}: SyncOptions): Promise<SyncPlan> {
    const toBangumi = direction !== DIRECTION.FROM_BANGUMI;
    const fromBangumi = direction !== DIRECTION.TO_BANGUMI;
    const plan: SyncPlan = {localChanges: [], remoteChanges: [], conflicts: [], notes: []};

    const remoteById = new Map(collections.map((c) => [c.subject_id, entryFromCollection(c)] as const));
    // 还没有和本地条目对应上的动画收藏
    const unmatched = new Map(
        [...remoteById].filter((item): item is [number, RemoteAnime] => item[1].category === ANIME),
    );

    // 只处理动画，以及写了编号的其他条目
    const relevant = entries.filter((e) => e.category === ANIME || e.id);
    const localById = new Map<number, FileEntry[]>();
    for (const entry of relevant) {
        if (!entry.id) continue;
        const group = localById.get(entry.id);
        if (group) group.push(entry);
        else localById.set(entry.id, [entry]);
        unmatched.delete(entry.id);
    }
    const claimedIds = new Set(localById.keys());

    const conflict = (entry: FileEntry, message: string) => {
        plan.conflicts.push({line: entry.line, name: entry.name, message});
    };

    const addRemote = (
        entry: FileEntry,
        id: number,
        extra: Partial<Pick<CollectChange, "picked" | "detail" | "next">> = {},
    ) => {
        const progress = entry.category === ANIME ? entry.progress : 0;
        plan.remoteChanges.push({
            type: "collect",
            entry,
            subjectId: id,
            status: entry.status,
            progress,
            picked: true,
            label: `加入收藏：${entry.name}`,
            detail: statusName(entry.status) + (progress > 0 ? `，已看 ${progress} 集` : ""),
            ...extra,
        });
    };

    const syncMatched = (local: FileEntry, remote: RemoteEntry) => {
        if (local.season && remote.season && String(local.season) !== String(remote.season)) {
            conflict(
                local,
                `季度不一致：本地是 ${seasonName(local.season)}，Bangumi 是 ${seasonName(remote.season)}，已跳过`,
            );
            return;
        }

        const merged = mergeEntry(local, remote);
        if (toBangumi && merged.progress > remote.progress) {
            plan.remoteChanges.push({
                type: "progress",
                entry: local,
                subjectId: remote.id,
                progress: merged.progress,
                picked: true,
                label: `更新进度：${merged.name}`,
                detail: `已看 ${remote.progress} 集 → ${merged.progress} 集`,
            });
        }

        if (!fromBangumi) return;
        const before = formatEntry(local);
        const after = formatEntry(merged);
        const changes: string[] = [];
        if (local.status !== merged.status) {
            changes.push(`${statusName(local.status)} → ${statusName(merged.status)}`);
        }
        if (before !== after) changes.push(`${before} → ${after}`);
        if (changes.length === 0) return;
        plan.localChanges.push({
            type: "update",
            entry: local,
            next: merged,
            picked: true,
            label: `更新条目：${local.name}`,
            detail: changes.join("；"),
        });
    };

    for (const [id, group] of localById) {
        if (group.length > 1) {
            const lines = group.map((entry) => entry.line + 1).join("、");
            conflict(group[0], `编号 ${id} 在第 ${lines} 行重复出现，已跳过`);
            continue;
        }
        const [local] = group;
        const remote = remoteById.get(id);
        if (!remote) {
            if (toBangumi) addRemote(local, id);
        } else if (remote.category === ANIME) {
            syncMatched(local, remote);
        } else if (toBangumi && local.status !== remote.status) {
            // 动画以外的类型只把本地状态写到 Bangumi，不改本地条目
            plan.remoteChanges.push({
                type: "collect",
                entry: local,
                subjectId: id,
                status: local.status,
                progress: 0,
                picked: true,
                label: `更新收藏状态：${local.name}`,
                detail: `${statusName(remote.status)} → ${statusName(local.status)}`,
            });
        }
    }

    // 没有编号的条目：先全部按名称精确匹配，再对剩下的做模糊匹配
    const withoutExactMatch: FileEntry[] = [];
    for (const local of relevant.filter((e) => !e.id)) {
        const remote = [...unmatched.values()].find((r) => r.name === local.name);
        if (remote) {
            unmatched.delete(remote.id);
            claimedIds.add(remote.id);
            syncMatched(local, remote);
        } else {
            withoutExactMatch.push(local);
        }
    }

    const withoutMatch: FileEntry[] = [];
    for (const local of withoutExactMatch) {
        const remote = findBestMatch(local.name, unmatched.values(), (r) => [r.name], COLLECTION_MATCH_THRESHOLD);
        if (remote) {
            unmatched.delete(remote.id);
            claimedIds.add(remote.id);
            conflict(
                local,
                `和收藏里的“${remote.name}”名称相近但不完全相同，已跳过。` +
                    `如果是同一部，请在名称前加上 [${remote.id}] 后重新同步`,
            );
        } else {
            withoutMatch.push(local);
        }
    }

    const searchTotal = withoutMatch.filter((local) => local.status === STATUS.COMPLETED).length;
    let searchIndex = 0;
    for (const local of toBangumi ? withoutMatch : []) {
        if (local.status !== STATUS.COMPLETED) {
            plan.notes.push(`第 ${local.line + 1} 行“${local.name}”没有编号，也没有看完，不会加入收藏`);
            continue;
        }
        searchIndex += 1;
        const results = await search(local.name, searchIndex, searchTotal);
        const names = (subject: Subject) => [subject.name, subject.name_cn];
        const confident = findBestMatch(local.name, results, names, SEARCH_MATCH_THRESHOLD);
        const subject = confident ?? results[0];
        if (!subject) {
            plan.notes.push(`第 ${local.line + 1} 行“${local.name}”在 Bangumi 上没有搜索到结果`);
            continue;
        }

        const found = `${subject.name_cn || subject.name}（编号 ${subject.id}）`;
        if (remoteById.has(subject.id) || claimedIds.has(subject.id)) {
            conflict(local, `搜索到的“${found}”已经在收藏或计划文件里，已跳过。请手动填写编号`);
            continue;
        }
        claimedIds.add(subject.id);
        addRemote(local, subject.id, {
            picked: confident !== null,
            detail:
                `${statusName(local.status)}，搜索到：${found}` + (confident ? "" : "，名称差别较大，请确认后再勾选"),
            // 确认加入收藏后，顺便把编号写回本地条目
            next: fromBangumi ? {...local, id: subject.id, raw: `[${subject.id}]${local.raw}`} : undefined,
        });
    }

    if (fromBangumi) {
        for (const remote of unmatched.values()) {
            plan.localChanges.push({
                type: "add",
                next: remote,
                picked: true,
                label: `添加条目：${remote.name}`,
                detail: `${statusName(remote.status)}：${formatEntry(remote)}`,
            });
        }
    }
    return plan;
}

/** 把选中的更改应用到本地条目上，返回新的条目列表 */
export function applyLocalChanges(entries: readonly PlanEntry[], changes: readonly SyncChange[]): PlanEntry[] {
    const replacements = new Map<PlanEntry, PlanEntry>();
    const added: PlanEntry[] = [];
    for (const change of changes) {
        if (!change.next) continue;
        if (change.entry) replacements.set(change.entry, change.next);
        else added.unshift(change.next);
    }
    return [...added, ...entries.map((e) => replacements.get(e) ?? e)];
}
