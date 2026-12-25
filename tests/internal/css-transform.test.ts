import postcss from "postcss";
import { describe, expect, it } from "vitest";
import {
  assertExplicitNaiveSelectors,
  createNaiveSelectorPostcssPlugin,
} from "../../src/internal/css-transform.js";

const clsPrefix = "n-v2-44-1";
const namespace = "example-app";

const transform = async (css: string, from: string) => {
  const audit = {
    cssClasses: [] as string[],
    jsSelectors: [] as string[],
    staticClasses: [] as string[],
    discreteApis: [] as string[],
    unknown: [] as string[],
  };
  const result = await postcss([
    createNaiveSelectorPostcssPlugin({ clsPrefix, namespace, audit }),
  ]).process(css, { from });
  return { css: result.css, audit };
};

describe("Naive UI selector PostCSS transform", () => {
  it("rewrites project class nodes and scopes custom CSS to this project", async () => {
    const { css, audit } = await transform(
      ".c-date-picker .n-input, .n-popover:hover { color: red }",
      "C:/repo/src/date-picker.css",
    );

    expect(css).toContain(":where(.example-app) .c-date-picker .n-v2-44-1-input");
    expect(css).toContain(":where(.example-app) .n-v2-44-1-popover:hover");
    expect(audit.cssClasses).toEqual(["n-input", "n-popover"]);
  });

  it("does not double-prefix, double-scope, or rewrite the known n-global residual", async () => {
    const { css } = await transform(
      ".example-app .n-v2-44-1-button, .n-global { display: block }",
      "C:/repo/src/assets/style/global.less",
    );

    expect(css).toContain(".example-app .n-v2-44-1-button");
    expect(css).toContain(":where(.example-app) .n-global");
    expect(css).not.toContain("n-v2-44-1-v2-44-1");
  });

  it("relies on Vue scoped attributes instead of adding a second project scope", async () => {
    const { css } = await transform(
      ".n-input[data-v-contract] { height: 32px }",
      "C:/repo/src/Component.vue?vue&type=style&scoped=contract&lang.less",
    );

    expect(css).toContain(".n-v2-44-1-input[data-v-contract]");
    expect(css).not.toContain(":where(.example-app)");
  });

  it("leaves scoped deep selectors for Vue to scope after PostCSS", async () => {
    const { css } = await transform(
      ":deep(.n-v2-44-1-spin-container) { height: 100% }",
      "C:/repo/src/Component.vue?vue&type=style&index=0&scoped=contract&lang.less",
    );

    expect(css).toContain(":deep(.n-v2-44-1-spin-container)");
    expect(css).not.toContain(":where(.example-app)");
  });

  it("keeps the project namespace global inside CSS Modules", async () => {
    const { css } = await transform(
      ".promise-drawer .n-drawer-header__main { width: 100% }",
      "C:/repo/src/hooks/styles.module.less",
    );

    expect(css).toContain(
      ":global(.example-app) .promise-drawer .n-v2-44-1-drawer-header__main",
    );
  });

  it("does not transform an unrelated dependency even when its package contains src", async () => {
    const { css, audit } = await transform(
      ".n-resize-handle { cursor: n-resize }",
      "C:/repo/node_modules/unrelated-package/src/styles.css",
    );

    expect(css).toBe(".n-resize-handle { cursor: n-resize }");
    expect(audit.cssClasses).toEqual([]);
  });

  it("leaves example-component-library CSS unchanged without special handling", async () => {
    const { css, audit } = await transform(
      ".c-date-picker .n-input { color: red }",
      "C:/repo/node_modules/example-component-library/es/date-picker.css",
    );

    expect(css).toBe(".c-date-picker .n-input { color: red }");
    expect(audit.cssClasses).toEqual([]);
  });

  it("enforces explicit project Less selectors only when the maintenance switch is enabled", () => {
    const sources = [
      {
        file: "src/Component.vue",
        source: '<style lang="less">.n-input { color: red }</style>',
      },
    ];

    expect(() => assertExplicitNaiveSelectors(sources, true)).toThrow(/src\/Component\.vue/);
    expect(() => assertExplicitNaiveSelectors(sources, false)).not.toThrow();
  });

  it("points Less, plain CSS and SCSS sources at the fix their language supports", () => {
    const messageOf = (file: string, source: string) => {
      try {
        assertExplicitNaiveSelectors([{ file, source }], true);
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };

    expect(messageOf("src/Screen.vue", '<template><div /></template>\n<style lang="less">.n-tabs { flex: 1 }</style>'))
      .toMatch(/src\/Screen\.vue:2 \(Less: use \.@\{naive-cls-prefix\}-\*\)/);
    expect(messageOf("src/Screen.vue", '<template><div /></template>\n<style scoped>.n-tabs { flex: 1 }</style>'))
      .toMatch(/src\/Screen\.vue:2 \(plain CSS cannot interpolate: add lang="less" to this <style> tag/);
    expect(messageOf("src/Screen.vue", '<template><div /></template>\n<style lang="scss">.n-tabs { flex: 1 }</style>'))
      .toMatch(/src\/Screen\.vue:2 \(SCSS: the plugin injects no Sass variable; add lang="less"/);
    expect(messageOf("src/theme.css", ".n-tabs { flex: 1 }"))
      .toMatch(/src\/theme\.css:1 \(plain CSS cannot interpolate: rename this file to \.less/);
    expect(messageOf("src/theme.scss", ".n-tabs { flex: 1 }"))
      .toMatch(/src\/theme\.scss:1 \(SCSS: .*rename this file to \.less/);
    expect(messageOf("src/theme.less", ".n-tabs { flex: 1 }"))
      .toMatch(/src\/theme\.less:1 \(Less: use \.@\{naive-cls-prefix\}-\*\)/);
  });

  it("uses the language of the specific style block a violation sits in", () => {
    const source = [
      '<template><div /></template>',
      '<style>.n-tabs { flex: 1 }</style>',
      '<style lang="less">.n-input { color: red }</style>',
      '<style lang="scss">.n-button { color: red }</style>',
    ].join("\n");

    let message = "";
    try {
      assertExplicitNaiveSelectors([{ file: "src/Mixed.vue", source }], true);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain("src/Mixed.vue:2 (plain CSS cannot interpolate");
    expect(message).toContain("src/Mixed.vue:3 (Less: use");
    expect(message).toContain("src/Mixed.vue:4 (SCSS: the plugin injects no Sass variable");
  });

  it("keeps script violations free of style hints", () => {
    const sources = [
      { file: "src/use-selector.ts", source: 'document.querySelector(".n-button");\n' },
      {
        file: "src/Component.vue",
        source: '<template><div class="n-button" /></template>\n',
      },
    ];

    let message = "";
    try {
      assertExplicitNaiveSelectors(sources, true);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message.split("\n").slice(1)).toEqual(["src/use-selector.ts:1", "src/Component.vue:1"]);
  });

  it("rejects Less interpolation that lands in a context that never runs Less", () => {
    const messageOf = (file: string, source: string) => {
      try {
        assertExplicitNaiveSelectors([{ file, source }], true);
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    const brokenFix = ".batch-details-header :deep(.@{naive-cls-prefix}-tabs) {\n  flex: 1;\n}";

    // The reported case: a plain CSS <style> block compiles, audits clean and
    // ships a selector that can never match an element.
    expect(messageOf("src/Batch.vue", `<template><div /></template>\n<style scoped>\n${brokenFix}</style>`))
      .toMatch(/src\/Batch\.vue:3 \(Less interpolation in a non-Less context: plain CSS cannot interpolate, .*silently dropped; add lang="less" to this <style> tag/);
    expect(messageOf("src/theme.css", brokenFix))
      .toMatch(/src\/theme\.css:1 \(Less interpolation in a non-Less context: plain CSS cannot interpolate, .*rename this file to \.less/);
    // SCSS rejects the syntax at compile time; the audit names the real cause.
    expect(messageOf("src/Batch.vue", `<template><div /></template>\n<style scoped lang="scss">\n${brokenFix}</style>`))
      .toMatch(/src\/Batch\.vue:3 \(Less interpolation in a non-Less context: SCSS cannot interpolate Less variables, so this fails to compile; add lang="less"/);
    expect(messageOf("src/theme.scss", brokenFix))
      .toMatch(/src\/theme\.scss:1 \(Less interpolation in a non-Less context: SCSS cannot interpolate.*rename this file to \.less/);

    // Correct usages stay silent: a Less block, and a block whose language is
    // spelled differently but still resolves to Less.
    expect(messageOf("src/Ok.vue", `<template><div /></template>\n<style scoped lang="less">\n${brokenFix}</style>`)).toBe("");
    expect(messageOf("src/Ok.vue", `<template><div /></template>\n<style scoped lang='LESS'>\n${brokenFix}</style>`)).toBe("");
    expect(messageOf("src/theme.less", brokenFix)).toBe("");
    // Sass interpolation is left to Sass, which reports undefined variables.
    expect(messageOf("src/theme.scss", '.a :deep(.#{$naive-cls-prefix}-tabs) { flex: 1; }')).toBe("");
  });

  it("rejects default Naive UI class tokens in project JavaScript DOM operations", () => {
    const sources = [
      {
        file: "src/common/utils/create-message.ts",
        source: [
          'dom.className.includes("n-message-wrapper")',
          'el.classList.add("n-button--disabled")',
          'document.getElementsByClassName("n-base-selection-input")',
        ].join("\n"),
      },
    ];

    expect(() => assertExplicitNaiveSelectors(sources, true)).toThrow(
      /src\/common\/utils\/create-message\.ts/,
    );
  });
});
