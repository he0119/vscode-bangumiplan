import * as vscode from "vscode";
import {applyCurrentTimeToEntryLine, findBgmIdLinks, locateEntrySegments, parseEntryLine} from "./core/parser";
import type {EntrySegment, ParsedEntry} from "./core/parser";
import {registerSyncCommands} from "./syncCommand";

const LANGUAGE: vscode.DocumentFilter = {language: "bangumiplan"};
const INSERT_CURRENT_TIME_ACTION_KIND = vscode.CodeActionKind.Refactor.append("insertCurrentTime");

export function activate(context: vscode.ExtensionContext): void {
    console.log("BangumiPlan extension is now active!");

    registerSyncCommands(context);
    context.subscriptions.push(
        vscode.languages.registerDocumentLinkProvider(LANGUAGE, new BgmLinkProvider()),
        vscode.languages.registerHoverProvider(LANGUAGE, new EntryHoverProvider()),
        vscode.languages.registerCodeActionsProvider(LANGUAGE, new InsertCurrentTimeCodeActionProvider(), {
            providedCodeActionKinds: [INSERT_CURRENT_TIME_ACTION_KIND],
        }),
    );
}

export function deactivate(): void {}

class BgmLinkProvider implements vscode.DocumentLinkProvider {
    provideDocumentLinks(document: vscode.TextDocument): vscode.DocumentLink[] {
        return findBgmIdLinks(document.getText()).map(({id, start, end}) => {
            const range = new vscode.Range(document.positionAt(start), document.positionAt(end));
            const link = new vscode.DocumentLink(range, vscode.Uri.parse(`https://bgm.tv/subject/${id}`));
            link.tooltip = `跳转到 BGM ID: ${id}`;
            return link;
        });
    }
}

class EntryHoverProvider implements vscode.HoverProvider {
    provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | null {
        const segments = locateEntrySegments(document.lineAt(position).text);
        if (!segments) return null;

        const {parsed} = segments;
        const {title, marks, progressDetail, progressDescription, date, dateDescription} = parsed;
        // 光标在这一段上时返回悬浮内容，否则返回 null
        const hoverAt = (segment: EntrySegment | null, content: string): vscode.Hover | null =>
            segment && position.character >= segment.start && position.character <= segment.end
                ? new vscode.Hover(
                      new vscode.MarkdownString(content),
                      new vscode.Range(position.line, segment.start, position.line, segment.end),
                  )
                : null;

        // 相邻两段的交界处同时属于两段，以排在前面的为准
        return (
            hoverAt(segments.marks, marksContent(marks ?? "")) ??
            hoverAt(segments.progressDetail, `**观看状态**\n\n正在观看: **${progressDetail}**\n\n作品: **${title}**`) ??
            hoverAt(segments.title, titleContent(parsed)) ??
            hoverAt(segments.date, `**完成日期**\n\n日期: **${date}**\n\n作品: **${title}**`) ??
            hoverAt(segments.progressDescription, noteContent(progressDescription ?? "", title)) ??
            hoverAt(segments.dateDescription, noteContent(dateDescription ?? "", title))
        );
    }
}

function marksContent(marks: string): string {
    return `**观看进度**\n\n已观看: **${marks.length}** 集\n\n进度标记: \`${marks}\``;
}

function noteContent(note: string, title: string): string {
    return `**说明**\n\n${note}\n\n作品: **${title}**`;
}

function titleContent({title, bgmId, marks, progressDetail, date, note}: ParsedEntry): string {
    let content = `**${title}**\n\n`;
    if (bgmId) content += `BGM ID: [${bgmId}](https://bgm.tv/subject/${bgmId})\n\n`;
    if (marks) content += `观看进度: **${marks.length}** 集\n\n进度标记: \`${marks}\`\n\n`;
    if (progressDetail) content += `观看状态: **正在观看 ${progressDetail}**\n\n`;
    if (date) content += `完成日期: **${date}**\n\n`;
    if (note) content += `说明: *${note}*`;
    return content;
}

class InsertCurrentTimeCodeActionProvider implements vscode.CodeActionProvider {
    provideCodeActions(document: vscode.TextDocument, range: vscode.Range): vscode.CodeAction[] {
        const line = document.lineAt(range.start.line);
        const newText = applyCurrentTimeToEntryLine(line.text);
        if (newText === null) return [];

        const action = new vscode.CodeAction(
            parseEntryLine(line.text)?.date ? "更新条目当前时间" : "给条目添加当前时间",
            INSERT_CURRENT_TIME_ACTION_KIND,
        );
        const edit = new vscode.WorkspaceEdit();

        edit.replace(document.uri, line.range, newText);
        action.edit = edit;

        return [action];
    }
}
