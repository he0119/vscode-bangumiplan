import {strict as assert} from "node:assert";
import {describe, it} from "node:test";
import type {Collection} from "./bangumiApi";
import {parsePlan, renderPlan, STATUS} from "./plan";
import type {Status} from "./plan";
import {applyLocalChanges, buildSyncPlan, DIRECTION, seasonFromDate, similarity} from "./sync";
import type {SyncOptions} from "./sync";

function collection(id: number, name: string, type: Status, extra: Partial<Collection> = {}): Collection {
    return {
        subject_id: id,
        subject_type: 2,
        type,
        ep_status: 0,
        vol_status: 0,
        updated_at: "2025-08-19T22:04:30+08:00",
        subject: {name: `原名${id}`, name_cn: name, date: null},
        ...extra,
    };
}

async function plan(text: string, collections: Collection[], options: Partial<SyncOptions> = {}) {
    const {entries, headings} = parsePlan(text);
    const result = await buildSyncPlan({
        entries,
        collections,
        direction: DIRECTION.BOTH,
        search: async () => [],
        ...options,
    });
    const render = () => {
        const changes = [...result.localChanges, ...result.remoteChanges];
        return renderPlan(applyLocalChanges(entries, changes), headings);
    };
    return {...result, render};
}

const file = (status: string, ...entries: string[]) =>
    [`${status}:`, "    动画:", ...entries.map((e) => `        ${e}`), ""].join("\n");

describe("名称和季度", () => {
    it("相似度与 Python difflib 的结果一致", () => {
        assert.strictEqual(similarity("进击巨人第三季", "进击的巨人 第三季"), 14 / 15);
        assert.strictEqual(similarity("【甲】A", "甲a"), 1);
        assert.strictEqual(similarity("甲", "乙"), 0);
    });

    it("季度前一个月 25 日起算到下一季度", () => {
        assert.deepStrictEqual(seasonFromDate("2025-09-26"), [2025, 10]);
        assert.deepStrictEqual(seasonFromDate("2025-09-24"), [2025, 7]);
        assert.deepStrictEqual(seasonFromDate("2024-12-27"), [2025, 1]);
        assert.strictEqual(seasonFromDate("0000-00-00"), null);
        assert.strictEqual(seasonFromDate(null), null);
    });
});

describe("比较本地条目和 Bangumi 收藏", () => {
    it("内容一致时没有更改", async () => {
        const result = await plan(file("正在看", "[1]甲 √√"), [
            collection(1, "甲", STATUS.WATCHING, {ep_status: 2}),
        ]);
        assert.deepStrictEqual(result.localChanges, []);
        assert.deepStrictEqual(result.remoteChanges, []);
    });

    it("进度取较大的一边", async () => {
        const result = await plan(file("正在看", "[1]甲 √√√ (说明)", "[2]乙 √"), [
            collection(1, "甲", STATUS.WATCHING, {ep_status: 1}),
            collection(2, "乙", STATUS.WATCHING, {ep_status: 2}),
        ]);
        assert.deepStrictEqual(
            result.remoteChanges.map((c) => [c.type, c.subjectId, c.progress]),
            [["progress", 1, 3]],
        );
        assert.strictEqual(result.render(), file("正在看", "[1]甲 √√√ (说明)", "[2]乙 ✓✓"));
    });

    it("Bangumi 标记看过后，本地移到已完成并写入时间，备注保留", async () => {
        const result = await plan(file("正在看", "[1]甲 √√(说明)"), [
            collection(1, "甲", STATUS.COMPLETED, {ep_status: 12}),
        ]);
        assert.strictEqual(result.render(), file("已完成", "[1]甲<2025/8/19 22:04>(说明)"));
    });

    it("已完成的条目不会因为 Bangumi 上的集数而加上勾", async () => {
        const collections = [
            collection(1, "甲", STATUS.COMPLETED, {ep_status: 12}),
            collection(2, "乙的新名称", STATUS.COMPLETED, {ep_status: 12}),
            collection(3, "丙", STATUS.COMPLETED, {ep_status: 12}),
        ];
        const unchanged = await plan(file("已完成", "[1]甲", "[3]丙 √√ (说明)"), collections, {
            direction: DIRECTION.TO_BANGUMI,
        });
        assert.strictEqual(unchanged.remoteChanges.length, 0);
        const result = await plan(file("已完成", "[1]甲", "[2]乙", "[3]丙 √√ (说明)"), collections);
        assert.deepStrictEqual(
            result.localChanges.map((change) => change.detail),
            ["[2]乙 → [2]乙的新名称"],
        );
        assert.strictEqual(result.render(), file("已完成", "[1]甲", "[2]乙的新名称", "[3]丙 √√ (说明)"));
    });

    it("状态以 Bangumi 为准，但不丢掉本地写的日期", async () => {
        const result = await plan(file("已完成", "[1]甲<2025-08-01>"), [
            collection(1, "甲", STATUS.WATCHING, {ep_status: 3}),
        ]);
        assert.deepStrictEqual(result.remoteChanges, []);
        assert.strictEqual(result.render(), file("正在看", "[1]甲 ✓✓✓<2025-08-01>"));
    });

    it("名称完全相同时补上编号", async () => {
        const result = await plan(file("计划要看", "甲"), [
            collection(1, "甲", STATUS.PLANNED),
        ]);
        assert.strictEqual(result.render(), file("计划要看", "[1]甲"));
    });

    it("名称只是相近时不改动，提示用户处理", async () => {
        const result = await plan(file("已完成", "进击巨人第三季"), [
            collection(1, "进击的巨人 第三季", STATUS.COMPLETED),
        ]);
        assert.deepStrictEqual(result.localChanges, []);
        assert.deepStrictEqual(result.remoteChanges, []);
        assert.match(result.conflicts[0].message, /\[1\]/);
    });

    it("季度不一致时跳过", async () => {
        const text = "正在看:\n    2025年七月新番:\n        [1]甲 √√\n";
        const result = await plan(text, [
            collection(1, "甲", STATUS.WATCHING, {
                subject: {name: "", name_cn: "甲", date: "2025-10-03"},
            }),
        ]);
        assert.strictEqual(result.conflicts.length, 1);
        assert.strictEqual(result.localChanges.length + result.remoteChanges.length, 0);
    });

    it("同一编号重复出现时跳过，不会改动收藏", async () => {
        const text = file("已放弃", "[1]甲") + "\n" + file("已完成", "[1]甲");
        const result = await plan(text, [collection(1, "甲", STATUS.COMPLETED)]);
        assert.match(result.conflicts[0].message, /第 3、7 行/);
        assert.strictEqual(result.localChanges.length + result.remoteChanges.length, 0);
    });

    it("只在 Bangumi 的动画加到本地，其他类型不加", async () => {
        const result = await plan("", [
            collection(1, "甲", STATUS.WATCHING, {
                ep_status: 1,
                subject: {name: "", name_cn: "甲", date: "2025-10-03"},
            }),
            collection(2, "某本书", STATUS.COMPLETED, {subject_type: 1}),
        ]);
        assert.strictEqual(result.render(), "正在看:\n    2025年十月新番:\n        [1]甲 ✓\n");
    });

    it("动画以外的条目只在状态不同时更新收藏", async () => {
        const text = "已完成:\n    电视剧:\n        [1]甲\n        [2]乙\n        丙\n";
        const result = await plan(text, [
            collection(1, "别名", STATUS.COMPLETED, {subject_type: 6}),
            collection(2, "乙", STATUS.PLANNED, {subject_type: 6}),
        ]);
        assert.deepStrictEqual(result.localChanges, []);
        assert.deepStrictEqual(
            result.remoteChanges.map((c) => [c.type, c.subjectId, c.type === "collect" && c.status]),
            [["collect", 2, STATUS.COMPLETED]],
        );
    });

    it("看完但没有编号的动画通过搜索找到编号", async () => {
        const text = file("已完成", "甲乙丙", "毫不相干", "搜不到") + "\n" + file("正在看", "丁");
        const found: Record<string, [id: number, name: string]> = {甲乙丙: [7, "甲乙丙"], 毫不相干: [8, "另一部作品"]};
        const searched: [name: string, index: number, total: number][] = [];
        const result = await plan(text, [], {
            search: async (name, index, total) => {
                searched.push([name, index, total]);
                if (!found[name]) return [];
                return [{id: found[name][0], name: "", name_cn: found[name][1]}];
            },
        });
        assert.deepStrictEqual(searched, [
            ["甲乙丙", 1, 3],
            ["毫不相干", 2, 3],
            ["搜不到", 3, 3],
        ]);
        assert.deepStrictEqual(
            result.remoteChanges.map((c) => [c.subjectId, c.picked]),
            [
                [7, true],
                [8, false],
            ],
        );
        assert.match(result.render(), /\[7\]甲乙丙/);
        assert.strictEqual(result.notes.length, 2);
    });

    it("搜索到的作品已经在收藏里时，不覆盖收藏", async () => {
        const result = await plan(file("已完成", "本地叫法"), [collection(1, "完全不同", STATUS.WATCHING)], {
            search: async () => [{id: 1, name: "", name_cn: "完全不同"}],
        });
        assert.deepStrictEqual(result.remoteChanges, []);
        assert.strictEqual(result.conflicts.length, 1);
    });

    it("单向同步只改一边", async () => {
        const text = file("正在看", "[1]甲 √√√", "[2]乙");
        const collections = [
            collection(1, "甲的新名称", STATUS.WATCHING),
            collection(3, "丙", STATUS.WATCHING),
        ];
        const to = await plan(text, collections, {direction: DIRECTION.TO_BANGUMI});
        assert.strictEqual(to.localChanges.length, 0);
        assert.strictEqual(to.remoteChanges.length, 2);
        const from = await plan(text, collections, {
            direction: DIRECTION.FROM_BANGUMI,
        });
        assert.strictEqual(from.localChanges.length, 2);
        assert.strictEqual(from.remoteChanges.length, 0);
    });
});
