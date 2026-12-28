const { defineConfig } = require("@vscode/test-cli");

module.exports = defineConfig({
  // out/core 下的测试不依赖 VS Code，由 node --test 运行
  files: "out/*.test.js",
  mocha: {
    ui: "bdd",
    timeout: 20000,
    color: true,
  },
});
