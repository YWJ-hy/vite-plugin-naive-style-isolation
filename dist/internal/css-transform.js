import selectorParser from "postcss-selector-parser";
import { resolveStyleContext } from "./style-language.js";
const DEFAULT_NAIVE_CLASS_PATTERN = /^n-(?!global$)(.+)$/;
const DEFAULT_NAIVE_CLASS_LITERAL_PATTERN = /["'`]n-(?!global\b)[A-Za-z0-9_-]+/;
// Less `@{...}` interpolation emitted into a context where Less never runs.
// Plain CSS passes it through untouched, so the browser receives a selector
// that can never match and the style is dropped without any error. SCSS fails
// to compile instead, but the audit still names the real cause. Sass `#{...}`
// is deliberately not matched: Sass reports its own undefined-variable error.
const LESS_INTERPOLATION_PATTERN = /@\{naive-cls-prefix\}/;
const uniquePush = (items, item) => {
    if (!items.includes(item))
        items.push(item);
};
const isAllowedSource = (fileName) => {
    const normalized = fileName.replaceAll("\\", "/");
    return !normalized.includes("/node_modules/") && normalized.includes("/src/");
};
const prependNamespaceScope = (selector, namespace, cssModule) => {
    if (selector.first)
        selector.first.spaces.before = "";
    const scope = selectorParser().astSync(`${cssModule ? `:global(.${namespace})` : `:where(.${namespace})`} `).first;
    for (const node of [...scope.nodes].reverse())
        selector.prepend(node.clone());
};
export const rewriteNaiveSelector = (selector, clsPrefix) => {
    const classes = [];
    const processor = selectorParser(root => {
        root.walkClasses(classNode => {
            const match = DEFAULT_NAIVE_CLASS_PATTERN.exec(classNode.value);
            if (!match || classNode.value.startsWith(`${clsPrefix}-`))
                return;
            uniquePush(classes, classNode.value);
            classNode.value = `${clsPrefix}-${match[1]}`;
        });
    });
    return { selector: processor.processSync(selector), classes };
};
export const createNaiveSelectorPostcssPlugin = ({ clsPrefix, namespace, audit, auditSource, }) => ({
    postcssPlugin: "naive-ui-versioned-selector",
    prepare() {
        if (!auditSource)
            return {};
        const checked = new Set();
        return {
            Once(root) {
                root.walk(node => {
                    const file = node.source?.input.file;
                    if (!file || checked.has(file))
                        return;
                    checked.add(file);
                    auditSource(file);
                });
            },
        };
    },
    Rule(rule) {
        const fileName = rule.source?.input.file ?? "";
        if (!isAllowedSource(fileName))
            return;
        const cssModule = /\.module\.(?:css|less|scss|sass|styl)(?:$|\?)/.test(fileName);
        const vueScoped = /[?&]scoped(?:=|&|$)/.test(fileName);
        const processor = selectorParser(root => {
            root.walkClasses(classNode => {
                const match = DEFAULT_NAIVE_CLASS_PATTERN.exec(classNode.value);
                if (!match || classNode.value.startsWith(`${clsPrefix}-`))
                    return;
                uniquePush(audit.cssClasses, classNode.value);
                classNode.value = `${clsPrefix}-${match[1]}`;
            });
            root.each(selector => {
                let containsNaiveClass = false;
                let containsNamespace = false;
                let containsVueScope = false;
                selector.walkClasses(classNode => {
                    if (classNode.value === namespace)
                        containsNamespace = true;
                    if (classNode.value === "n-global" || classNode.value.startsWith(`${clsPrefix}-`)) {
                        containsNaiveClass = true;
                    }
                });
                selector.walkAttributes(attributeNode => {
                    if (attributeNode.attribute.startsWith("data-v-"))
                        containsVueScope = true;
                });
                if (containsNaiveClass && !containsNamespace && !containsVueScope && !vueScoped) {
                    prependNamespaceScope(selector, namespace, cssModule);
                }
            });
        });
        rule.selector = processor.processSync(rule.selector);
    },
});
createNaiveSelectorPostcssPlugin.postcss = true;
export const assertExplicitNaiveSelectors = (sources, enabled) => {
    if (!enabled)
        return;
    const violations = [];
    for (const { file, source } of sources) {
        const lines = source.split(/\r?\n/);
        let lineOffset = 0;
        lines.forEach((line, index) => {
            const offset = lineOffset;
            lineOffset += line.length + 1;
            const context = resolveStyleContext(file, source, { start: offset, end: offset + line.length });
            if (/\.n-(?!global\b)[A-Za-z0-9_-]+/.test(line) ||
                DEFAULT_NAIVE_CLASS_LITERAL_PATTERN.test(line)) {
                violations.push(`${file}:${index + 1}${literalFixHint(context)}`);
                return;
            }
            if (LESS_INTERPOLATION_PATTERN.test(line)) {
                const hint = interpolationFixHint(context);
                if (hint)
                    violations.push(`${file}:${index + 1}${hint}`);
            }
        });
    }
    if (violations.length) {
        throw new Error(`Project source must use runtime helpers or the injected Less variable instead of literal Naive UI selectors and class tokens:\n${violations.join("\n")}`);
    }
};
// Plain CSS and SCSS cannot read the injected Less variable. A Vue <style>
// block can opt in with lang="less"; a standalone file has to become .less.
const switchToLessHint = (context) => context.inVueStyleBlock
    ? 'add lang="less" to this <style> tag, then use .@{naive-cls-prefix}-*'
    : "rename this file to .less, then use .@{naive-cls-prefix}-*";
const literalFixHint = (context) => {
    if (!context.inStyle)
        return "";
    if (context.language === "less")
        return " (Less: use .@{naive-cls-prefix}-*)";
    if (context.language === "css") {
        return ` (plain CSS cannot interpolate: ${switchToLessHint(context)})`;
    }
    return ` (SCSS: the plugin injects no Sass variable; ${switchToLessHint(context)})`;
};
const interpolationFixHint = (context) => {
    if (!context.inStyle || context.language === "less")
        return "";
    const consequence = context.language === "css"
        ? "plain CSS cannot interpolate, so this compiles to a selector that matches nothing and the style is silently dropped"
        : "SCSS cannot interpolate Less variables, so this fails to compile";
    return ` (Less interpolation in a non-Less context: ${consequence}; ${switchToLessHint(context)})`;
};
