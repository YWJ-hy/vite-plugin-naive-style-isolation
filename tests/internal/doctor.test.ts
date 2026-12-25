import { describe, expect, it } from "vitest";
import {
  findRootProvider,
  findConfigProviderRuntime,
} from "../../src/internal/doctor.js";

const RUNTIME = 'from "vite-plugin-naive-style-isolation/runtime";';

const sfc = (template: string, script: string) =>
  `<template>\n${template}\n</template>\n<script setup lang="ts">\n${script}\n</script>\n`;

const connectedScript = `
import { computed } from "vue";
import { NAIVE_ROOT_CLASS, withNaiveConfigProviderProps } ${RUNTIME}
const providerProps = withNaiveConfigProviderProps(computed(() => ({ locale: undefined })));
`;

describe("findConfigProviderRuntime", () => {
  it("resolves the identifiers initialised from the runtime helper", () => {
    expect(
      findConfigProviderRuntime(`
        import { withNaiveConfigProviderProps as merge } ${RUNTIME}
        import { withNaiveConfigProviderProps as other } from "another-package/runtime";
        const first = merge({});
        const second = other({});
        const third = { ...merge({}) };
        const fourth = wrap(merge({}));
        merge({});
      `),
    ).toEqual({ helpers: ["merge"], bindings: ["first"] });
  });

  it("returns nothing when the helper is absent or the script cannot be parsed", () => {
    const empty = { helpers: [], bindings: [] };
    expect(findConfigProviderRuntime("const x = 1;\n")).toEqual(empty);
    expect(findConfigProviderRuntime("const x = withNaiveConfigProviderProps(")).toEqual(empty);
    expect(findConfigProviderRuntime("// withNaiveConfigProviderProps()\n")).toEqual(empty);
  });
});

describe("findRootProvider", () => {
  it("recognises kebab-case and PascalCase Naive UI providers", () => {
    for (const tag of ["n-config-provider", "NConfigProvider"]) {
      const connected = findRootProvider(
        "App.vue",
        sfc(
          `<${tag} :class="NAIVE_ROOT_CLASS" v-bind="providerProps"><router-view /></${tag}>`,
          connectedScript,
        ),
      );
      expect(connected).toMatchObject({ connected: true, naive: true, assumed: false });

      const legacy = findRootProvider(
        "App.vue",
        sfc(`<${tag} namespace="app" :cls-prefix="legacyPrefix" />`, "const legacyPrefix = 'n';"),
      );
      expect(legacy).toMatchObject({ connected: false, naive: true, assumed: false });
    }
  });

  it("recognises a wrapper provider bound to the runtime props", () => {
    const provider = findRootProvider(
      "App.vue",
      sfc(
        `<CConfigProvider id="app" :class="NAIVE_ROOT_CLASS" v-bind="providerProps">
           <n-message-provider v-bind="messageProps"><router-view /></n-message-provider>
         </CConfigProvider>`,
        `import { CConfigProvider } from "cnhis-design-vue";
         import { computed } from "vue";
         import {
           NAIVE_ROOT_CLASS,
           withNaiveConfigProviderProps,
           withNaiveMessageProviderProps as withMessageProps,
         } ${RUNTIME}
         const messageProps = withMessageProps({ max: 5 });
         const providerProps = withNaiveConfigProviderProps(computed(() => ({ locale: undefined })));`,
      ),
    );
    expect(provider).toMatchObject({ connected: true, naive: false, assumed: false });
  });

  it("accepts the helper called inline, as produced by migrate and the README example", () => {
    const provider = findRootProvider(
      "src/App.vue",
      sfc(
        `<n-config-provider :class="NAIVE_ROOT_CLASS" v-bind="withNaiveConfigProviderProps()">
           <router-view />
         </n-config-provider>`,
        `import { withNaiveConfigProviderProps } ${RUNTIME}`,
      ),
    );
    expect(provider).toMatchObject({ connected: true, naive: true });

    const embedded = findRootProvider(
      "src/App.vue",
      sfc(
        `<CConfigProvider v-bind="{ ...withNaiveConfigProviderProps(), id: 'app' }"><router-view /></CConfigProvider>`,
        `import { withNaiveConfigProviderProps } ${RUNTIME}`,
      ),
    );
    expect(embedded).toMatchObject({ connected: false, naive: false, assumed: true });
  });

  it("reports an App.vue root that binds something other than the runtime props", () => {
    const provider = findRootProvider(
      "App.vue",
      sfc(
        `<CConfigProvider v-bind="providerProps"><router-view /></CConfigProvider>`,
        `import { CConfigProvider } from "cnhis-design-vue";
         import { withNaiveConfigProviderProps ${RUNTIME}
         const providerProps = { ...withNaiveConfigProviderProps() };`,
      ),
    );
    expect(provider).toMatchObject({ connected: false, naive: false, assumed: true });
  });

  it("does not treat every component root as an application root", () => {
    const provider = findRootProvider(
      "src/components/Provider.vue",
      sfc(
        `<CConfigProvider v-bind="providerProps"><slot /></CConfigProvider>`,
        `const providerProps = { locale: undefined };`,
      ),
    );
    expect(provider).toBeUndefined();
  });

  it("ignores nested providers and ordinary components", () => {
    expect(
      findRootProvider(
        "src/layouts/Root.vue",
        sfc(
          `<div class="app"><n-config-provider v-bind="providerProps"><router-view /></n-config-provider></div>`,
          connectedScript,
        ),
      ),
    ).toBeUndefined();
    expect(findRootProvider("Page.vue", sfc("<section><slot /></section>", ""))).toBeUndefined();
    expect(findRootProvider("Empty.vue", "<script setup lang=\"ts\">const a = 1;</script>")).toBeUndefined();
  });

  it("follows the first element below a <template v-if> root", () => {
    const provider = findRootProvider(
      "App.vue",
      sfc(
        `<template v-if="ready">
           <n-config-provider v-bind="providerProps"><router-view /></n-config-provider>
         </template>
         <div v-else>loading</div>`,
        connectedScript,
      ),
    );
    expect(provider).toMatchObject({ connected: true, naive: true, assumed: false });
  });
});

describe("reported consumer root", () => {
  it("accepts a wrapper root whose runtime props come from a multi-line import and a computed", () => {
    const source = `<template>
  <CConfigProvider id="iho-ai-peis-app" :class="NAIVE_ROOT_CLASS" v-bind="naiveConfigProviderProps">
    <n-message-provider v-bind="naiveMessageProviderProps">
      <n-dialog-provider>
        <n-notification-provider v-bind="naiveNotificationProviderProps">
          <router-view />
        </n-notification-provider>
      </n-dialog-provider>
    </n-message-provider>
  </CConfigProvider>
</template>
<script setup lang="ts">
import { computed } from "vue";
import { CConfigProvider } from "cnhis-design-vue";
import {
  NAIVE_ROOT_CLASS,
  withNaiveConfigProviderProps,
  withNaiveMessageProviderProps,
  withNaiveNotificationProviderProps,
} ${RUNTIME}

const naiveConfigProviderProps = withNaiveConfigProviderProps(
  computed(() => ({
    themeOverrides: getThemeOverrides.value,
    locale: naiveUILang.value.locale,
  })),
);
const naiveMessageProviderProps = withNaiveMessageProviderProps({ max: 5 });
const naiveNotificationProviderProps = withNaiveNotificationProviderProps({
  placement: notificationPlacement,
});
</script>
<style lang="less">
.iho-ai-peis-common > .app-route-loading { position: absolute; }
</style>
`;
    expect(findRootProvider("src/App.vue", source)).toMatchObject({
      connected: true,
      naive: false,
      assumed: false,
    });
  });
});
