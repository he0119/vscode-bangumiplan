const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vscode = require("vscode");
const { DIRECTION } = require("../src/sync.js");
const { SyncController } = require("../src/syncCommand.js");
const { contributes } = require("../package.json");

// 用假的网络请求和界面操作，在真实的编辑器里跑完整流程
describe("同步命令", () => {
  let restore;
  let requests;
  let messages;
  let routes;
  let pick;
  let secrets;
  let controller;
  let directory;

  const stub = (target, name, value) => {
    const original = target[name];
    target[name] = value;
    restore.push(() => {
      target[name] = original;
    });
  };
  const json = (body, status = 200) =>
    new Response(body === null ? null : JSON.stringify(body), { status });
  const open = async (text) => {
    const filePath = path.join(directory, "plan.bp");
    fs.writeFileSync(filePath, text);
    const document = await vscode.workspace.openTextDocument(filePath);
    await vscode.window.showTextDocument(document);
    return document;
  };
  const writes = () => requests.filter((r) => r.method !== "GET");

  beforeEach(() => {
    restore = [];
    requests = [];
    messages = [];
    pick = async (items) => items.filter((item) => item.picked);
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "bangumiplan-sync-test-"));
    routes = {
      "GET /v0/me": () => json({ username: "tester", nickname: "测试" }),
      "GET /v0/users/tester/collections": () =>
        json({
          total: 1,
          data: [
            {
              subject_id: 1,
              subject_type: 2,
              type: 3,
              ep_status: 1,
              vol_status: 0,
              updated_at: "2025-08-19T22:04:30+08:00",
              subject: { name: "A", name_cn: "甲的正式名称", date: null },
            },
          ],
        }),
      "GET /v0/episodes": () =>
        json({ total: 3, data: [3, 1, 2].map((n) => ({ id: n * 10, sort: n })) }),
      "PATCH /v0/users/-/collections/1/episodes": () => json(null, 204),
    };
    stub(globalThis, "fetch", async (url, options) => {
      const request = {
        method: options.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: options.headers,
        body: options.body && JSON.parse(options.body),
      };
      requests.push(request);
      const route = routes[`${request.method} ${request.path}`];
      assert.ok(route, `没有预期的请求：${request.method} ${request.path}`);
      return route(request);
    });
    for (const name of [
      "showInformationMessage",
      "showWarningMessage",
      "showErrorMessage",
    ]) {
      stub(vscode.window, name, async (message) => {
        messages.push(message);
      });
    }
    stub(vscode.window, "showQuickPick", async (items) => pick(items));

    const saved = new Map([["bangumiplan.accessToken", "token"]]);
    secrets = {
      get: async (key) => saved.get(key),
      store: async (key, value) => void saved.set(key, value),
      delete: async (key) => void saved.delete(key),
    };
    const log = () => {};
    controller = new SyncController({
      secrets,
      version: "0.0.0",
      output: { info: log, warn: log, error: log, show: log },
    });
  });

  afterEach(async () => {
    restore.reverse().forEach((undo) => undo());
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it("扩展注册了 package.json 里声明的命令", async () => {
    await vscode.extensions.getExtension("he0119.bangumiplan").activate();
    const registered = await vscode.commands.getCommands(true);
    for (const { command } of contributes.commands) {
      assert.ok(registered.includes(command), command);
    }
  });

  it("确认后写入文件并更新 Bangumi 进度", async () => {
    const document = await open("正在看:\r\n    动画:\r\n        [1]甲 √√\r\n");
    await controller.sync(DIRECTION.BOTH);

    const expected = "正在看:\r\n    动画:\r\n        [1]甲的正式名称 √√\r\n";
    assert.strictEqual(document.getText(), expected);
    assert.strictEqual(fs.readFileSync(document.fileName, "utf8"), expected);
    assert.deepStrictEqual(
      writes().map((r) => [r.method, r.path, r.body]),
      [
        [
          "PATCH",
          "/v0/users/-/collections/1/episodes",
          { episode_id: [10, 20], type: 2 },
        ],
      ]
    );
    assert.strictEqual(requests[0].headers.Authorization, "Bearer token");
    assert.match(messages.at(-1), /本地修改 1 条，Bangumi 修改 1 条/);
  });

  // 收藏共 count 条，按请求的偏移量分页返回
  const serveCollections = (count) => {
    routes["GET /v0/users/tester/collections"] = ({ query }) => {
      const offset = Number(query.offset);
      const size = Math.min(Number(query.limit), count - offset);
      return json({
        total: count,
        data: Array.from({ length: size }, (_, i) => ({
          subject_id: offset + i + 1,
          subject_type: 1,
          type: 2,
          updated_at: "2025-08-19T22:04:30+08:00",
          subject: { name: "书", name_cn: "", date: null },
        })),
      });
    };
  };

  it("读取收藏时按已读条数显示进度", async () => {
    await open("正在看:\n    动画:\n        甲\n");
    serveCollections(120);
    const reports = [];
    stub(vscode.window, "withProgress", (options, task) =>
      task(
        { report: (value) => reports.push({ title: options.title, ...value }) },
        new vscode.CancellationTokenSource().token
      )
    );
    await controller.sync(DIRECTION.BOTH);
    const reading = reports.filter((report) => /读取/.test(report.title));
    assert.deepStrictEqual(
      reading.map((report) => report.message),
      ["50/120", "100/120", "120/120"]
    );
    const sum = reading.reduce((total, report) => total + report.increment, 0);
    assert.ok(Math.abs(sum - 100) < 1e-6, String(sum));
  });

  it("读取收藏时取消，不再继续请求，也不改文件", async () => {
    const text = "正在看:\n    动画:\n        [1]甲 √√\n";
    const document = await open(text);
    serveCollections(120);
    stub(vscode.window, "withProgress", (options, task) => {
      const source = new vscode.CancellationTokenSource();
      return task({ report: () => source.cancel() }, source.token);
    });
    const respond = globalThis.fetch;
    stub(globalThis, "fetch", async (url, options) => {
      options.signal.throwIfAborted();
      return respond(url, options);
    });
    await controller.sync(DIRECTION.BOTH);
    assert.strictEqual(requests.length, 2);
    assert.deepStrictEqual(messages, []);
    assert.strictEqual(document.getText(), text);
  });

  it("放弃或全部取消勾选时什么都不改", async () => {
    const text = "正在看:\n    动画:\n        [1]甲 √√\n";
    const document = await open(text);
    for (const result of [undefined, []]) {
      pick = async () => result;
      await controller.sync(DIRECTION.BOTH);
    }
    assert.strictEqual(document.getText(), text);
    assert.deepStrictEqual(writes(), []);
  });

  it("确认期间文件被改过时什么都不写", async () => {
    const document = await open("正在看:\n    动画:\n        [1]甲 √√\n");
    pick = async (items) => {
      await vscode.window.activeTextEditor.edit((edit) =>
        edit.insert(new vscode.Position(2, 14), "√")
      );
      return items.filter((item) => item.picked);
    };
    await controller.sync(DIRECTION.BOTH);
    assert.match(document.getText(), /\[1\]甲 √√√/);
    assert.deepStrictEqual(writes(), []);
    assert.match(messages.at(-1), /请重新同步/);
  });

  it("计划文件有问题时不联网", async () => {
    await open("正在看:\n    动画:\n        甲<2025/99/1>\n");
    await controller.sync(DIRECTION.BOTH);
    assert.deepStrictEqual(requests, []);
    assert.match(messages.at(-1), /第 3 行/);
  });

  it("令牌失效时不改文件，并给出提示", async () => {
    const text = "正在看:\n    动画:\n        [1]甲 √√\n";
    const document = await open(text);
    routes["GET /v0/me"] = () => json({ title: "Unauthorized" }, 401);
    await controller.sync(DIRECTION.BOTH);
    assert.strictEqual(document.getText(), text);
    assert.match(messages.at(-1), /无效或已过期/);
  });

  it("写入 Bangumi 失败时如实报告", async () => {
    await open("正在看:\n    动画:\n        [1]甲 √√\n");
    routes["PATCH /v0/users/-/collections/1/episodes"] = () => json({}, 500);
    await controller.sync(DIRECTION.BOTH);
    assert.match(messages.at(-1), /Bangumi 修改 0 条。1 条写入 Bangumi 失败/);
  });

  it("令牌缺少写入权限时停止，并说明需要的权限", async () => {
    await open("正在看:\n    动画:\n        [1]甲 √√\n        [2]乙\n");
    const forbidden = () => json({ description: "insufficient token scope" }, 403);
    routes["PATCH /v0/users/-/collections/1/episodes"] = forbidden;
    routes["POST /v0/users/-/collections/2"] = forbidden;
    const errors = [];
    controller.output.error = (message) => errors.push(message);
    await controller.sync(DIRECTION.TO_BANGUMI);
    assert.strictEqual(writes().length, 1);
    assert.match(errors[0], /修改用户收藏/);
    assert.match(messages.at(-1), /1 条写入 Bangumi 失败。1 条没有执行/);
  });

  it("没有打开 .bp 文件时提示先打开", async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await controller.sync(DIRECTION.BOTH);
    assert.deepStrictEqual(requests, []);
    assert.match(messages.at(-1), /请先打开/);
  });

  it("只保存验证通过的令牌", async () => {
    await controller.clearToken();
    stub(vscode.window, "showInformationMessage", async () => "输入令牌");
    stub(vscode.window, "showInputBox", async () => " new-token ");
    routes["GET /v0/me"] = () => json({}, 401);
    await controller.setToken();
    assert.strictEqual(await secrets.get("bangumiplan.accessToken"), undefined);
    routes["GET /v0/me"] = () => json({ username: "tester" });
    await controller.setToken();
    assert.strictEqual(await secrets.get("bangumiplan.accessToken"), "new-token");
  });
});
