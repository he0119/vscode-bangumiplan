const { parseEntryLine } = require("./parser");

// 收藏状态，数值与 Bangumi 接口一致
const STATUS = {
  PLANNED: 1,
  COMPLETED: 2,
  WATCHING: 3,
  ON_HOLD: 4,
  DROPPED: 5,
};

// 生成文件时的状态顺序和默认标题
const STATUS_HEADINGS = [
  [STATUS.WATCHING, "正在看"],
  [STATUS.ON_HOLD, "搁置"],
  [STATUS.PLANNED, "计划要看"],
  [STATUS.COMPLETED, "已完成"],
  [STATUS.DROPPED, "已放弃"],
];
const DEFAULT_HEADING = new Map(STATUS_HEADINGS);

const STATUS_BY_HEADING = new Map([
  ...STATUS_HEADINGS.map(([status, heading]) => [heading, status]),
  ["看完", STATUS.COMPLETED],
  // “新番”用来归档往季动画，按已放弃处理
  ["新番", STATUS.DROPPED],
]);

const ANIME = "动画";
const CATEGORY_ORDER = [ANIME, "电影", "记录片", "电视剧", "云游戏", "演唱会"];

const CHINESE_MONTHS = [
  "一月",
  "二月",
  "三月",
  "四月",
  "五月",
  "六月",
  "七月",
  "八月",
  "九月",
  "十月",
  "十一月",
  "十二月",
];
const SEASON_REGEX = new RegExp(`^(\\d{4})年(${CHINESE_MONTHS.join("|")})新番$`);
const DATE_REGEX =
  /^\s*(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?\s*$/;

// 文件里的时间一律按中国时间（UTC+8）理解
const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;

class PlanParseError extends Error {
  /**
   * @param {{ line: number, message: string }[]} problems - line 从 0 开始
   */
  constructor(problems) {
    super(
      problems.map((p) => `第 ${p.line + 1} 行：${p.message}`).join("\n")
    );
    this.name = "PlanParseError";
    this.problems = problems;
  }
}

/**
 * @param {string} text - 尖括号内的日期文本
 * @returns {number|null} - 毫秒时间戳，无法识别时返回 null
 */
function parsePlanDate(text) {
  const m = text.match(DATE_REGEX);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m
    .slice(1)
    .map((part) => Number(part ?? 0));
  const utc = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const valid =
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day &&
    utc.getUTCHours() === hour &&
    utc.getUTCMinutes() === minute;
  return valid ? utc.getTime() - CHINA_OFFSET_MS : null;
}

/** @param {number} time - 毫秒时间戳 */
function formatPlanDate(time) {
  const d = new Date(time + CHINA_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
  );
}

/**
 * 解析整个计划文件。任何一行看不懂都会抛出 PlanParseError，
 * 因为写回时会重新生成整个文件，跳过看不懂的行等于删掉它。
 * @param {string} text
 */
function parsePlan(text) {
  const entries = [];
  const problems = [];
  const headings = new Map();
  // stack[0] 是状态，stack[1] 是分类，更深的层级是名称的一部分
  let stack = [];
  // 第三层及更深、以冒号结尾、还没等到下级条目的行
  let openHeading = null;

  const closeHeading = () => {
    if (openHeading !== null) {
      problems.push({ line: openHeading, message: "以冒号结尾，但下面没有条目" });
      openHeading = null;
    }
  };

  text.split(/\r\n|\r|\n/).forEach((rawLine, line) => {
    if (!rawLine.trim()) return;
    const indent = rawLine.match(/^ */)[0].length;
    const content = rawLine.trim();
    if (/^\s/.test(rawLine.slice(indent))) {
      closeHeading();
      problems.push({ line, message: "缩进只能使用空格" });
      return;
    }

    const level = Math.floor(indent / 4);
    if (level <= stack.length - 1) closeHeading();
    stack = stack.slice(0, level);
    if (stack.length < Math.min(level, 2)) {
      problems.push({ line, message: "缺少上一级的状态或分类标题" });
      return;
    }
    stack.push(content);

    if (stack.length === 1) {
      const heading = content.endsWith(":") ? content.slice(0, -1) : null;
      const status = STATUS_BY_HEADING.get(heading);
      if (status === undefined) {
        problems.push({ line, message: `无法识别的状态标题“${content}”` });
      } else if (heading !== "新番" && !headings.has(status)) {
        headings.set(status, heading);
      }
      return;
    }
    if (stack.length === 2) {
      const heading = content.endsWith(":") ? content.slice(0, -1) : "";
      if (!heading || (heading.includes("新番") && !SEASON_REGEX.test(heading))) {
        problems.push({ line, message: `无法识别的分类标题“${content}”` });
      }
      return;
    }
    // 带编号的一定是条目，名称本身可能以冒号结尾
    if (content.endsWith(":") && !/^\[\d+\]/.test(content)) {
      openHeading = line;
      return;
    }

    openHeading = null;
    const status = STATUS_BY_HEADING.get(stack[0].slice(0, -1));
    // 标题本身有问题时已经报过错，不再对下面的每个条目重复报错
    if (status === undefined || !stack[1].endsWith(":")) return;

    const raw = stack.slice(2).join("");
    const parsed = parseEntryLine(`        ${raw}`);
    if (!parsed) {
      problems.push({ line, message: `无法识别的条目“${content}”` });
      return;
    }
    const date = parsed.date ? parsePlanDate(parsed.date) : null;
    if (parsed.date && date === null) {
      problems.push({ line, message: `无法识别的日期“${parsed.date}”` });
      return;
    }

    const category = stack[1].slice(0, -1);
    const season = category.match(SEASON_REGEX);
    const episode = parsed.progressDetail?.match(/第(\d+)集/);
    entries.push({
      line,
      raw,
      id: parsed.bgmId ? Number(parsed.bgmId) : null,
      name: parsed.title,
      status,
      category: season ? ANIME : category,
      season: season
        ? [Number(season[1]), CHINESE_MONTHS.indexOf(season[2]) + 1]
        : null,
      progress: parsed.marks ? [...parsed.marks].length : Number(episode?.[1] ?? 0),
      progressText:
        parsed.marks ??
        (parsed.progressDetail ? `[正在观看 ${parsed.progressDetail}]` : null),
      progressNote: parsed.progressDescription ?? "",
      date,
      dateText: parsed.date ?? null,
      dateNote: parsed.dateDescription ?? "",
    });
  });
  closeHeading();

  if (problems.length > 0) throw new PlanParseError(problems);
  return { entries, headings };
}

/** 按条目的各个字段生成一行文本，不含缩进 */
function formatEntry(entry) {
  let text = (entry.id ? `[${entry.id}]` : "") + entry.name;
  const dateText =
    entry.dateText ?? (entry.date === null ? null : formatPlanDate(entry.date));

  // 已完成的条目不写进度，只有没写日期时才保留用户自己写的进度
  let progressText = null;
  if (entry.status !== STATUS.COMPLETED) {
    progressText =
      entry.progressText ?? (entry.progress > 0 ? "✓".repeat(entry.progress) : null);
  } else if (dateText === null) {
    progressText = entry.progressText;
  }

  let dateNote = entry.dateNote;
  if (progressText) {
    text += ` ${progressText}`;
    if (entry.progressNote) text += `(${entry.progressNote})`;
  } else {
    dateNote = [entry.progressNote, entry.dateNote].filter(Boolean).join("；");
  }
  if (dateText !== null) text += `<${dateText}>`;
  if (dateNote) text += `(${dateNote})`;
  return text;
}

function groupBy(items, getKey) {
  const groups = new Map();
  for (const item of items) {
    const key = getKey(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

/**
 * 重新生成整个计划文件：正在看和已放弃按季度分组，其余按完成时间倒序。
 * 没有改动的条目（raw 不为空）原样写回。
 */
function renderPlan(entries, headings = new Map()) {
  const lines = [];
  const pushEntry = (entry) =>
    lines.push(`        ${entry.raw ?? formatEntry(entry)}`);

  const pushCategories = (items) => {
    const groups = groupBy(items, (entry) => entry.category);
    const categories = [
      ...CATEGORY_ORDER.filter((category) => groups.has(category)),
      ...[...groups.keys()].filter((c) => !CATEGORY_ORDER.includes(c)),
    ];
    for (const category of categories) {
      lines.push(`    ${category}:`);
      groups.get(category).forEach(pushEntry);
    }
  };

  for (const [status, defaultHeading] of STATUS_HEADINGS) {
    const group = entries.filter((entry) => entry.status === status);
    if (group.length === 0) continue;
    lines.push(`${headings.get(status) ?? defaultHeading}:`);

    if (status === STATUS.WATCHING || status === STATUS.DROPPED) {
      const withoutSeason = group.filter((entry) => !entry.season);
      const seasons = [
        ...groupBy(
          group.filter((entry) => entry.season),
          (entry) => entry.season[0] * 100 + entry.season[1]
        ),
      ].sort(([a], [b]) => b - a);

      if (status === STATUS.DROPPED) pushCategories(withoutSeason);
      for (const [, items] of seasons) {
        const [year, month] = items[0].season;
        lines.push(`    ${year}年${CHINESE_MONTHS[month - 1]}新番:`);
        items.forEach(pushEntry);
      }
      if (status === STATUS.WATCHING) pushCategories(withoutSeason);
    } else {
      // 没有日期的排在最后
      const time = (entry) => entry.date ?? -Number.MAX_VALUE;
      pushCategories([...group].sort((a, b) => time(b) - time(a)));
    }
    lines.push("");
  }
  return lines.join("\n");
}

module.exports = {
  STATUS,
  DEFAULT_HEADING,
  ANIME,
  PlanParseError,
  parsePlan,
  parsePlanDate,
  formatPlanDate,
  formatEntry,
  renderPlan,
};
