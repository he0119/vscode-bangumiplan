import {strict as assert} from "node:assert";
import {describe, it} from "node:test";
import {formatPlanDate, parsePlan, parsePlanDate, PlanParseError, renderPlan, STATUS} from "./plan";

const lines = (...items: string[]) => items.join("\n");
const problemLines = (text: string): number[] => {
    try {
        parsePlan(text);
    } catch (error) {
        assert.ok(error instanceof PlanParseError, String(error));
        return error.problems.map((problem) => problem.line);
    }
    return [];
};

describe("解析计划文件", () => {
    it("读取状态、季度、进度、日期和备注", () => {
        const {entries} = parsePlan(
            lines(
                "正在看:",
                "    2025年七月新番:",
                "        [1]甲 🗸🗸🗸 (说明)",
                "    动画:",
                "        乙 [正在观看 第5集]",
                "已完成:",
                "    电影:",
                "        [3]丙<2025/8/19 22:04>(备注)",
            ),
        );
        assert.deepStrictEqual(
            entries.map((e) => [e.id, e.name, e.status, e.category, e.season, e.progress]),
            [
                [1, "甲", STATUS.WATCHING, "动画", [2025, 7], 3],
                [null, "乙", STATUS.WATCHING, "动画", null, 5],
                [3, "丙", STATUS.COMPLETED, "电影", null, 0],
            ],
        );
        assert.strictEqual(entries[0].progressNote, "说明");
        assert.strictEqual(entries[2].dateNote, "备注");
        assert.strictEqual(entries[2].date, Date.parse("2025-08-19T22:04:00+08:00"));
    });

    it("指出看不懂的行，而不是跳过", () => {
        assert.deepStrictEqual(problemLines("不认识:\n    动画:\n        甲"), [0]);
        assert.deepStrictEqual(problemLines("正在看:\n    夏季新番:\n        甲"), [1]);
        assert.deepStrictEqual(problemLines("正在看:\n    动画:\n\t\t甲"), [2]);
        assert.deepStrictEqual(problemLines("正在看:\n        甲"), [1]);
        assert.deepStrictEqual(problemLines("已完成:\n    动画:\n        甲<2025/13/1>"), [2]);
        assert.deepStrictEqual(problemLines("正在看:\n    动画:\n        没有下级:\n        甲"), [2]);
    });

    it("日期支持只写年月日，并按中国时间处理", () => {
        assert.strictEqual(parsePlanDate("2024-12-15"), Date.parse("2024-12-15T00:00:00+08:00"));
        assert.strictEqual(parsePlanDate("2024/2/30"), null);
        assert.strictEqual(formatPlanDate(Date.parse("2025-07-08T01:05:30Z")), "2025/7/8 09:05");
    });
});

describe("生成计划文件", () => {
    it("已经整理好的文件原样写回", () => {
        const text = lines(
            "正在看:",
            "    2025年十月新番:",
            "        [2]乙 √√ (说明)",
            "    2025年七月新番:",
            "        [1]甲 ✅",
            "    动画:",
            "        丙",
            "",
            "看完:",
            "    动画:",
            "        [4]丁 √√ (A) <2025-08-19>(B)",
            "        戊",
            "    综艺:",
            "        己",
            "",
            "已放弃:",
            "    云游戏:",
            "        明日方舟:孤星 [正在观看 CW-2]",
            "    2024年一月新番:",
            "        [6]名称以冒号结尾:",
            "",
        );
        const {entries, headings} = parsePlan(text);
        assert.strictEqual(renderPlan(entries, headings), text);
    });

    it("已完成的条目按时间倒序，没有日期的在最后", () => {
        const {entries} = parsePlan(
            lines("已完成:", "    动画:", "        甲", "        乙<2024-01-01>", "        丙<2025-01-01>"),
        );
        assert.strictEqual(
            renderPlan(entries),
            lines("已完成:", "    动画:", "        丙<2025-01-01>", "        乙<2024-01-01>", "        甲", ""),
        );
    });
});
