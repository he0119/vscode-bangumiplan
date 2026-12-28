import * as vscode from "vscode";
import {BangumiApi, BangumiApiError, TOKEN_SCOPE_HINT} from "./core/bangumiApi";
import {parsePlan, PlanParseError, renderPlan} from "./core/plan";
import {applyLocalChanges, buildSyncPlan, DIRECTION} from "./core/sync";
import type {Direction, RemoteChange, SyncChange, SyncPlan} from "./core/sync";

const TOKEN_KEY = "bangumiplan.accessToken";
const TOKEN_URL = "https://next.bgm.tv/demo/access-token";

type Progress = vscode.Progress<{message?: string; increment?: number}>;

/** 确认界面里的一行，分隔标题没有 change */
interface ChangeItem extends vscode.QuickPickItem {
    change?: SyncChange;
}

export interface SyncControllerOptions {
    secrets: Pick<vscode.SecretStorage, "get" | "store" | "delete">;
    /** 扩展版本号 */
    version: string;
    output: Pick<vscode.LogOutputChannel, "info" | "warn" | "error" | "show">;
}

export class SyncController {
    private readonly secrets: SyncControllerOptions["secrets"];
    private readonly version: string;
    private readonly output: SyncControllerOptions["output"];
    private running = false;

    constructor({secrets, version, output}: SyncControllerOptions) {
        this.secrets = secrets;
        this.version = version;
        this.output = output;
    }

    private createApi(token: string, signal?: AbortSignal): BangumiApi {
        return new BangumiApi({token, version: this.version, signal});
    }

    /** 让用户输入访问令牌，验证有效后保存。取消时返回 undefined */
    private async inputToken(): Promise<string | undefined> {
        const open = "打开生成页面";
        const input = "输入令牌";
        const choice = await vscode.window.showInformationMessage(
            `同步需要 Bangumi 访问令牌，可以在 Bangumi 网站登录后生成。${TOKEN_SCOPE_HINT}`,
            open,
            input,
        );
        if (!choice) return undefined;
        if (choice === open) {
            await vscode.env.openExternal(vscode.Uri.parse(TOKEN_URL));
        }
        const token = (
            await vscode.window.showInputBox({
                title: "Bangumi 访问令牌",
                prompt: `在 ${TOKEN_URL} 生成后粘贴到这里。${TOKEN_SCOPE_HINT}`,
                password: true,
                ignoreFocusOut: true,
            })
        )?.trim();
        if (!token) return undefined;

        const user = await this.createApi(token).getMe();
        await this.secrets.store(TOKEN_KEY, token);
        vscode.window.showInformationMessage(`已保存 Bangumi 访问令牌，当前用户：${user.nickname || user.username}`);
        return token;
    }

    async setToken(): Promise<void> {
        try {
            await this.inputToken();
        } catch (error) {
            await this.showError("保存访问令牌失败", error);
        }
    }

    async clearToken(): Promise<void> {
        await this.secrets.delete(TOKEN_KEY);
        vscode.window.showInformationMessage("已删除保存的 Bangumi 访问令牌");
    }

    private async showError(title: string, error: unknown): Promise<void> {
        const message = `${title}：${errorMessage(error)}`;
        this.output.error(message);
        if (error instanceof BangumiApiError && error.status === 401) {
            const retry = "重新输入令牌";
            const choice = await vscode.window.showErrorMessage(message, retry);
            if (choice === retry) await this.setToken();
            return;
        }
        vscode.window.showErrorMessage(message);
    }

    async sync(direction: Direction): Promise<void> {
        if (this.running) {
            vscode.window.showWarningMessage("上一次同步还没有结束");
            return;
        }
        const editor = vscode.window.activeTextEditor;
        if (editor?.document.languageId !== "bangumiplan") {
            vscode.window.showWarningMessage("请先打开要同步的 .bp 文件");
            return;
        }

        this.running = true;
        try {
            await this.runSync(editor, direction);
        } catch (error) {
            if (error instanceof PlanParseError) {
                this.output.error(`无法解析计划文件：\n${error.message}`);
                const position = new vscode.Position(error.problems[0].line, 0);
                editor.selection = new vscode.Selection(position, position);
                editor.revealRange(new vscode.Range(position, position));
                this.showWithDetails(
                    "error",
                    `计划文件有 ${error.problems.length} 处无法识别，没有开始同步。` + error.message.split("\n")[0],
                );
            } else {
                // 不等待用户关闭提示，否则下一次同步会被挡住
                void this.showError("同步失败", error);
            }
        } finally {
            this.running = false;
        }
    }

    /**
     * 执行一段可以取消的联网操作。用户取消时返回 undefined
     */
    private async withProgress<T>(
        title: string,
        token: string,
        task: (api: BangumiApi, progress: Progress) => Promise<T>,
    ): Promise<T | undefined> {
        return vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title,
                cancellable: true,
            },
            async (progress, cancellation) => {
                const controller = new AbortController();
                const listener = cancellation.onCancellationRequested(() => controller.abort());
                try {
                    return await task(this.createApi(token, controller.signal), progress);
                } catch (error) {
                    if (controller.signal.aborted) return undefined;
                    throw error;
                } finally {
                    listener.dispose();
                }
            },
        );
    }

    private async runSync(editor: vscode.TextEditor, direction: Direction): Promise<void> {
        const {document} = editor;
        // 先检查文件，有问题就不必联网
        parsePlan(document.getText());

        const token = (await this.secrets.get(TOKEN_KEY)) ?? (await this.inputToken());
        if (!token) return;

        // 输入令牌期间文件可能被改过，以此刻的内容为准
        const {version} = document;
        const {entries, headings} = parsePlan(document.getText());

        const collections = await this.withProgress("正在读取 Bangumi 收藏", token, async (api, progress) => {
            const user = await api.getMe();
            let reported = 0;
            return api.getCollections(user.username, (loaded, total) => {
                progress.report({
                    message: `${loaded}/${total}`,
                    increment: total > 0 ? ((loaded - reported) / total) * 100 : 0,
                });
                reported = loaded;
            });
        });
        if (!collections) return;

        const plan = await this.withProgress("正在比较条目", token, (api, progress) =>
            buildSyncPlan({
                entries,
                collections,
                direction,
                search: async (name, index, total) => {
                    progress.report({message: `搜索 ${index}/${total}：${name}`});
                    const results = await api.searchAnime(name);
                    progress.report({increment: 100 / total});
                    return results;
                },
            }),
        );
        if (!plan) return;

        this.output.info("开始同步");
        for (const {line, name, message} of plan.conflicts) {
            this.output.warn(`第 ${line + 1} 行“${name}”：${message}`);
        }
        plan.notes.forEach((note) => this.output.info(note));
        const conflictText = plan.conflicts.length > 0 ? `有 ${plan.conflicts.length} 个条目需要手动处理。` : "";

        if (plan.localChanges.length + plan.remoteChanges.length === 0) {
            this.showWithDetails(conflictText ? "warn" : "info", `没有可以同步的更改。${conflictText}`);
            return;
        }

        const selected = await this.pickChanges(plan);
        if (!selected) return;
        if (selected.length === 0) {
            vscode.window.showInformationMessage("没有勾选任何更改");
            return;
        }
        if (document.isClosed || document.version !== version) {
            vscode.window.showWarningMessage("同步期间计划文件被修改或关闭，没有写入任何更改，请重新同步");
            return;
        }

        const localChanges = selected.filter((change) => change.next);
        if (localChanges.length > 0) {
            await this.writeDocument(document, renderPlan(applyLocalChanges(entries, localChanges), headings));
            localChanges.forEach((c) => this.output.info(`本地：${c.label}（${c.detail}）`));
        }

        const remoteChanges = selected.filter((change) => change.type === "collect" || change.type === "progress");
        const {done, failed} = await this.writeRemote(token, remoteChanges);
        const unsent = remoteChanges.length - done - failed;
        this.showWithDetails(
            failed + unsent > 0 || conflictText ? "warn" : "info",
            `同步结束：本地修改 ${localChanges.length} 条，Bangumi 修改 ${done} 条。` +
                (failed > 0 ? `${failed} 条写入 Bangumi 失败。` : "") +
                (unsent > 0 ? `${unsent} 条没有执行。` : "") +
                conflictText,
        );
    }

    /** 列出所有更改让用户勾选。按 Esc 时返回 undefined */
    private async pickChanges(plan: SyncPlan): Promise<SyncChange[] | undefined> {
        const section = (label: string, changes: readonly SyncChange[]): ChangeItem[] =>
            changes.length === 0
                ? []
                : [
                      {label, kind: vscode.QuickPickItemKind.Separator},
                      ...changes.map((change) => ({
                          label: change.label,
                          detail: change.detail,
                          picked: change.picked,
                          change,
                      })),
                  ];
        const picked = await vscode.window.showQuickPick(
            [
                ...section("修改计划文件", plan.localChanges),
                ...section("修改 Bangumi 收藏", plan.remoteChanges),
            ],
            {
                title: "确认要同步的更改",
                placeHolder: "取消勾选不需要的更改，按回车执行，按 Esc 放弃",
                canPickMany: true,
                ignoreFocusOut: true,
                matchOnDetail: true,
            },
        );
        return picked?.flatMap((item) => item.change ?? []);
    }

    private async writeDocument(document: vscode.TextDocument, text: string): Promise<void> {
        const wasDirty = document.isDirty;
        const lastLine = document.lineAt(document.lineCount - 1);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(
            document.uri,
            new vscode.Range(new vscode.Position(0, 0), lastLine.range.end),
            document.eol === vscode.EndOfLine.CRLF ? text.replace(/\n/g, "\r\n") : text,
        );
        if (!(await vscode.workspace.applyEdit(edit))) {
            throw new Error("无法修改计划文件，没有写入任何更改");
        }
        // 同步前就有未保存的内容时，由用户自己决定何时保存
        if (!wasDirty && !(await document.save())) {
            throw new Error("计划文件已修改但保存失败，还没有写入 Bangumi");
        }
    }

    /** 逐条写入 Bangumi，单条失败不影响后面的，令牌不可用或用户取消时停止 */
    private async writeRemote(
        token: string,
        changes: readonly RemoteChange[],
    ): Promise<{done: number; failed: number}> {
        const result = {done: 0, failed: 0};
        if (changes.length === 0) return result;

        await this.withProgress("正在写入 Bangumi", token, async (api, progress) => {
            for (const change of changes) {
                progress.report({
                    message: change.label,
                    increment: 100 / changes.length,
                });
                try {
                    if (change.type === "collect") {
                        await api.setCollectionStatus(change.subjectId, change.status);
                    }
                    if (change.progress > 0) {
                        const marked = await api.markEpisodesWatched(change.subjectId, change.progress);
                        if (marked < change.progress) {
                            this.output.warn(`${change.label}：Bangumi 上只有 ${marked} 集正片，已全部标记为看过`);
                        }
                    }
                    result.done += 1;
                    this.output.info(`Bangumi：${change.label}（${change.detail}）`);
                } catch (error) {
                    if (api.signal?.aborted) throw error;
                    result.failed += 1;
                    this.output.error(`${change.label}：${errorMessage(error)}`);
                    // 令牌失效或权限不足，后面的也不会成功
                    if (error instanceof BangumiApiError && (error.status === 401 || error.status === 403)) return;
                }
            }
        });
        return result;
    }

    /** 显示一条带“查看详情”按钮的提示，不等待用户点击 */
    private showWithDetails(level: "info" | "warn" | "error", message: string): void {
        const details = "查看详情";
        const show = {
            info: vscode.window.showInformationMessage,
            warn: vscode.window.showWarningMessage,
            error: vscode.window.showErrorMessage,
        }[level];
        void show(message, details).then((choice) => {
            if (choice === details) this.output.show();
        });
    }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function registerSyncCommands(context: vscode.ExtensionContext): void {
    const output = vscode.window.createOutputChannel("BangumiPlan", {log: true});
    const controller = new SyncController({
        secrets: context.secrets,
        version: String(context.extension.packageJSON.version),
        output,
    });
    const commands = {
        "bangumiplan.sync": () => controller.sync(DIRECTION.BOTH),
        "bangumiplan.syncToBangumi": () => controller.sync(DIRECTION.TO_BANGUMI),
        "bangumiplan.syncFromBangumi": () => controller.sync(DIRECTION.FROM_BANGUMI),
        "bangumiplan.setAccessToken": () => controller.setToken(),
        "bangumiplan.clearAccessToken": () => controller.clearToken(),
    };
    context.subscriptions.push(
        output,
        ...Object.entries(commands).map(([id, handler]) => vscode.commands.registerCommand(id, handler)),
    );
}
