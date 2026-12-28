export const ENTRY_REGEX_SOURCE =
    "^[ ]{8}(?:\\[(\\d+)\\])?(.+?)(?:\\s*(?:([√☑✅✓✔🗸]+)|\\[正在观看\\s+([^\\]]+)\\])(?:\\s*\\(([^)]+)\\))?)?(?:\\s*<([\\d/\\-:\\s]+)>(?:\\s*\\(([^)]+)\\))?)?\\s*$";
const ENTRY_REGEX = new RegExp(ENTRY_REGEX_SOURCE);

/** 一行条目的解析结果，没有写的部分是 undefined */
export interface ParsedEntry {
    bgmId: string | undefined;
    /** 去掉首尾空格的标题 */
    title: string;
    rawTitle: string;
    marks: string | undefined;
    progressDetail: string | undefined;
    progressDescription: string | undefined;
    date: string | undefined;
    dateDescription: string | undefined;
    /** 进度说明，没有时用日期说明，都没有时是空字符串 */
    note: string;
}

/** 条目里的一段文字，start 和 end 是在这一行里的字符位置 */
export interface EntrySegment {
    start: number;
    end: number;
    text: string;
}

export interface EntrySegments {
    parsed: ParsedEntry;
    title: EntrySegment | null;
    marks: EntrySegment | null;
    progressDetail: EntrySegment | null;
    progressDescription: EntrySegment | null;
    date: EntrySegment | null;
    dateDescription: EntrySegment | null;
}

/** 编号 [123456] 在全文里的位置 */
export interface BgmIdLink {
    id: string;
    start: number;
    end: number;
}

/** 解析一行条目，不是条目时返回 null */
export function parseEntryLine(line: string): ParsedEntry | null {
    const m = line.match(ENTRY_REGEX);
    if (!m) return null;

    // 捕获组对应：
    // 1: subject_id (bgmId)
    // 2: 名称 (name)
    // 3: 进度标记 (episode_progress)
    // 4: 进度详情 (progress_detail)
    // 5: 进度说明 (progress_description)
    // 6: 完成时间 (completion_date)
    // 7: 日期说明 (date_description)
    const [
        ,
        subjectId,
        nameRaw,
        episodeProgress,
        progressDetail,
        progressDescription,
        completionDate,
        dateDescription,
    ] = m;
    const name = nameRaw?.trim() || "";
    const note = progressDescription || dateDescription || "";

    return {
        bgmId: subjectId || undefined,
        title: name,
        rawTitle: nameRaw || "",
        marks: episodeProgress || undefined,
        progressDetail: progressDetail || undefined,
        progressDescription: progressDescription || undefined,
        date: completionDate || undefined,
        dateDescription: dateDescription || undefined,
        note: note,
    };
}

export function formatBangumiPlanDateTime(date = new Date()): string {
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");

    return `<${year}/${month}/${day} ${hours}:${minutes}>`;
}

/** 给条目加上时间，已有时间时替换。不是条目时返回 null */
export function applyCurrentTimeToEntryLine(line: string, timestamp = formatBangumiPlanDateTime()): string | null {
    if (!parseEntryLine(line)) return null;

    const existingDateRegex = /<[\d/\-:\s]+>/;
    if (existingDateRegex.test(line)) {
        return line.replace(existingDateRegex, timestamp);
    }

    const insertAt = line.trimEnd().length;
    return line.slice(0, insertAt) + timestamp + line.slice(insertAt);
}

/** 找出条目各部分在这一行里的位置，不是条目时返回 null */
export function locateEntrySegments(line: string): EntrySegments | null {
    const parsed = parseEntryLine(line);
    if (!parsed) return null;

    const {bgmId, rawTitle, marks, progressDetail, progressDescription, date, dateDescription} = parsed;
    const indentLength = 8;
    const idPart = bgmId ? `[${bgmId}]` : "";
    let cursor = indentLength + idPart.length + rawTitle.length;

    const createSegment = (start: number, text: string): EntrySegment => ({
        start,
        end: start + text.length,
        text,
    });

    const leadingSpacesInTitle = rawTitle.length - rawTitle.trimStart().length;
    const titleVisibleStart = indentLength + idPart.length + leadingSpacesInTitle;
    const titleVisibleText = rawTitle.trim();

    const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const locateSegment = (tokenText: string): EntrySegment | null => {
        const after = line.slice(cursor);
        const re = new RegExp(`^(\\s*)${escapeRegex(tokenText)}`);
        const mm = after.match(re);
        if (!mm) return null;
        const start = cursor + mm[1].length;
        cursor = start + tokenText.length;
        return createSegment(start, tokenText);
    };

    return {
        parsed,
        title: titleVisibleText ? createSegment(titleVisibleStart, titleVisibleText) : null,
        marks: marks ? locateSegment(marks) : null,
        progressDetail: progressDetail ? locateSegment(`[正在观看 ${progressDetail}]`) : null,
        progressDescription: progressDescription ? locateSegment(`(${progressDescription})`) : null,
        date: date ? locateSegment(`<${date}>`) : null,
        dateDescription: dateDescription ? locateSegment(`(${dateDescription})`) : null,
    };
}

/** 找出全文里所有条目的编号 */
export function findBgmIdLinks(text: string): BgmIdLink[] {
    const links: BgmIdLink[] = [];
    let lineStart = 0;

    for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
        const chunk = match[0];
        if (chunk === "") break;

        const line = chunk.endsWith("\r\n")
            ? chunk.slice(0, -2)
            : chunk.endsWith("\r") || chunk.endsWith("\n")
              ? chunk.slice(0, -1)
              : chunk;

        const parsed = parseEntryLine(line);
        if (parsed?.bgmId) {
            const token = `[${parsed.bgmId}]`;
            const tokenStart = line.indexOf(token);
            if (tokenStart !== -1) {
                links.push({
                    id: parsed.bgmId,
                    start: lineStart + tokenStart,
                    end: lineStart + tokenStart + token.length,
                });
            }
        }

        lineStart += chunk.length;
    }

    return links;
}
