import fs from "node:fs";
import path from "node:path";
import { parse as parseJavaScript, parseExpression } from "@babel/parser";
import traverseModule from "@babel/traverse";
import * as t from "@babel/types";
import { NodeTypes, type ElementNode } from "@vue/compiler-dom";
import { parse as parseSfc } from "@vue/compiler-sfc";
import { assertNamespace } from "./config.js";
import { isProductionSource, walkFiles } from "./file-system.js";
import { readResolvedPackageVersion } from "./version.js";

const PEER_PACKAGES = ["naive-ui", "vite", "vue"] as const;
const RUNTIME_MODULE = "vite-plugin-naive-style-isolation/runtime";
const CONFIG_PROVIDER_HELPER = "withNaiveConfigProviderProps";
const CONFIG_PROVIDER_TAGS = new Set(["n-config-provider", "NConfigProvider"]);

const traverse = ((traverseModule as unknown as { default?: unknown }).default ??
  traverseModule) as unknown as (typeof import("@babel/traverse"))["default"];

const readFiles = (files: string[]) =>
  files.map(file => ({ file, source: fs.readFileSync(file, "utf8") }));

export const findNaiveUiRuntimes = (root: string) => {
  const nodeModules = path.join(root, "node_modules");
  if (!fs.existsSync(nodeModules)) return [];
  const matches: string[] = [];
  const record = (directory: string) => {
    const candidate = path.join(directory, "naive-ui");
    if (fs.existsSync(path.join(candidate, "package.json"))) matches.push(candidate);
  };
  const packageRoots: string[] = [];
  record(nodeModules);
  for (const entry of fs.readdirSync(nodeModules, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const packageRoot = path.join(nodeModules, entry.name);
    if (entry.name.startsWith("@")) {
      for (const scopedEntry of fs.readdirSync(packageRoot, { withFileTypes: true })) {
        if (scopedEntry.isDirectory()) packageRoots.push(path.join(packageRoot, scopedEntry.name));
      }
    } else {
      packageRoots.push(packageRoot);
    }
  }
  for (const packageRoot of packageRoots) record(path.join(packageRoot, "node_modules"));
  return [...new Set(matches.map(item => path.resolve(item)))];
};

export interface ConfigProviderRuntime {
  /** Local names of `withNaiveConfigProviderProps` imported from the package runtime. */
  helpers: string[];
  /** Identifiers initialised directly from a helper call, e.g. `const props = withNaiveConfigProviderProps(...)`. */
  bindings: string[];
}

/**
 * Resolves how a script uses `withNaiveConfigProviderProps`: the local names it
 * is imported under, and the identifiers initialised directly from a call to it.
 * A wrapper such as `const props = { ...withNaiveConfigProviderProps() }` is
 * not a binding, because spreading drops the reactive `computed` result.
 */
export const findConfigProviderRuntime = (script: string): ConfigProviderRuntime => {
  const runtime: ConfigProviderRuntime = { helpers: [], bindings: [] };
  if (!script.includes(CONFIG_PROVIDER_HELPER)) return runtime;
  let ast: t.File;
  try {
    ast = parseJavaScript(script, { sourceType: "module", plugins: ["typescript", "jsx"] });
  } catch {
    return runtime;
  }
  const helpers = new Set<string>();
  const bindings = new Set<string>();
  traverse(ast, {
    ImportDeclaration(importPath) {
      if (importPath.node.source.value !== RUNTIME_MODULE) return;
      for (const specifier of importPath.node.specifiers) {
        if (
          t.isImportSpecifier(specifier) &&
          t.isIdentifier(specifier.imported) &&
          specifier.imported.name === CONFIG_PROVIDER_HELPER
        ) {
          helpers.add(specifier.local.name);
        }
      }
    },
    CallExpression(callPath) {
      const callee = callPath.node.callee;
      if (!t.isIdentifier(callee) || !helpers.has(callee.name)) return;
      const declaration = callPath.parent;
      if (
        t.isVariableDeclarator(declaration) &&
        t.isIdentifier(declaration.id) &&
        declaration.init === callPath.node
      ) {
        bindings.add(declaration.id.name);
      }
    },
  });
  runtime.helpers = [...helpers];
  runtime.bindings = [...bindings];
  return runtime;
};

export interface DoctorOptions {
  root: string;
  namespace: string;
}

interface RootProvider {
  file: string;
  /** The root element is bound through `v-bind` to the merged runtime props. */
  connected: boolean;
  /** The root element itself is Naive UI's `<n-config-provider>`. */
  naive: boolean;
  /** The root element was only inspected because the SFC is an application root (`App.vue`). */
  assumed: boolean;
}

/**
 * Whether a `v-bind="x"` expression is exactly a helper binding (`providerProps`)
 * or a direct call of an imported helper (`withNaiveConfigProviderProps()`).
 * Embedding either in a larger expression is not accepted on purpose.
 */
const isRuntimeVBind = (
  prop: ElementNode["props"][number],
  { helpers, bindings }: ConfigProviderRuntime,
) => {
  if (
    prop.type !== NodeTypes.DIRECTIVE ||
    prop.name !== "bind" ||
    prop.arg ||
    prop.exp?.type !== NodeTypes.SIMPLE_EXPRESSION
  ) {
    return false;
  }
  const expression = prop.exp.content.trim();
  if (bindings.includes(expression)) return true;
  let parsed: t.Expression;
  try {
    parsed = parseExpression(expression, { plugins: ["typescript"] });
  } catch {
    return false;
  }
  return t.isCallExpression(parsed) && t.isIdentifier(parsed.callee) &&
    helpers.includes(parsed.callee.name);
};

/**
 * Returns the application root ConfigProvider of an SFC, i.e. the first element
 * of its template when it is Naive UI's `<n-config-provider>`, any element bound
 * to the merged runtime props, or the first element of an `App.vue`. Nested
 * providers and roots of ordinary components are ignored.
 */
export const findRootProvider = (file: string, source: string): RootProvider | undefined => {
  let descriptor;
  try {
    descriptor = parseSfc(source, { filename: file }).descriptor;
  } catch {
    return undefined;
  }
  const { template, script, scriptSetup } = descriptor;
  if (!template) return undefined;
  const runtime = findConfigProviderRuntime(
    [script?.content, scriptSetup?.content].filter(Boolean).join("\n"),
  );
  const assumed = path.basename(file) === "App.vue";
  const visit = (node: any): RootProvider | undefined => {
    if (node.type === NodeTypes.ELEMENT) {
      const element = node as ElementNode;
      if (element.tag === "template") return element.children.map(visit).find(Boolean);
      const naive = CONFIG_PROVIDER_TAGS.has(element.tag);
      const connected = element.props.some(prop => isRuntimeVBind(prop, runtime));
      if (naive) return { file, connected, naive, assumed: false };
      if (connected) return { file, connected, naive, assumed: false };
      return assumed ? { file, connected, naive, assumed } : undefined;
    }
    for (const child of node.children ?? []) {
      const found = visit(child);
      if (found) return found;
    }
    return undefined;
  };
  return visit(template.ast);
};

export const runDoctor = ({ root, namespace }: DoctorOptions) => {
  assertNamespace(namespace);
  const resolvedRoot = path.resolve(root);
  const findings: string[] = [];
  const versions: string[] = [];

  if (!fs.existsSync(path.join(resolvedRoot, "package.json"))) {
    findings.push("missing package.json");
  }
  for (const packageName of PEER_PACKAGES) {
    try {
      const resolved = readResolvedPackageVersion(resolvedRoot, packageName);
      versions.push(`${packageName} ${resolved.version}`);
    } catch {
      findings.push(`missing installed peer dependency ${packageName}`);
    }
  }

  const viteConfigs = readFiles(
    ["vite.config.ts", "vite.config.js", "vite.config.mts", "vite.config.mjs"]
      .map(file => path.join(resolvedRoot, file))
      .filter(file => fs.existsSync(file)),
  );
  if (
    !viteConfigs.some(
      ({ source }) =>
        source.includes("vite-plugin-naive-style-isolation") &&
        source.includes("naiveStyleIsolation") &&
        source.includes(namespace),
    )
  ) {
    findings.push("Vite plugin call with the requested namespace was not found");
  }

  const sourceRoot = path.join(resolvedRoot, "src");
  const relative = (file: string) => path.relative(resolvedRoot, file).replaceAll("\\", "/");
  const productionFiles = (extensions: Set<string>) =>
    readFiles(
      walkFiles(sourceRoot, extensions).filter(file => isProductionSource(file, sourceRoot)),
    );
  const rootProviders = productionFiles(new Set([".vue"]))
    .map(({ file, source }) => findRootProvider(file, source))
    .filter((provider): provider is RootProvider => provider !== undefined);
  // Render-function roots such as `h(NConfigProvider, withNaiveConfigProviderProps())` in
  // main.ts have no SFC; a script that binds the helper counts as a connected root, but
  // never excuses an SFC root provider that is not connected.
  const scriptConnected = productionFiles(new Set([".ts", ".tsx"])).some(
    ({ source }) => findConfigProviderRuntime(source).bindings.length > 0,
  );
  if (!rootProviders.length && !scriptConnected) {
    findings.push(
      `no root ConfigProvider found under ${relative(sourceRoot)}: expected an SFC whose root element is <n-config-provider> (or a wrapper component) bound to withNaiveConfigProviderProps, or a script calling it for a render-function root`,
    );
  }
  for (const { file, naive, assumed } of rootProviders.filter(item => !item.connected)) {
    findings.push(
      naive
        ? `${relative(file)}: root <n-config-provider> is not connected to the package runtime; import withNaiveConfigProviderProps from "${RUNTIME_MODULE}" and bind it with v-bind="withNaiveConfigProviderProps()" or v-bind="providerProps" where providerProps is initialised from it`
        : `${relative(file)}: the App.vue root element is neither <n-config-provider> nor bound to withNaiveConfigProviderProps; a wrapper component around Naive UI's ConfigProvider must import withNaiveConfigProviderProps from "${RUNTIME_MODULE}" and v-bind its result directly, so it forwards clsPrefix and namespace`,
    );
  }

  const runtimes = findNaiveUiRuntimes(resolvedRoot);
  if (runtimes.length > 1) {
    findings.push(`multiple Naive UI runtimes found: ${runtimes.join(", ")}`);
  }

  if (findings.length) {
    throw new Error(`doctor: incompatible\n${findings.map(item => `- ${item}`).join("\n")}`);
  }
  return `doctor: compatible\n${versions.map(item => `- ${item}`).join("\n")}`;
};
