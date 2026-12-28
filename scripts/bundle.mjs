// 用 esbuild 把扩展打包成一个文件 dist/extension.js，安装包里只需要带这一个文件。
//
// 用法：node scripts/bundle.mjs [--watch]

import {mkdir, rm} from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import * as esbuild from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..");
const watch = process.argv.includes("--watch");

const target = {
    bundle: true,
    platform: "node",
    // package.json 要求的最低 VS Code 版本 1.103 自带 Node.js 22
    target: "node22",
    sourcemap: true,
    // vscode 模块由 VS Code 提供，不能打包进去
    external: ["vscode"],
    logLevel: "info",
    absWorkingDir: ROOT,
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.js",
    format: "cjs",
};

await rm(path.join(ROOT, "dist"), {recursive: true, force: true});
await mkdir(path.join(ROOT, "dist"), {recursive: true});

if (watch) {
    const context = await esbuild.context(target);
    await context.watch();
    console.log("esbuild 正在监听改动（Ctrl+C 结束）");
} else {
    await esbuild.build(target);
}
