#!/usr/bin/env node
/**
 * Applies the Jarvoice/BitChord Liquid Glass overlay and surgical integration hooks
 * onto the upstream `t3code` checkout.
 *
 * Designed to be 100% idempotent and resilient across upstream T3 Code updates:
 *   1. Copies standalone native module, React Native glass primitives, assets, and plugin
 *      from `overlay/` into `t3code/`.
 *   2. Applies semantic, marker-guarded hooks into upstream files.
 *   3. Verifies every hook applied cleanly; fails loudly with exact file/hook diagnostics
 *      if upstream changed an anchor.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OVERLAY_DIR = path.join(ROOT, "overlay");
const T3_DIR = path.join(ROOT, "t3code");
const MOBILE_DIR = path.join(T3_DIR, "apps", "mobile");
const MARKER = "/* t3-liquid-glass */";

if (!fs.existsSync(MOBILE_DIR)) {
  console.error(`ERROR: Upstream mobile directory not found at ${MOBILE_DIR}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 1. Copy overlay directory recursively into t3code/
// ---------------------------------------------------------------------------
let copiedFiles = 0;
function copyOverlayRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyOverlayRecursive(src, dst);
    } else {
      fs.copyFileSync(src, dst);
      copiedFiles += 1;
    }
  }
}

copyOverlayRecursive(OVERLAY_DIR, T3_DIR);
console.log(`[overlay] Copied ${copiedFiles} files into t3code/`);

// ---------------------------------------------------------------------------
// 2. Patch helpers
// ---------------------------------------------------------------------------
const results = [];

function patchFile(relPath, hookName, transform, marker = MARKER) {
  const fullPath = path.join(MOBILE_DIR, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`[${hookName}] Missing file: ${relPath}`);
  }
  const original = fs.readFileSync(fullPath, "utf8");
  if (original.includes(marker)) {
    results.push({ relPath, hookName, status: "already-applied" });
    return;
  }
  const updated = transform(original);
  if (updated === original) {
    throw new Error(`[${hookName}] Transform produced no changes for ${relPath}`);
  }
  fs.writeFileSync(fullPath, updated, "utf8");
  results.push({ relPath, hookName, status: "applied" });
}

function replaceOnce(source, anchor, replacement, label) {
  const idx = source.indexOf(anchor);
  if (idx === -1) {
    throw new Error(`Anchor not found (${label}): ${JSON.stringify(anchor.slice(0, 120))}`);
  }
  const secondIdx = source.indexOf(anchor, idx + anchor.length);
  if (secondIdx !== -1) {
    throw new Error(`Anchor matched multiple times (${label}): ${JSON.stringify(anchor.slice(0, 120))}`);
  }
  return source.slice(0, idx) + replacement + source.slice(idx + anchor.length);
}

function replaceRegexOnce(source, regex, replacement, label) {
  const matches = [...source.matchAll(new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : regex.flags + "g"))];
  if (matches.length !== 1) {
    throw new Error(`Regex anchor (${label}) matched ${matches.length} times (expected 1)`);
  }
  return source.replace(regex, replacement);
}

// ---------------------------------------------------------------------------
// Hook 1: app.config.ts — side-by-side "T3 Code Glass" identity + plugin
// ---------------------------------------------------------------------------
patchFile("app.config.ts", "app-config-glass-variant", (src) => {
  let out = replaceOnce(
    src,
    `const APP_VARIANT = resolveAppVariant(repoEnv.APP_VARIANT);`,
    `${MARKER}
const APP_VARIANT = resolveAppVariant(repoEnv.APP_VARIANT);
const isLiquidGlassBuild = process.env.T3CODE_LIQUID_GLASS === "1";`,
    "app.config.ts APP_VARIANT",
  );

  out = replaceOnce(
    out,
    `const variant = VARIANT_CONFIG[APP_VARIANT];`,
    `const baseVariant = VARIANT_CONFIG[APP_VARIANT];
const variant = isLiquidGlassBuild
  ? {
      ...baseVariant,
      appName: "T3 Code Glass",
      scheme: "t3code-glass",
      androidPackage: "com.t3tools.t3code.glass",
      assets: {
        ...baseVariant.assets,
        androidAdaptiveBackgroundColor: "#0E1116",
        androidAdaptiveBackgroundImage: "./assets/android-icon-background-glass.png",
        androidNotificationColor: "#8FA8C8",
      },
    }
  : baseVariant;`,
    "app.config.ts variant resolution",
  );

  out = replaceOnce(
    out,
    `enabled: repoEnv.T3CODE_MOBILE_UPDATES_ENABLED !== "0",`,
    `enabled: !isLiquidGlassBuild && repoEnv.T3CODE_MOBILE_UPDATES_ENABLED !== "0",`,
    "app.config.ts updates.enabled",
  );

  out = replaceOnce(
    out,
    `"./plugins/withAndroidTabletOrientation.cjs",`,
    `"./plugins/withAndroidTabletOrientation.cjs",
    ...(isLiquidGlassBuild ? ["./plugins/withAndroidLiquidGlass.cjs"] : []),`,
    "app.config.ts plugins",
  );

  out = replaceOnce(
    out,
    `  android: {
    icon: variant.assets.appIcon,
    package: variant.androidPackage,`,
    `  android: {
    icon: variant.assets.appIcon,
    package: variant.androidPackage,
    ...(isLiquidGlassBuild
      ? {
          versionCode:
            Number.parseInt(process.env.T3_GLASS_VERSION_CODE ?? "", 10) ||
            Math.floor(Date.now() / 60_000),
        }
      : {}),`,
    "app.config.ts android versionCode",
  );

  out = replaceOnce(
    out,
    `  extra: {
    appVariant: APP_VARIANT,`,
    `  extra: {
    appVariant: APP_VARIANT,
    ...(isLiquidGlassBuild
      ? {
          glassUpdater: {
            releaseRepo: process.env.T3_GLASS_RELEASE_REPO?.trim() || "abotmaker/t3-frosted-glass",
            upstreamSha: process.env.T3_GLASS_UPSTREAM_SHA?.trim() || null,
            versionCode:
              Number.parseInt(process.env.T3_GLASS_VERSION_CODE ?? "", 10) ||
              Math.floor(Date.now() / 60_000),
          },
        }
      : {}),`,
    "app.config.ts extra glassUpdater",
  );

  return out;
});

// ---------------------------------------------------------------------------
// Hook 2: src/App.tsx — scheme prefix + root LiquidGlassBackdrop
// ---------------------------------------------------------------------------
patchFile("src/App.tsx", "app-root-backdrop", (src) => {
  let out = replaceOnce(
    src,
    `import "../global.css";`,
    `${MARKER}
import { LiquidGlassBackdrop } from "./liquid-glass/LiquidGlassBackdrop";
import "../global.css";`,
    "App.tsx import",
  );

  out = replaceOnce(
    out,
    `"t3code-preview://",`,
    `"t3code-preview://",
    "t3code-glass://",`,
    "App.tsx linking prefixes",
  );

  out = replaceOnce(
    out,
    `const { themeAppearance } = useAppearancePreferences();`,
    `const { themeAppearance, themeVariables } = useAppearancePreferences();`,
    "App.tsx themeVariables",
  );

  out = replaceRegexOnce(
    out,
    /(<GestureHandlerRootView[\s\S]*?>)(\n\s*<KeyboardProvider\b)/,
    `$1
        <LiquidGlassBackdrop
          dark={themeAppearance === "dark"}
          accentColor={themeVariables["--color-primary"]}
        >$2`,
    "App.tsx open LiquidGlassBackdrop",
  );

  out = replaceOnce(
    out,
    `      </GestureHandlerRootView>`,
    `        </LiquidGlassBackdrop>
      </GestureHandlerRootView>`,
    "App.tsx close LiquidGlassBackdrop",
  );

  return out;
});

// ---------------------------------------------------------------------------
// Hook 3: AppearancePreferencesProvider.tsx — apply Android liquid glass tokens
// ---------------------------------------------------------------------------
patchFile(
  "src/features/settings/appearance/AppearancePreferencesProvider.tsx",
  "appearance-glass-theme-variables",
  (src) => {
    let out = replaceOnce(
      src,
      `import { getMobileThemeRuntimeVariables } from "../../../lib/mobileThemeVariables";`,
      `${MARKER}
import { getMobileThemeRuntimeVariables } from "../../../lib/mobileThemeVariables";
import { applyLiquidGlassThemeVariables } from "../../../liquid-glass/liquidGlassTheme";`,
      "AppearancePreferencesProvider import",
    );

    out = replaceOnce(
      out,
      `    return themeIds[appearance] === "material-you" && palettes
      ? materialYouPaletteToMobileThemeVariables(palettes[appearance], appearance, base)
      : base;`,
      `    const resolved =
      themeIds[appearance] === "material-you" && palettes
        ? materialYouPaletteToMobileThemeVariables(palettes[appearance], appearance, base)
        : base;
    return Platform.OS === "android"
      ? applyLiquidGlassThemeVariables(resolved, appearance)
      : resolved;`,
      "AppearancePreferencesProvider resolveThemeVariablesByAppearance",
    );

    return out;
  },
);

// ---------------------------------------------------------------------------
// Hook 4: src/lib/nativeTheme.ts — safe compositing onto status-bar hex base
// ---------------------------------------------------------------------------
patchFile("src/lib/nativeTheme.ts", "native-theme-safe-base", (src) => {
  return replaceOnce(
    src,
    `      flattenThemeColor(color, colors["--color-screen"]),`,
    `${MARKER}
      flattenThemeColor(
        color,
        colors["--color-screen"].startsWith("#")
          ? colors["--color-screen"]
          : colors["--color-status-bar"].startsWith("#")
            ? colors["--color-status-bar"]
            : "#000000",
      ),`,
    "nativeTheme.ts flattenThemeColor base",
  );
});

// ---------------------------------------------------------------------------
// Hook 5: src/lib/useMobileNavigationTheme.ts — transparent stack background on Android
// ---------------------------------------------------------------------------
patchFile("src/lib/useMobileNavigationTheme.ts", "nav-theme-transparent-android", (src) => {
  let out = replaceOnce(
    src,
    `import { useMemo } from "react";`,
    `${MARKER}
import { useMemo } from "react";
import { Platform } from "react-native";`,
    "useMobileNavigationTheme Platform import",
  );

  out = replaceOnce(
    out,
    `background: variables[surface === "sidebar" ? "--color-drawer" : "--color-screen"],`,
    `background:
          Platform.OS === "android"
            ? "transparent"
            : variables[surface === "sidebar" ? "--color-drawer" : "--color-screen"],`,
    "useMobileNavigationTheme background",
  );

  return out;
});

// ---------------------------------------------------------------------------
// Hook 6: src/lib/androidNavigationStyle.ts — default to floating glass nav bar
// ---------------------------------------------------------------------------
patchFile("src/lib/androidNavigationStyle.ts", "android-floating-dock-default", (src) => {
  return replaceOnce(
    src,
    `  return (
    preference ??
    (manufacturer?.toLowerCase() === "samsung" || previewEnabled ? "one-ui" : "material")
  );`,
    `${MARKER}
  void manufacturer;
  void previewEnabled;
  return preference ?? "one-ui";`,
    "androidNavigationStyle default to floating dock",
  );
});

// ---------------------------------------------------------------------------
// Hook 7: createWorkspaceStackNavigator.android.tsx — every screen gets bloom backdrop
// ---------------------------------------------------------------------------
patchFile(
  "src/features/layout/createWorkspaceStackNavigator.android.tsx",
  "android-stack-screen-backdrop",
  (src) => {
    let out = replaceOnce(
      src,
      `import { BottomSheetContext } from "../../components/ui/BottomSheetContext";`,
      `${MARKER}
import { BottomSheetContext } from "../../components/ui/BottomSheetContext";
import { LiquidGlassBackdrop } from "../../liquid-glass/LiquidGlassBackdrop";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
      "createWorkspaceStackNavigator imports",
    );

    out = replaceOnce(
      out,
      `function WorkspaceStackNavigator({`,
      `function LiquidGlassRouteFrame(props: { readonly children: React.ReactNode }) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  return (
    <LiquidGlassBackdrop
      dark={themeAppearance === "dark"}
      accentColor={themeVariables["--color-primary"]}
    >
      {props.children}
    </LiquidGlassBackdrop>
  );
}

function WorkspaceStackNavigator({`,
      "createWorkspaceStackNavigator helper",
    );

    out = replaceOnce(
      out,
      `                ...(descriptor.options.presentation === "formSheet"
                  ? {
                      render: () => (
                        <BottomSheetContext value>
                          <RoutedFormSheetContext value>
                            {descriptor.render()}
                          </RoutedFormSheetContext>
                        </BottomSheetContext>
                      ),
                    }
                  : undefined),`,
      `                render: () =>
                  descriptor.options.presentation === "formSheet" ? (
                    <BottomSheetContext value>
                      <RoutedFormSheetContext value>
                        <LiquidGlassRouteFrame>{descriptor.render()}</LiquidGlassRouteFrame>
                      </RoutedFormSheetContext>
                    </BottomSheetContext>
                  ) : (
                    <LiquidGlassRouteFrame>{descriptor.render()}</LiquidGlassRouteFrame>
                  ),`,
      "createWorkspaceStackNavigator wrap descriptor.render",
    );

    return out;
  },
);

// ---------------------------------------------------------------------------
// Hook 8: src/components/ui/GlassSurface.tsx — route Android to GPU LiquidGlassSurface
// ---------------------------------------------------------------------------
patchFile("src/components/ui/GlassSurface.tsx", "glass-surface-android-native", (src) => {
  let out = replaceOnce(
    src,
    `import { GlassBackdrop } from "./GlassBackdrop";`,
    `${MARKER}
import { GlassBackdrop } from "./GlassBackdrop";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import type { GlassLookName } from "../../liquid-glass/nativeViews";`,
    "GlassSurface imports",
  );

  out = replaceOnce(
    out,
    `  readonly fallbackClassName?: string;
}`,
    `  readonly fallbackClassName?: string;
  readonly androidLook?: GlassLookName;
  readonly androidCornerRadius?: number;
  readonly androidAccentColor?: string | null;
  readonly androidAccentOpacity?: number | null;
}`,
    "GlassSurface props",
  );

  out = replaceOnce(
    out,
    `  fallbackClassName,
  className,`,
    `  fallbackClassName,
  androidLook,
  androidCornerRadius,
  androidAccentColor,
  androidAccentOpacity,
  className,`,
    "GlassSurface destructuring",
  );

  out = replaceOnce(
    out,
    `  return (
    <View
      {...props}
      ref={ref}
      className={cn(`,
    `  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        {...props}
        ref={ref}
        look={androidLook ?? (chrome === "none" ? "composer" : "card")}
        dark={isDarkMode}
        cornerRadius={androidCornerRadius}
        accentColor={androidAccentColor}
        accentOpacity={androidAccentOpacity}
        drawRim
        style={[
          {
            borderRadius: androidCornerRadius ?? MOBILE_SHAPE.glass,
            overflow: "hidden",
          },
          style,
        ]}
      >
        {children}
      </LiquidGlassSurface>
    );
  }

  return (
    <View
      {...props}
      ref={ref}
      className={cn(`,
    "GlassSurface Android branch",
  );

  return out;
});

// ---------------------------------------------------------------------------
// Hook 9: src/components/ComposerSurface.tsx — frosted liquid glass input capsule
// ---------------------------------------------------------------------------
patchFile("src/components/ComposerSurface.tsx", "composer-surface-liquid-glass", (src) => {
  let out = replaceOnce(
    src,
    `import { GlassSurface } from "./ui/GlassSurface";`,
    `${MARKER}
import { GlassSurface } from "./ui/GlassSurface";`,
    "ComposerSurface marker",
  );

  out = replaceOnce(
    out,
    `      <AnimatedGlassSurface
        chrome="none"
        fallbackColor={colors["--color-composer-surface"]}
        fallbackClassName="border border-composer-border"`,
    `      <AnimatedGlassSurface
        chrome="none"
        androidLook="composer"
        androidCornerRadius={targetBorderRadius}
        androidAccentColor={props.tone === "warning" ? colors["--color-warning-foreground"] : null}
        androidAccentOpacity={props.tone === "warning" ? 0.16 : null}
        fallbackColor={colors["--color-composer-surface"]}
        fallbackClassName="border border-composer-border"`,
    "ComposerSurface androidLook",
  );

  if (out.includes(`className={props.tone === "warning" ? "bg-warning" : undefined}`)) {
    out = replaceOnce(
      out,
      `className={props.tone === "warning" ? "bg-warning" : undefined}`,
      `className={Platform.OS !== "android" && props.tone === "warning" ? "bg-warning" : undefined}`,
      "ComposerSurface preserve Android glass under warning tone",
    );
  }

  return out;
});

// ---------------------------------------------------------------------------
// Hook 10: src/components/ui/Notice.tsx — enable glass on Android floating notices
// ---------------------------------------------------------------------------
patchFile("src/components/ui/Notice.tsx", "notice-android-glass", (src) => {
  return replaceOnce(
    src,
    `  if (props.floating && Platform.OS === "ios")`,
    `${MARKER}
  if (props.floating && (Platform.OS === "ios" || Platform.OS === "android"))`,
    "Notice floating Android glass",
  );
});

// ---------------------------------------------------------------------------
// Hook 11: ListSection / ListRow / ListChoiceRow / ListActionRow — Jarvoice Glass Cards
// (Preserves 100% of existing Settings & list layouts untouched!)
// ---------------------------------------------------------------------------
patchFile("src/components/ui/ListSection.tsx", "list-section-glass-card", (src) => {
  let out = replaceOnce(
    src,
    `import { AppText as Text } from "./AppText";`,
    `${MARKER}
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { AppText as Text } from "./AppText";`,
    "ListSection imports",
  );

  out = replaceOnce(
    out,
    `export function ListSection(props: {
  readonly title?: string;
  readonly titleIcon?: ReactNode;
  readonly trailing?: ReactNode;
  readonly children: ReactNode;
  readonly footer?: string;
}) {
  return (`,
    `export function ListSection(props: {
  readonly title?: string;
  readonly titleIcon?: ReactNode;
  readonly trailing?: ReactNode;
  readonly children: ReactNode;
  readonly footer?: string;
}) {
  const { themeAppearance } = useAppearancePreferences();
  const cardRadius = LIST_SECTION_RADIUS;
  return (`,
    "ListSection appearance hook",
  );

  out = replaceOnce(
    out,
    `      <View
        className="overflow-hidden border-continuous bg-grouped-card"
        style={{ borderRadius: LIST_SECTION_RADIUS }}
      >
        {props.children}
      </View>`,
    `      {Platform.OS === "android" ? (
        <LiquidGlassSurface
          look="card"
          dark={themeAppearance === "dark"}
          cornerRadius={cardRadius}
        >
          {props.children}
        </LiquidGlassSurface>
      ) : (
        <View
          className="overflow-hidden border-continuous bg-grouped-card"
          style={{ borderRadius: cardRadius }}
        >
          {props.children}
        </View>
      )}`,
    "ListSection Android LiquidGlassSurface card",
  );

  return out;
});

patchFile("src/components/ui/ListRow.tsx", "list-row-transparent-android", (src) => {
  return replaceOnce(
    src,
    `className="bg-grouped-card"`,
    `${MARKER}
      className={Platform.OS === "android" ? "bg-transparent" : "bg-grouped-card"}`,
    "ListRow transparent on Android glass card",
  );
});

patchFile("src/components/ui/ListChoiceRow.tsx", "list-choice-row-transparent-android", (src) => {
  return replaceOnce(
    src,
    `className={cn("bg-grouped-card", props.separated && "border-t border-border-subtle")}`,
    `${MARKER}
      className={cn(
        Platform.OS === "android" ? "bg-transparent" : "bg-grouped-card",
        props.separated && "border-t border-border-subtle",
      )}`,
    "ListChoiceRow transparent on Android glass card",
  );
});

patchFile("src/components/ui/ListActionRow.tsx", "list-action-row-transparent-android", (src) => {
  return replaceOnce(
    src,
    `className="bg-grouped-card"`,
    `${MARKER}
      className={Platform.OS === "android" ? "bg-transparent" : "bg-grouped-card"}`,
    "ListActionRow transparent on Android glass card",
  );
});

// ---------------------------------------------------------------------------
// Hook 12: ScreenContent.tsx — continuous backdrop without opaque slab wrapper
// ---------------------------------------------------------------------------
patchFile("src/components/ui/ScreenContent.tsx", "screen-content-transparent-glass", (src) => {
  return replaceOnce(
    src,
    `  return (
    <View className={fitToContents ? "shrink bg-header" : "flex-1 bg-header"}>
      <View
        className={\`overflow-hidden rounded-t-[28px] \${SURFACE_CLASS_NAMES[surface]}\`}
        collapsable={false}
        onLayout={onLayout}
        style={{
          flexShrink: 1,
          flexGrow: fitToContents ? 0 : 1,
          flexBasis: fitToContents ? "auto" : 0,
          marginHorizontal: (insetHorizontal ?? layout.usesSplitView) ? 4 : 0,
        }}
      >
        {children}
      </View>
    </View>
  );`,
    `${MARKER}
  return (
    <View className={fitToContents ? "shrink bg-transparent" : "flex-1 bg-transparent"}>
      <View
        className={\`overflow-hidden \${SURFACE_CLASS_NAMES[surface]}\`}
        collapsable={false}
        onLayout={onLayout}
        style={{
          flexShrink: 1,
          flexGrow: fitToContents ? 0 : 1,
          flexBasis: fitToContents ? "auto" : 0,
          marginHorizontal: (insetHorizontal ?? layout.usesSplitView) ? 4 : 0,
        }}
      >
        {children}
      </View>
    </View>
  );`,
    "ScreenContent Android continuous backdrop",
  );
});

// ---------------------------------------------------------------------------
// Hook 13: Transparent Android app bars and consistent shared-slot title
// ---------------------------------------------------------------------------
patchFile("src/components/ui/NativeAppBar.android.tsx", "native-app-bar-transparent", (src) => {
  return replaceOnce(
    src,
    `containerColor: colors["--color-header"],`,
    `${MARKER}
          containerColor: "#00000000",`,
    "NativeAppBar transparent container",
  );
});

patchFile("src/features/layout/workspace/SharedSlotTitle.tsx", "android-shared-tab-title", (src) => {
  const out = replaceOnce(src, 'import { msg, useGT, useMessages }',
    `${MARKER}\nimport { msg, useGT, useMessages }`, "SharedSlotTitle import");
  return replaceOnce(
    out,
    `      className="font-t3-bold text-foreground"
      style={{ fontSize: 20 * scale, letterSpacing: -0.4 * scale }}`,
    `      textRole={Platform.OS === "android" ? "title" : undefined}
      className={Platform.OS === "android" ? "text-header-foreground" : "font-t3-bold text-foreground"}
      style={Platform.OS === "android" ? undefined : { fontSize: 20 * scale, letterSpacing: -0.4 * scale }}`,
    "SharedSlotTitle Android toolbar typography",
  );
});

// ---------------------------------------------------------------------------
// Hook 14: SearchField.tsx, Chip.tsx, ControlPill.tsx — frosted glass controls
// ---------------------------------------------------------------------------
patchFile("src/components/ui/SearchField.tsx", "search-field-glass-input", (src) => {
  let out = replaceOnce(
    src,
    `import { SymbolView } from "./AppSymbol";`,
    `${MARKER}
import { Platform } from "react-native";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { SymbolView } from "./AppSymbol";`,
    "SearchField imports",
  );

  out = replaceOnce(
    out,
    `  const { scale, mediumIconSize } = useAndroidControlSizing();`,
    `  const { scale, mediumIconSize } = useAndroidControlSizing();
  const { themeAppearance } = useAppearancePreferences();`,
    "SearchField appearance hook",
  );

  out = replaceOnce(
    out,
    `  return (
    <View
      className="min-w-0 flex-1 flex-row items-center rounded-full border border-input-border bg-input"
      style={{
        minHeight: Math.max(48, 42 * scale),
        gap: 7 * scale,
        paddingHorizontal: 10.5 * scale,
      }}
    >`,
    `  const inner = (
    <View
      className={
        Platform.OS === "android"
          ? "min-w-0 flex-1 flex-row items-center"
          : "min-w-0 flex-1 flex-row items-center rounded-full border border-input-border bg-input"
      }
      style={{
        minHeight: Math.max(48, 42 * scale),
        gap: 7 * scale,
        paddingHorizontal: 12 * scale,
      }}
    >`,
    "SearchField open wrapper",
  );

  out = replaceOnce(
    out,
    `      ) : null}
    </View>
  );
}`,
    `      ) : null}
    </View>
  );
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        look="input"
        dark={themeAppearance === "dark"}
        cornerRadius={999}
        style={{ flex: 1, minWidth: 0 }}
      >
        {inner}
      </LiquidGlassSurface>
    );
  }
  return inner;
}`,
    "SearchField close wrapper",
  );

  return out;
});

patchFile("src/components/ui/Chip.tsx", "chip-android-glass", (src) => {
  let out = replaceOnce(
    src,
    `import { Pressable, View } from "react-native";`,
    `${MARKER}
import { Platform, Pressable, View } from "react-native";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";`,
    "Chip imports",
  );

  out = replaceOnce(
    out,
    `  const small = props.size === "small";`,
    `  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const dark = (props.colorScheme ?? themeAppearance) === "dark";
  const small = props.size === "small";`,
    "Chip appearance",
  );

  out = replaceOnce(
    out,
    `  const iconColor = props.selected ? "accent-primary-foreground" : "accent-icon-muted";`,
    `  const selectedForeground = Platform.OS === "android" ? "accent-foreground" : "accent-primary-foreground";
  const iconColor = props.selected ? selectedForeground : "accent-icon-muted";`,
    "Chip Android selected icon color",
  );

  out = replaceOnce(
    out,
    `          props.selected ? "text-primary-foreground" : "text-foreground-muted",`,
    `          props.selected
            ? Platform.OS === "android"
              ? "text-foreground"
              : "text-primary-foreground"
            : "text-foreground-muted",`,
    "Chip Android selected text color",
  );

  out = replaceOnce(
    out,
    `    ) : (
      <View
        className={cn(
          layout,
          props.selected ? "bg-primary" : small ? "bg-grouped-card" : "bg-subtle",
        )}
      >
        {content}
      </View>
    );`,
    `    ) : Platform.OS === "android" ? (
      <LiquidGlassSurface
        look={props.selected ? "primary" : "tonal"}
        dark={dark}
        cornerRadius={999}
        accentColor={props.selected ? themeVariables["--color-primary"] : null}
        accentOpacity={props.selected ? 0.28 : null}
      >
        <View className={layout}>{content}</View>
      </LiquidGlassSurface>
    ) : (
      <View
        className={cn(
          layout,
          props.selected ? "bg-primary" : small ? "bg-grouped-card" : "bg-subtle",
        )}
      >
        {content}
      </View>
    );`,
    "Chip Android LiquidGlassSurface",
  );

  return out;
});

patchFile("src/components/ui/ControlPill.tsx", "control-pill-android-glass", (src) => {
  let out = replaceOnce(
    src,
    `import { useAndroidControlSizing } from "./useAndroidControlSizing";`,
    `${MARKER}
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAndroidControlSizing } from "./useAndroidControlSizing";`,
    "ControlPill imports",
  );

  out = replaceOnce(
    out,
    `  const variant = props.variant ?? "circle";`,
    `  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const dark = themeAppearance === "dark";
  const variant = props.variant ?? "circle";`,
    "ControlPill appearance",
  );

  out = replaceOnce(
    out,
    `        : "accent-primary-foreground"`,
    `        : Platform.OS === "android"
          ? "accent-foreground"
          : "accent-primary-foreground"`,
    "ControlPill Android primary icon tint",
  );

  out = replaceOnce(
    out,
    `        : "text-primary-foreground"`,
    `        : Platform.OS === "android"
          ? "text-foreground"
          : "text-primary-foreground"`,
    "ControlPill Android primary label color",
  );

  out = replaceOnce(
    out,
    `  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityRole="button"
      onPress={props.onPress}
      disabled={props.disabled}
      className={containerClassName}
    >
      {props.iconNode ? (
        <View className="h-4 w-4 items-center justify-center">{props.iconNode}</View>
      ) : props.icon ? (
        <SymbolView
          name={props.icon}
          size={smallIconSize}
          tintColorClassName={iconTintClassName}
          type="monochrome"
        />
      ) : null}
      {props.label ? <Text className={labelClassName}>{props.label}</Text> : null}
    </Pressable>
  );`,
    `  const innerContent = (
    <>
      {props.iconNode ? (
        <View className="h-4 w-4 items-center justify-center">{props.iconNode}</View>
      ) : props.icon ? (
        <SymbolView
          name={props.icon}
          size={smallIconSize}
          tintColorClassName={iconTintClassName}
          type="monochrome"
        />
      ) : null}
      {props.label ? <Text className={labelClassName}>{props.label}</Text> : null}
    </>
  );

  if (Platform.OS === "android") {
    const glassLook = variant === "primary" ? "primary" : "tonal";
    const accentColor =
      variant === "danger"
        ? themeVariables["--color-danger-foreground"]
        : variant === "primary"
          ? themeVariables["--color-primary"]
          : null;
    return (
      <Pressable
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        accessibilityRole="button"
        onPress={props.onPress}
        disabled={props.disabled}
        style={props.disabled ? { opacity: 0.4 } : undefined}
      >
        <LiquidGlassSurface
          look={glassLook}
          dark={dark}
          cornerRadius={999}
          accentColor={accentColor}
          accentOpacity={accentColor ? 0.24 : null}
        >
          <View
            className={cn(
              isCircle
                ? "h-11 w-11 items-center justify-center"
                : variant === "primary"
                  ? "h-11 flex-row items-center justify-center gap-2 px-5"
                  : "h-11 flex-row items-center justify-center gap-2 px-3.5",
              props.className,
              "border-0 bg-transparent shadow-none",
            )}
          >
            {innerContent}
          </View>
        </LiquidGlassSurface>
      </Pressable>
    );
  }

  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityRole="button"
      onPress={props.onPress}
      disabled={props.disabled}
      className={containerClassName}
    >
      {innerContent}
    </Pressable>
  );`,
    "ControlPill Android LiquidGlassSurface",
  );

  return out;
});

// ---------------------------------------------------------------------------
// Hook 15: AndroidWorkspaceNavigation.android.tsx — BitChord Floating Liquid Glass Dock!
// ---------------------------------------------------------------------------
patchFile(
  "src/features/layout/workspace/AndroidWorkspaceNavigation.android.tsx",
  "android-floating-glass-dock",
  (src) => {
    let out = replaceOnce(
      src,
      `import { useNavigationTabOrder, useHiddenNavigationTabs } from "./navigation-tabs";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import {
  FLOATING_TABS,
  floatingTabsBarWidth,
  floatingTabsMetrics,
} from "./floating-workspace-tabs";`,
      `${MARKER}
import {
  useEnabledNavigationTabs,
  useNavigationTabOrder,
  useHiddenNavigationTabs,
} from "./navigation-tabs";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import {
  FLOATING_TABS,
  floatingTabsBarWidth,
  floatingTabsMetrics,
} from "./floating-workspace-tabs";
import { LiquidGlassDock } from "../../../liquid-glass/LiquidGlassDock";
import { NativeLiquidGlassDockView } from "../../../liquid-glass/nativeViews";`,
      "AndroidWorkspaceNavigation imports",
    );

    out = replaceOnce(
      out,
      `  return (
    <View
      style={
        // The rail draws its own surface and pads the system bars; while open it spans the
        // workspace, so the rest of it must stay transparent.
        rail
          ? { flex: 1 }
          : floating
            ? undefined
            : { backgroundColor: containerColor, paddingBottom: insets.bottom }
      }
    >`,
      `  const handleTabSelection = (tab: AndroidWorkspaceNavigationTab) => {
    Keyboard.dismiss();
    if (tab !== "settings") workspace.dispatch({ type: "select", tab });
    const rootState = rootNavigationRef.getRootState();
    const alreadyHome =
      tab !== "settings" &&
      rootState?.routes.length === 1 &&
      rootState.routes[0]?.name === "Home";
    if (root && rootState && !alreadyHome) {
      navigation.dispatch({
        ...CommonActions.reset(
          androidWorkspaceTabNavigationState(rootState, tab, layout.usesSplitView),
        ),
        target: root.key,
      });
    }
    props.onSelect?.();
  };

  if (!rail && NativeLiquidGlassDockView) {
    const dark = themeAppearance === "dark";
    return (
      <View style={floating ? undefined : { paddingBottom: insets.bottom }}>
        <LiquidGlassDock
          tabs={tabs}
          tabTitles={Object.fromEntries(tabs.map((tab) => [tab, m(TAB_TITLES[tab])]))}
          selectedTab={selectedTab}
          dark={dark}
          floating={floating}
          textScale={scale}
          selectedColor={dark ? "#F5F7FA" : "#181B20"}
          unselectedColor={dark ? "rgba(240, 242, 245, 0.62)" : "rgba(24, 27, 32, 0.56)"}
          accentColor={colors["--color-primary"]}
          onTabSelected={(tab) => handleTabSelection(tab as AndroidWorkspaceNavigationTab)}
          style={
            floating
              ? {
                  width: metrics.pill + 2 * FLOATING_TABS.shadow,
                  height: metrics.height + 2 * FLOATING_TABS.shadow,
                }
              : { height: 74 * Math.max(1, scale), width: "100%" }
          }
        />
      </View>
    );
  }

  return (
    <View
      style={
        // The rail draws its own surface and pads the system bars; while open it spans the
        // workspace, so the rest of it must stay transparent.
        rail
          ? { flex: 1 }
          : floating
            ? undefined
            : { backgroundColor: containerColor, paddingBottom: insets.bottom }
      }
    >`,
      "AndroidWorkspaceNavigation LiquidGlassDock branch",
    );

    out = replaceOnce(
      out,
      `<View style={floating ? undefined : { paddingBottom: insets.bottom }}>`,
      `<View
        style={
          floating
            ? props.reserveComposeSlot
              ? { alignSelf: "flex-start" }
              : { alignSelf: "center" }
            : { paddingBottom: insets.bottom }
        }
      >`,
      "AndroidWorkspaceNavigation align glass dock",
    );

    out = replaceOnce(
      out,
      `  readonly rail?: boolean;`,
      `  readonly rail?: boolean;
  readonly reserveComposeSlot?: boolean;`,
      "AndroidWorkspaceNavigation compose slot prop",
    );

    out = replaceOnce(
      out,
      `  const insets = useSafeAreaInsets();
  return (
    <View
      pointerEvents="box-none"`,
      `  const insets = useSafeAreaInsets();
  const settingsOpen = useAndroidWorkspaceRoot()?.settingsOpen ?? false;
  const enabledTabs = useEnabledNavigationTabs();
  const { hasConnections } = useWorkspaceConnectionState();
  const reserveComposeSlot = hasConnections && (settingsOpen || enabledTabs.length > 0);
  return (
    <View
      pointerEvents="box-none"`,
      "FloatingWorkspaceTabs compose visibility",
    );

    out = replaceOnce(
      out,
      `        left: Math.max(insets.left, FLOATING_TABS.edge) - FLOATING_TABS.shadow,
        right: 0,`,
      `        left: Math.max(insets.left, FLOATING_TABS.edge) - FLOATING_TABS.shadow,
        right: NativeLiquidGlassDockView && !reserveComposeSlot
          ? Math.max(insets.right, FLOATING_TABS.edge) - FLOATING_TABS.shadow
          : 0,`,
      "FloatingWorkspaceTabs center within pane",
    );

    out = replaceOnce(
      out,
      `      <AndroidWorkspaceNavigation {...props} floating />`,
      `      <AndroidWorkspaceNavigation {...props} floating reserveComposeSlot={reserveComposeSlot} />`,
      "FloatingWorkspaceTabs pass compose visibility",
    );

    return out;
  },
);

// ---------------------------------------------------------------------------
// Hook 16: ThreadFeed.tsx — Liquid Glass user message bubbles on Android
// ---------------------------------------------------------------------------
patchFile("src/features/home/HomeScreen.tsx", "android-thread-row-layout", (src) => {
  const out = replaceOnce(src, 'import { THREAD_LIST_ROW_LAYOUT }',
    `${MARKER}\nimport { THREAD_LIST_ROW_LAYOUT }`, "HomeScreen animation import");
  return replaceOnce(
    out,
    `                itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}`,
    `                itemLayoutAnimation={Platform.OS === "android" ? undefined : THREAD_LIST_ROW_LAYOUT}`,
    "HomeScreen keep recycled Android rows at their measured positions",
  );
});

patchFile("src/features/threads/ThreadFeed.tsx", "incremental-wide-markdown", (src) => {
  let out = replaceOnce(src,
    'import { hasWideMarkdownBlock } from "../../lib/wideMarkdownBlocks";',
    'import { hasWideMarkdownBlock } from "../../lib/wideMarkdownBlocks";\nimport { createWideMarkdownDetector } from "../../liquid-glass/wideMarkdownLayout";',
    "streaming layout import");
  out = replaceOnce(out, "memo(function ThreadFeed(props: ThreadFeedProps) {",
    "memo(function ThreadFeed(props: ThreadFeedProps) {\n  const [isWideMarkdown] = useState(() => createWideMarkdownDetector(WIDE_MARKDOWN_BLOCK_OPTIONS));",
    "per-feed layout checkpoint");
  out = replaceOnce(out, "    /** The fold row of the turn",
    "    readonly isWideMarkdown: ReturnType<typeof createWideMarkdownDetector>;\n    /** The fold row of the turn",
    "feed row layout detector type");
  out = replaceOnce(out, "{renderFeedEntry(info, {", "{renderFeedEntry(info, {\n            isWideMarkdown,",
    "feed row layout detector");
  return replaceOnce(out, "    const hasWideBlock = hasWideMarkdownBlock(renderedText, WIDE_MARKDOWN_BLOCK_OPTIONS);",
    "    const hasWideBlock = props.isWideMarkdown(renderedText, message.streaming === true);", "streaming layout check");
}, 'import { createWideMarkdownDetector }');

patchFile("src/features/threads/ThreadFeed.tsx", "thread-feed-glass-user-bubble", (src) => {
  let out = replaceOnce(
    src,
    `import { cn } from "../../lib/cn";`,
    `${MARKER}
import { cn } from "../../lib/cn";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";`,
    "ThreadFeed import LiquidGlassSurface",
  );

  // Wrap Android user bubble container in LiquidGlassSurface(look="bubble", cornerRadius=20)
  out = replaceOnce(
    out,
    `          {hasBubble ? (
            <View
              className="min-w-0 rounded-[20px]"
              style={{
                backgroundColor: voiceOnly ? undefined : userBubbleColor,
                maxWidth: props.duoColumns ? "85%" : props.userBubbleMaxWidth,
                ...(!bubbleBodyVisible
                  ? null
                  : hasReviewCommentContext
                    ? { width: props.reviewCommentBubbleWidth }
                    : hasWideBlock || foldExpanded
                      ? { width: props.duoColumns ? "85%" : props.userBubbleMaxWidth }
                      : null),
              }}
            >`,
    `          {hasBubble ? (
            <LiquidGlassSurface
              look="bubble"
              dark={props.themeAppearance === "dark"}
              cornerRadius={20}
              enabled={Platform.OS === "android" && !voiceOnly}
              style={{
                minWidth: 0,
                borderRadius: 20,
                backgroundColor: Platform.OS === "android" || voiceOnly ? undefined : userBubbleColor,
                maxWidth: props.duoColumns ? "85%" : props.userBubbleMaxWidth,
                ...(!bubbleBodyVisible
                  ? null
                  : hasReviewCommentContext
                    ? { width: props.reviewCommentBubbleWidth }
                    : hasWideBlock || foldExpanded
                      ? { width: props.duoColumns ? "85%" : props.userBubbleMaxWidth }
                      : null),
              }}
            >`,
    "ThreadFeed open user bubble",
  );

  // Close the matching </View> right after user bubble children. Let's anchor safely on the
  // exact closing sequence right after bubbleBodyVisible!
  const openIdx = out.indexOf(`<LiquidGlassSurface\n              look="bubble"`);
  if (openIdx === -1) throw new Error("ThreadFeed: failed to locate inserted LiquidGlassSurface");
  // Find the matching </View> before `) : null}` that closes `{hasBubble ? (`
  const closeAnchor = `            </View>
          ) : null}`;
  const closeIdx = out.indexOf(closeAnchor, openIdx);
  if (closeIdx === -1) {
    throw new Error("ThreadFeed: failed to locate closing </View> for user bubble");
  }
  out =
    out.slice(0, closeIdx) +
    `            </LiquidGlassSurface>
          ) : null}` +
    out.slice(closeIdx + closeAnchor.length);

  return out;
});

// Keep the live source below both the floating oval header and floating dock in the same route host.
patchFile("src/features/layout/workspace/WorkspaceRootScreen.android.tsx", "android-workspace-live-glass-source", (src) => {
  let out = replaceOnce(
    src,
    `import { useGT } from "gt-react-native";`,
    `${MARKER}
import { LiquidGlassSource } from "../../../liquid-glass/LiquidGlassSource";
import { useGT } from "gt-react-native";`,
    "workspace live glass import",
  );
  out = replaceOnce(
    out,
    `        {enabled.length === 0 ? (
          <SafeAreaInsetsContext value={paneInsets}>
            {layout.usesSplitView ? <View className="flex-1 bg-screen" /> : <WorkspaceNoTabs />}
          </SafeAreaInsetsContext>
        ) : (
          <WorkspaceAppBarScope enabled={!layout.usesSplitView}>
            <SafeAreaInsetsContext value={paneInsets}>
              <WorkspaceTabPanes`,
    `        <WorkspaceAppBarScope enabled={!layout.usesSplitView && enabled.length > 0}>
          <LiquidGlassSource style={{ flex: 1 }}>
            {enabled.length === 0 ? (
              <SafeAreaInsetsContext value={paneInsets}>
                {layout.usesSplitView ? <View className="flex-1 bg-screen" /> : <WorkspaceNoTabs />}
              </SafeAreaInsetsContext>
            ) : (
              <SafeAreaInsetsContext value={paneInsets}>
                <WorkspaceTabPanes`,
    "workspace floating header scope and content source",
  );
  out = replaceOnce(
    out,
    `              />
            </SafeAreaInsetsContext>
          </WorkspaceAppBarScope>
        )}`,
    `                />
              </SafeAreaInsetsContext>
            )}
          </LiquidGlassSource>
        </WorkspaceAppBarScope>`,
    "workspace close outer app bar scope and source before dock",
  );
  return out;
});

patchFile("src/features/threads/ThreadDetailScreen.tsx", "android-thread-live-glass-source", (src) => {
  let out = `${MARKER}
import { LiquidGlassSource } from "../../liquid-glass/LiquidGlassSource";
${src}`;
  out = replaceOnce(
    out,
    `      ) : showContent ? (
        <View
          style={{ flex: 1 }}
          onTouchStart={handleFeedTouchStart}`,
    `      ) : showContent ? (
        <LiquidGlassSource
          style={{ flex: 1 }}
          onTouchStart={handleFeedTouchStart}`,
    "thread feed content before the composer",
  );
  return replaceOnce(
    out,
    `          </RenderErrorBoundary>
        </View>
      ) : (
        <View className="flex-1" />`,
    `          </RenderErrorBoundary>
        </LiquidGlassSource>
      ) : (
        <View className="flex-1" />`,
    "thread composer outside the source",
  );
});

// The Settings and split-view Usage docks live beside the navigator, outside the route's backdrop.
patchFile("src/features/layout/AdaptiveWorkspaceLayout.tsx", "android-settings-live-glass-source", (src) => {
  let out = replaceOnce(
    src,
    `import { SettingsWorkspaceLayout } from "../settings/SettingsWorkspaceLayout";`,
    `${MARKER}
import { LiquidGlassSource } from "../../liquid-glass/LiquidGlassSource";
import { SettingsWorkspaceLayout } from "../settings/SettingsWorkspaceLayout";`,
    "adaptive workspace glass import",
  );
  return replaceOnce(
    out,
    `                  <View className="flex-1">
                    <PaneContext value="content">
                      <SettingsWorkspaceLayout>{children}</SettingsWorkspaceLayout>
                    </PaneContext>
                  </View>`,
    `                  <LiquidGlassSource
                    enabled={floatingTabsEnabled && (compactAndroidSettings || (layout.usesSplitView && workspacePage))}
                    style={{ flex: 1 }}
                  >
                    <PaneContext value="content">
                      <SettingsWorkspaceLayout>{children}</SettingsWorkspaceLayout>
                    </PaneContext>
                  </LiquidGlassSource>`,
    "settings content below its floating dock",
  );
});

patchFile("src/components/ui/RadioIndicator.android.tsx", "android-glass-radio-indicator", (src) => {
  let out = replaceOnce(
    src,
    'import { cn } from "../../lib/cn";',
    MARKER + '\nimport { cn } from "../../lib/cn";',
    "radio glass marker",
  );
  out = replaceOnce(
    out,
    'selected ? "border-primary-text" : "border-foreground-muted",',
    'selected ? "border-foreground" : "border-foreground-muted",',
    "radio monochrome border",
  );
  return replaceOnce(
    out,
    '<View className="size-2.5 rounded-full bg-primary-text" />',
    '<View className="size-2.5 rounded-full bg-foreground" />',
    "radio monochrome dot",
  );
});

patchFile("src/features/usage/UsageRouteScreen.tsx", "android-glass-usage-charts", (src) => {
  let out = replaceOnce(
    src,
    'import { UsageDailyChart } from "./UsageDailyChart";',
    MARKER + '\nimport { UsageCard } from "./UsageCard";\nimport { UsageDailyChart } from "./UsageDailyChart";',
    "usage chart glass card import",
  );
  out = replaceRegexOnce(
    out,
    /<View className="w-72 gap-4 rounded-\[24px\] border-continuous bg-grouped-card p-4">(\s+<UsageSummary merged=\{merged\} metric=\{metric\} \/>\s+<UsageRows entries=\{merged\.providers\} metric=\{metric\} \/>\s+)<\/View>/,
    '<UsageCard className="w-72 gap-4">$1</UsageCard>',
    "wide usage summary glass card",
  );
  out = replaceRegexOnce(
    out,
    /<View\s+className=\{[^}\n]*gap-4 rounded-\[24px\] border-continuous bg-grouped-card p-4[^\n]+\}\s*>/,
    '<UsageCard className={cn("gap-4", props.fill && "flex-1")}>',
    "usage chart glass card",
  );
  return replaceOnce(
    out,
    "    </View>\n  );\n}\n\nfunction sessionLabel",
    "    </UsageCard>\n  );\n}\n\nfunction sessionLabel",
    "usage chart glass card closing tag",
  );
});

patchFile("src/features/usage/UsageLimitsPooled.tsx", "android-glass-usage-limits", (src) => {
  let out = replaceRegexOnce(
    src,
    /import \{ (Linking, )?Pressable, View \} from "react-native";/,
    'import { $1Platform, Pressable, View } from "react-native";',
    "usage limits React Native imports",
  );
  out = replaceOnce(
    out,
    'import { usageProviderKind, useProviderColors } from "./usageProviders";',
    [
      MARKER,
      'import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";',
      'import { UsageCard } from "./UsageCard";',
      'import { usageProviderKind, useProviderColors } from "./usageProviders";',
    ].join("\n"),
    "usage limits glass imports",
  );
  out = replaceOnce(
    out,
    "  const [barWidth, setBarWidth] = useState(0);\n  // Each segment",
    '  const [barWidth, setBarWidth] = useState(0);\n' +
      "  const { themeAppearance } = useAppearancePreferences();\n" +
      '  const meterColor = Platform.OS === "android" ? (themeAppearance === "dark" ? "#FFFFFF" : "#181B20") : null;\n' +
      "  // Each segment",
    "usage meter appearance",
  );
  out = replaceOnce(
    out,
    "color={normalizeProviderAccentColor(single.account.accentColor) ?? color}",
    "color={meterColor ?? normalizeProviderAccentColor(single.account.accentColor) ?? color}",
    "usage single meter fill",
  );
  out = replaceOnce(
    out,
    "color={normalizeProviderAccentColor(account.accentColor) ?? color}",
    "color={meterColor ?? normalizeProviderAccentColor(account.accentColor) ?? color}",
    "usage meter fill",
  );
  out = replaceOnce(
    out,
    "const segmentColor = normalizeProviderAccentColor(account.accentColor) ?? color;",
    "const segmentColor = meterColor ?? normalizeProviderAccentColor(account.accentColor) ?? color;",
    "usage meter legend",
  );
  out = replaceRegexOnce(
    out,
    /^([ \t]*)<View\n\1  key=\{pool\.driver\}\n\1  className="gap-4 rounded-\[24px\] border-continuous bg-grouped-card p-4"\n\1>([\s\S]*?)^\1<\/View>/m,
    '$1<UsageCard\n$1  key={pool.driver}\n$1  compact={Platform.OS === "android" && !wide}\n$1  className={Platform.OS === "android" && !wide ? "gap-3" : "gap-4"}\n$1>$2$1</UsageCard>',
    "usage limits pool driver glass card",
  );
  for (const [layout, firstChild] of [
    ["gap-3", '<Text className="text-sm font-t3-medium text-foreground">{window.label}</Text>'],
    ["gap-2", '<Text className="text-sm font-t3-medium text-foreground">'],
    ["gap-3", '<Text className="text-sm font-t3-medium text-foreground">\n                  <T>Reset credits</T>'],
  ]) {
    const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const opening = '<View className="' + layout + ' rounded-[24px] border-continuous bg-grouped-card p-4">';
    const card = new RegExp("^([ \\t]*)" + escape(opening) + "(\\s+" +
      escape(firstChild) + "[\\s\\S]*?)^\\1</View>", "m");
    out = replaceRegexOnce(
      out,
      card,
      '$1<UsageCard className="' + layout + '">$2$1</UsageCard>',
      "usage limits glass card " + firstChild,
    );
  }
  const quotaOpening = '<View key={source.key} className="gap-3 rounded-[24px] bg-grouped-card p-4">';
  if (out.includes(quotaOpening)) {
    out = replaceRegexOnce(
      out,
      /^([ \t]*)<View key=\{source\.key\} className="gap-3 rounded-\[24px\] bg-grouped-card p-4">([\s\S]*?)^\1<\/View>/m,
      '$1<UsageCard key={source.key} className="gap-3">$2$1</UsageCard>',
      "usage limits http quota glass card",
    );
  }
  return out;
});

const compactUsageMarker = "/* t3-liquid-glass: compact-usage */";
patchFile("src/features/usage/UsageLimitsPooled.tsx", "android-compact-usage-limits", (src) => {
  let out = replaceOnce(
    src,
    '  const meterColor = Platform.OS === "android" ? (themeAppearance === "dark" ? "#FFFFFF" : "#181B20") : null;',
    '  const meterColor = Platform.OS === "android" ? (themeAppearance === "dark" ? "#FFFFFF" : "#181B20") : null;\n' +
      "  " + compactUsageMarker + '\n  const compact = Platform.OS === "android" && !wide;\n' +
      '  const barHeight = wide ? "h-9" : compact ? "h-6" : "h-7";',
    "compact usage meter height",
  );
  out = replaceOnce(
    out,
    'className={wide ? "h-9 min-w-0 flex-1" : "h-7 min-w-0 flex-1"}',
    'className={barHeight + " min-w-0 flex-1"}',
    "compact empty meter segment",
  );
  return replaceOnce(
    out,
    'className={wide ? "h-9 min-w-0 flex-1 rounded-md" : "h-7 min-w-0 flex-1 rounded-md"}',
    'className={barHeight + " min-w-0 flex-1 rounded-md"}',
    "compact meter segment",
  );
}, compactUsageMarker);

// Keep the controls on the existing renderer while preserving their upstream behavior.
patchFile("src/components/ui/SecretTextInput.android.tsx", "android-secret-input-glass", (src) => {
  let out = replaceOnce(src, 'import { SecretRevealButton }', `${MARKER}
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { SecretRevealButton }`, "secret input imports");
  out = replaceOnce(out, "  const theme = useUniwindTheme();", `  const theme = useUniwindTheme();
  const { themeAppearance } = useAppearancePreferences();`, "secret input theme");
  out = replaceRegexOnce(out, /    <View(\s+className=)/, `    <LiquidGlassSurface look="input" dark={themeAppearance === "dark"} cornerRadius={16}$1`, "secret input frame");
  out = replaceOnce(out, " rounded-2xl border border-input-border bg-input", "", "secret input opaque background");
  out = replaceOnce(out, "    </View>", "    </LiquidGlassSurface>", "secret input frame end");
  return out.replace("processColor, View,", "processColor,");
});

patchFile("src/components/ComposerToolbar.tsx", "android-composer-toolbar-glass", (src) => {
  const start = src.indexOf("export function ComposerToolbarButton(");
  if (start === -1) throw new Error("Missing composer toolbar button");
  const imports = replaceOnce(src.slice(0, start), 'import { cn } from "../lib/cn";', `${MARKER}
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { LiquidGlassSurface } from "../liquid-glass/LiquidGlassSurface";
import { cn } from "../lib/cn";`, "composer toolbar button imports");
  let button = replaceOnce(src.slice(start), '  const variant = props.variant ?? "default";', `  const variant = props.variant ?? "default";
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const android = Platform.OS === "android";
  const emphasized = !props.disabled && (variant === "primary" || props.active === true);`, "composer toolbar button theme");
  button = replaceOnce(button, '        variant === "primary" && "shadow-lg', '        !android && variant === "primary" && "shadow-lg', "composer toolbar button shadow");
  button = replaceRegexOnce(button, /        variant === "primary"\n          \? props.disabled/, '        android ? "border-transparent bg-transparent" : variant === "primary"\n          ? props.disabled', "composer toolbar button fill");
  button = replaceOnce(button, '        variant === "default"\n', '        !android && (variant === "default"\n', "composer toolbar button border");
  button = replaceOnce(button, '              : "border-primary-foreground/20",', '              : "border-primary-foreground/20"),', "composer toolbar button border end");
  button = replaceOnce(button, '      {props.iconNode ? (', `      {android ? (
        <LiquidGlassSurface
          pointerEvents="none"
          look={emphasized ? "primary" : "tonal"}
          dark={themeAppearance === "dark"}
          cornerRadius={999}
          accentColor={variant === "danger" ? themeVariables["--color-danger-foreground"] : emphasized ? themeVariables["--color-primary"] : null}
          accentOpacity={variant === "danger" || emphasized ? 0.24 : null}
          className="absolute inset-0"
        />
      ) : null}
      {props.iconNode ? (`, "composer toolbar button glass");
  button = button.replaceAll('"accent-primary-foreground"', 'android ? "accent-foreground" : "accent-primary-foreground"');
  button = button.replaceAll('"text-primary-foreground"', 'android ? "text-foreground" : "text-primary-foreground"');
  return imports + button;
});

// This section was added upstream after the initial Glass release.
const projectRepositoriesPath = "src/features/settings/ProjectRepositoriesSection.tsx";
if (fs.existsSync(path.join(MOBILE_DIR, projectRepositoriesPath))) {
  patchFile(projectRepositoriesPath, "android-project-repository-controls", (src) => {
    let out = replaceOnce(src, 'import { Pressable } from "react-native";', `${MARKER}
import { Platform, Pressable } from "react-native";
import { Button } from "../../components/ui/Button";`, "project repository button import");
    return replaceOnce(out, 'folder.discovered === true ? undefined : (', `folder.discovered === true ? undefined : Platform.OS === "android" ? (
              <Button
                accessibilityLabel={gt\`Remove \${{ name: folder.name }} from the project\`}
                label={gt({ context: "verb, removes a folder from the project" })\`Remove\`}
                size="compact"
                tone="danger"
                disabled={!canEdit || isBusy}
                onPress={() => remove(folder)}
              />
            ) : (`, "project repository remove accessory");
  });
}

// These screens first appeared after the original Glass release.
for (const [file, name, transform] of [
  ["ReadOnlyComposerBar.tsx", "android-read-only-composer-glass", (src) => {
    let out = replaceOnce(src, 'import { View } from "react-native";', `${MARKER}
import { Platform, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`, "read-only composer imports");
    return replaceOnce(out, '  return (', `  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        look="composer"
        dark={themeAppearance === "dark"}
        cornerRadius={33}
        className="flex-row items-center gap-3 py-2 pe-2 ps-4"
      >
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return (`, "read-only composer surface");
  }],
  ["McpSignInSheet.tsx", "android-mcp-sign-in-glass", (src) => {
    let out = replaceOnce(src, 'import { ScrollView } from "react-native";', `${MARKER}
import { Platform, ScrollView } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`, "MCP sign-in imports");
    out = replaceOnce(out, '  const insets = useSafeAreaInsets();', `  const insets = useSafeAreaInsets();
  const { themeAppearance } = useAppearancePreferences();
  const android = Platform.OS === "android";`, "MCP sign-in theme");
    out = replaceOnce(out, '        className="flex-1 bg-sheet-solid"', '        className="flex-1 bg-sheet-solid android:bg-transparent"', "MCP sign-in sheet backdrop");
    out = replaceOnce(out, '        {url !== null ? (\n          <TextInput', `        {url !== null ? (
          <CallbackInput
            android={android}
            dark={themeAppearance === "dark"}`, "MCP sign-in callback input");
    return out + `
function CallbackInput({ android, dark, ...props }: React.ComponentProps<typeof TextInput> & {
  readonly android: boolean;
  readonly dark: boolean;
}) {
  if (!android) return <TextInput {...props} />;
  return (
    <LiquidGlassSurface look="input" dark={dark} cornerRadius={16}>
      <TextInput {...props} className="border-0 bg-transparent" />
    </LiquidGlassSurface>
  );
}
`;
  }],
  ["LinkedThreadSheet.tsx", "android-linked-thread-glass", (src) => {
    let out = replaceOnce(src, 'import { AppState, Pressable, ScrollView, View } from "react-native";', `${MARKER}
import { AppState, Platform, Pressable, ScrollView, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`, "linked thread imports");
    out = replaceOnce(out, '    <View className="max-w-[88%] self-end rounded-2xl bg-user-bubble px-3.5 py-2.5">', '    <LinkedUserBubble>', "linked user bubble");
    out = replaceOnce(out, '    </View>\n  ) : (\n    <SelectableMarkdownText markdown={entry.message.text}', '    </LinkedUserBubble>\n  ) : (\n    <SelectableMarkdownText markdown={entry.message.text}', "linked user bubble end");
    out = replaceOnce(out, 'className={inInspector ? "flex-1 bg-screen" : "flex-1 bg-sheet"}', 'className={inInspector ? "flex-1 bg-screen android:bg-transparent" : "flex-1 bg-sheet android:bg-transparent"}', "linked thread backdrop");
    return out + `
function LinkedUserBubble({ children }: { readonly children: React.ReactNode }) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface look="bubble" dark={themeAppearance === "dark"} cornerRadius={20}
        className="max-w-[88%] self-end px-3.5 py-2.5"
      >
        {children}
      </LiquidGlassSurface>
    );
  }
  return <View className="max-w-[88%] self-end rounded-2xl bg-user-bubble px-3.5 py-2.5">{children}</View>;
}
`;
  }],
]) {
  const relPath = "src/features/threads/" + file;
  if (fs.existsSync(path.join(MOBILE_DIR, relPath))) patchFile(relPath, name, transform);
}

const menuBackdropMarker = "/* t3-liquid-glass: menu-backdrop */";
patchFile("src/App.tsx", "app-menu-backdrop", (src) => {
  let out = replaceOnce(
    src,
    'import { LiquidGlassBackdrop } from "./liquid-glass/LiquidGlassBackdrop";',
    `${menuBackdropMarker}
import { LiquidGlassBackdrop } from "./liquid-glass/LiquidGlassBackdrop";
import { LiquidGlassMenuBackdrop } from "./liquid-glass/LiquidGlassMenuBackdrop";`,
    "root menu backdrop import",
  );
  return replaceRegexOnce(
    out,
    /^( +)(<GlobalVoiceInputControl>\n[\s\S]*?\n +<\/GlobalVoiceInputControl>)(\n +<OverlayPortalHost \/>)/m,
    (_, indent, content, portal) =>
      `${indent}<LiquidGlassMenuBackdrop>\n${indent}  ${content.replaceAll("\n", "\n  ")}\n${indent}</LiquidGlassMenuBackdrop>${portal}`,
    "navigation content before the overlay portal host",
  );
}, menuBackdropMarker);

patchFile("src/components/ui/OverlayPortal.tsx", "overlay-portal-presence", (src) =>
  replaceOnce(src, "export function OverlayPortalHost() {", `${MARKER}
function hasOverlay() {
  return snapshot.size > 0;
}

export function useHasOverlayPortal() {
  return useSyncExternalStore(subscribe, hasOverlay, hasOverlay);
}

export function OverlayPortalHost() {`, "overlay portal host"),
);

patchFile("src/components/ui/WorkspaceAppBar.android.tsx", "rounded-oval-floating-workspace-header", (src) => {
  let out = `${MARKER}
import {
  GLASS_HEADER_CONTENT_PADDING,
  LiquidGlassHeader,
} from "../../liquid-glass/LiquidGlassHeader";
import { GlassFloatingHeaderInsetContext } from "../../liquid-glass/GlassFloatingHeaderInset";
${src}`;
  out = replaceOnce(
    out,
    `export function WorkspaceAppBarScope(props: {
  readonly children: ReactNode;
  /** Off, panes draw their own bars; the children keep their place so toggling keeps their state. */
  readonly enabled?: boolean;
}) {
  const [store] = useState(createWorkspaceAppBarStore);
  const enabled = props.enabled ?? true;
  return (
    <WorkspaceAppBarStoreContext value={enabled ? store : null}>
      {enabled ? <WorkspaceAppBarHost /> : null}
      {props.children}
    </WorkspaceAppBarStoreContext>
  );
}`,
    `export function WorkspaceAppBarScope(props: {
  readonly children: ReactNode;
  /** Off, panes draw their own bars; the children keep their place so toggling keeps their state. */
  readonly enabled?: boolean;
}) {
  const [store] = useState(createWorkspaceAppBarStore);
  const enabled = props.enabled ?? true;
  const { height, paddingTop, paddingBottom } = useToolbarLayout();
  const floatingInset = enabled ? paddingTop + height + paddingBottom : 0;
  return (
    <WorkspaceAppBarStoreContext value={enabled ? store : null}>
      <GlassFloatingHeaderInsetContext value={floatingInset}>
        <View style={{ flex: 1 }}>
          {props.children}
          {enabled ? (
            <View
              pointerEvents="box-none"
              style={{ position: "absolute", top: 0, left: 0, right: 0, zIndex: 20 }}
            >
              <WorkspaceAppBarHost />
            </View>
          ) : null}
        </View>
      </GlassFloatingHeaderInsetContext>
    </WorkspaceAppBarStoreContext>
  );
}`,
    "WorkspaceAppBarScope floating overlay",
  );
  return replaceOnce(
    out,
    '<View className="bg-header" style={{ paddingTop, paddingBottom }}>\n      {searching ? (',
    '<View style={{ paddingTop, paddingBottom, paddingHorizontal: GLASS_HEADER_CONTENT_PADDING }}>\n      <LiquidGlassHeader top={paddingTop} bottom={paddingBottom} />\n      {searching ? (',
    "WorkspaceAppBar oval glass container",
  );
});

patchFile("src/components/ui/AndroidScreenHeader.android.tsx", "rounded-oval-screen-header", (src) => {
  const out = `${MARKER}
import {
  GLASS_HEADER_CONTENT_PADDING,
  LiquidGlassHeader,
} from "../../liquid-glass/LiquidGlassHeader";
${src}`;
  return replaceOnce(
    out,
    '      className="border-b border-header-border bg-header"\n      style={{\n        paddingTop,\n        paddingBottom,\n        borderBottomWidth: props.hideBottomBorder ? 0 : undefined,\n      }}\n    >',
    '      style={{ paddingTop, paddingBottom, paddingHorizontal: GLASS_HEADER_CONTENT_PADDING }}\n    >\n      <LiquidGlassHeader top={paddingTop} bottom={paddingBottom} />',
    "AndroidScreenHeader oval glass container",
  );
});

patchFile("src/components/ui/AppBar.android.tsx", "rounded-oval-search-app-bar", (src) => {
  const out = `${MARKER}
import {
  GLASS_HEADER_CONTENT_PADDING,
  LiquidGlassHeader,
} from "../../liquid-glass/LiquidGlassHeader";
${src}`;
  return replaceOnce(
    out,
    `        <View
          className="border-b border-header-border bg-header"
          // Match Material TopAppBar's 4dp icon inset on sides with an action button; pad bare field sides to 16dp.
          style={{
            paddingTop,
            paddingBottom,
            paddingStart: hasLeadingSearchControl ? 4 : 16,
            paddingEnd: hasTrailingSearchControl ? 4 : 16,
            borderBottomWidth: props.hideBottomBorder ? 0 : undefined,
          }}
        >`,
    `        <View
          style={{
            paddingTop,
            paddingBottom,
            paddingStart: GLASS_HEADER_CONTENT_PADDING + (hasLeadingSearchControl ? 4 : 16),
            paddingEnd: GLASS_HEADER_CONTENT_PADDING + (hasTrailingSearchControl ? 4 : 16),
          }}
        >
          <LiquidGlassHeader top={paddingTop} bottom={paddingBottom} />`,
    "AppBar search oval glass container",
  );
});

patchFile("src/components/ui/AndroidAnchoredMenu.android.tsx", "in-window-glass-menu", (src) => {
  let out = replaceOnce(
    src,
    'import { Pressable, ScrollView, View } from "react-native";',
    `${MARKER}
import { BackHandler, Pressable, View } from "react-native";
import { useEffect, useEffectEvent } from "react";
import { LiquidGlassMenu } from "../../liquid-glass/LiquidGlassMenu";`,
    "glass menu imports",
  );
  out = replaceOnce(out, 'import { useHardwareBack } from "../../lib/backHandler";\n', '', "native popup back handler import");
  out = replaceOnce(
    out,
    '  readonly children: ReactNode | ((open: () => void) => ReactNode);',
    '  readonly children: ReactNode | ((open: () => void, expanded: boolean) => ReactNode);',
    "controlled menu trigger",
  );
  out = replaceRegexOnce(
    out,
    /  \/\/ Only the in-window \(keyboard\) presentation needs this;[\s\S]*?^  \}\);/m,
    `  const back = useEffectEvent(() => {
    if (path.length > 0) {
      setPath((current) => current.slice(0, -1));
    } else {
      close();
    }
    return true;
  });
  const expanded = anchor !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the open overlay handles Back ahead of the underlying route or sheet
  useEffect(() => {
    if (!expanded) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => back());
    return () => subscription.remove();
  }, [expanded]);`,
    "menu back handling",
  );
  out = replaceRegexOnce(
    out,
    /  \/\/ The native popup is hosted on the trigger,[\s\S]*?^    \);\n\n/m,
    "",
    "remove native popup host",
  );
  out = replaceOnce(out, '{props.children(open)}\n          {nativePopup}', '{props.children(open, expanded)}', "expanded trigger state");
  out = replaceOnce(out, '            {stripTriggerAccessibility(props.children)}\n          </View>\n          {nativePopup}', '            {stripTriggerAccessibility(props.children)}\n          </View>', "remove pressable native popup");
  out = replaceOnce(out, 'accessibilityState={triggerState}', 'accessibilityState={{ ...triggerState, expanded }}\n          disabled={triggerState?.disabled}', "trigger state");
  return replaceRegexOnce(
    out,
    /            \{local === null \|\| !anchor\.keyboardWasVisible \? null : \([\s\S]*?^            \)\}/m,
    `            {verticalPlacement && verticalPlacement.maxHeight > 0 ? (
              <LiquidGlassMenu
                scale={scale}
                style={{ position: "absolute", left, width: menuWidth, ...verticalPlacement }}
              >
                <MenuPopup
                  menuWidth={menuWidth}
                  actions={levelActions}
                  title={props.title}
                  parent={parent}
                  onPress={onPressItem}
                  onBack={() => setPath((current) => current.slice(0, -1))}
                />
              </LiquidGlassMenu>
            ) : null}`,
    "in-window glass menu",
  );
});

patchFile("src/components/ui/MenuPopup.tsx", "inline-menu-props", (src) => {
  let out = replaceRegexOnce(src, /^  readonly anchor: \{[\s\S]*?^  \};\n/m, "", "native popup anchor");
  out = replaceOnce(out, "  readonly onClose: () => void;\n  readonly inline?: boolean;\n", "", "native popup dismissal props");
  return `${MARKER}\n${out}`;
});

patchFile("src/components/ui/MenuPopup.android.tsx", "inline-menu-content", (src) => {
  let out = replaceOnce(src, "  Box,\n", "", "native popup anchor box");
  out = replaceOnce(out, "  DropdownMenu,\n", "", "native popup window import");
  return replaceRegexOnce(out, /^export function MenuPopup\(props: MenuPopupProps\) \{[\s\S]*?^\}/m, `${MARKER}
export function MenuPopup(props: MenuPopupProps) {
  return (
    <NativeThemeHost ignoreSafeAreaKeyboardInsets matchContents style={{ width: props.menuWidth }}>
      <Column><MenuPopupItems {...props} /></Column>
    </NativeThemeHost>
  );
}`, "inline Compose menu items");
});

patchFile("src/components/ui/SplitButton.android.tsx", "split-button-glass-menu", (src) => {
  let out = replaceOnce(src, "  DropdownMenu,\n", "", "split native popup import");
  out = replaceOnce(out, 'import { useState } from "react";\n', '', "split menu state import");
  out = replaceOnce(out, 'import { MenuPopupItems } from "./MenuPopup.android";', `${MARKER}
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";`, "split menu component import");
  out = replaceOnce(out, "  const { scale, iconSize, mediumIconSize, menuWidth } = useAndroidControlSizing();\n  const [expanded, setExpanded] = useState(false);", "  const { scale, iconSize, mediumIconSize } = useAndroidControlSizing();", "split menu local state");
  out = replaceRegexOnce(out, /^( +)<DropdownMenu[\s\S]*?<\/DropdownMenu>/m, (_, indent) => `${indent}<Icon
${indent}  source={require("../../../assets/icons/chevron-down.xml")}
${indent}  size={iconSize}
${indent}  modifiers={[rotate(expanded ? 180 : 0)]}
${indent}/>`, "split menu icon");
  out = replaceOnce(out, "            checked={expanded}\n            onCheckedChange={setExpanded}", "            checked={expanded && menuEnabled}\n            onCheckedChange={(checked) => { if (checked) open(); }}", "split menu trigger");
  return replaceRegexOnce(out, /^    <NativeThemeHost[\s\S]*?^    <\/NativeThemeHost>/m, (host) => `    <AndroidAnchoredMenu
      actions={props.actions}
      title={props.menuTitle}
      onPressAction={({ nativeEvent }) => props.onPressAction(nativeEvent.event)}
    >
      {(open, expanded) => (
${host.split("\n").map((line) => `    ${line}`).join("\n")}
      )}
    </AndroidAnchoredMenu>`, "split button shared menu");
});

patchFile("src/features/threads/ComposerCommandPopover.tsx", "composer-command-glass", (src) => {
  let out = replaceOnce(src, 'import { Pressable, ScrollView, StyleSheet, View, type ViewStyle } from "react-native";', `${MARKER}
import { Platform, Pressable, ScrollView, StyleSheet, View, type ViewStyle } from "react-native";`, "composer popover platform import");
  out = replaceOnce(out, "    borderRadius: 16,", '    borderRadius: Platform.OS === "android" ? 28 : 16,', "composer popover radius");
  return replaceOnce(out, '      glassEffectStyle="clear"', '      glassEffectStyle="clear"\n      androidLook="menu"', "composer popover material");
});

patchFile("src/features/keyboard/CommandPalette.tsx", "command-palette-glass-menu", (src) => {
  let out = replaceOnce(
    src,
    `  Modal,
  Pressable,`,
    `${MARKER}
  Modal,
  Platform,
  Pressable,`,
    "CommandPalette Platform import",
  );
  out = replaceOnce(
    out,
    `            <GlassSurface
              accessibilityViewIsModal
              className="bg-sheet"
              tintColorClassName="accent-sheet/20"
              fallbackColor={themeVariables["--color-sheet"]}
              style={{
                width: Math.min(600, width - 32 - bounds.left - bounds.right),
                height: Math.min(520, height - 80),
                flexShrink: 1,
                borderRadius: 20,
              }}
            >`,
    `            <GlassSurface
              accessibilityViewIsModal
              androidLook="menu"
              className="bg-sheet"
              tintColorClassName="accent-sheet/20"
              fallbackColor={themeVariables["--color-sheet"]}
              style={{
                width: Math.min(600, width - 32 - bounds.left - bounds.right),
                height: Math.min(520, height - 80),
                flexShrink: 1,
                borderRadius: Platform.OS === "android" ? 28 : 20,
              }}
            >`,
    "CommandPalette android menu glass",
  );
  return out;
});

// Floating oval header live-blur support across lists, Settings, Usage, and Threads.
const floatingHeaderMarker = "/* t3-liquid-glass: floating-header-inset */";

patchFile("src/features/settings/components/SettingsScreen.tsx", "settings-floating-oval-header", (src) => {
  let out = replaceOnce(
    src,
    'import { View } from "react-native";',
    `${MARKER}
import { Platform, View } from "react-native";
import { useToolbarLayout } from "../../../components/ui/useToolbarLayout";
import {
  GlassFloatingHeaderInsetContext,
  useGlassFloatingHeaderInset,
} from "../../../liquid-glass/GlassFloatingHeaderInset";
import { LiquidGlassSource } from "../../../liquid-glass/LiquidGlassSource";`,
    "SettingsScreen floating header imports",
  );
  out = replaceOnce(
    out,
    `  const surfaceClassName = workspaceRoot || cover ? "bg-screen" : "bg-sheet";

  return (
    <View collapsable={false} className={\`flex-1 \${surfaceClassName}\`}>
      <AppBar
        title={props.title}
        actions={props.actions}
        refresh={props.refresh}
        search={props.search}
        trailing={props.trailing}
        menus={props.menus}
        onBack={workspaceRoot ? undefined : back}
        guardBack={props.guardBack}
        hideBottomBorder
      />
      <ScreenScrollViewBottomInset value={deviceType === "pad" || compactTabs ? 80 : 0}>
        <ScreenScrollViewSurface value={surfaceClassName}>
          <SettingsScreenContent>{props.children}</SettingsScreenContent>
        </ScreenScrollViewSurface>
      </ScreenScrollViewBottomInset>
    </View>
  );`,
    `  const surfaceClassName = workspaceRoot || cover ? "bg-screen" : "bg-sheet";
  const inheritedHeaderInset = useGlassFloatingHeaderInset();
  const toolbar = useToolbarLayout();
  const floatOwnBar = Platform.OS === "android" && inheritedHeaderInset === 0;
  const ownHeaderInset = floatOwnBar
    ? toolbar.paddingTop + toolbar.height + toolbar.paddingBottom
    : inheritedHeaderInset;

  const appBar = (
    <AppBar
      title={props.title}
      actions={props.actions}
      refresh={props.refresh}
      search={props.search}
      trailing={props.trailing}
      menus={props.menus}
      onBack={workspaceRoot ? undefined : back}
      guardBack={props.guardBack}
      hideBottomBorder
    />
  );

  const body = (
    <ScreenScrollViewBottomInset value={deviceType === "pad" || compactTabs ? 80 : 0}>
      <ScreenScrollViewSurface value={surfaceClassName}>
        <SettingsScreenContent>{props.children}</SettingsScreenContent>
      </ScreenScrollViewSurface>
    </ScreenScrollViewBottomInset>
  );

  if (floatOwnBar) {
    return (
      <View collapsable={false} className={\`flex-1 \${surfaceClassName}\`}>
        <LiquidGlassSource style={{ flex: 1 }}>
          <GlassFloatingHeaderInsetContext value={ownHeaderInset}>
            {body}
          </GlassFloatingHeaderInsetContext>
        </LiquidGlassSource>
        <View
          pointerEvents="box-none"
          style={{ position: "absolute", top: 0, left: 0, right: 0, zIndex: 20 }}
        >
          {appBar}
        </View>
      </View>
    );
  }

  return (
    <View collapsable={false} className={\`flex-1 \${surfaceClassName}\`}>
      {appBar}
      {body}
    </View>
  );`,
    "SettingsScreen floating header layout",
  );
  return out;
});

patchFile("src/components/ui/ScreenScrollView.tsx", "screen-scroll-view-floating-inset", (src) => {
  let out = replaceOnce(
    src,
    'import { createContext, use, type ComponentProps } from "react";\nimport { Platform } from "react-native";',
    `${MARKER}
import { cloneElement, createContext, isValidElement, use, type ComponentProps } from "react";
import { Platform, StyleSheet } from "react-native";
import { useGlassFloatingHeaderInset } from "../../liquid-glass/GlassFloatingHeaderInset";`,
    "ScreenScrollView imports",
  );
  return replaceOnce(
    out,
    `export function ScreenScrollView(props: ComponentProps<typeof ScrollView>) {
  const bottomInset = use(ScreenScrollViewBottomInset);
  const surface = use(ScreenScrollViewSurface);
  return (
    <ScrollView
      {...props}
      // iOS renders the refresh control as the first child; an empty slot keeps the content
      // from remounting (and interrupting native animations) when a screen toggles refresh.
      refreshControl={
        Platform.OS === "ios" ? (props.refreshControl ?? <></>) : props.refreshControl
      }
      className={Platform.OS === "ios" && surface ? cn(surface, props.className) : props.className}
      contentInset={
        Platform.OS === "ios" && bottomInset > 0
          ? { ...props.contentInset, bottom: (props.contentInset?.bottom ?? 0) + bottomInset }
          : props.contentInset
      }
      contentContainerStyle={[
        props.contentContainerStyle,
        Platform.OS === "android" && {
          width: "100%",
          maxWidth: 720,
          alignSelf: "center",
        },
      ]}
    />
  );
}`,
    `export function ScreenScrollView(props: ComponentProps<typeof ScrollView>) {
  const bottomInset = use(ScreenScrollViewBottomInset);
  const surface = use(ScreenScrollViewSurface);
  const floatingHeaderInset = useGlassFloatingHeaderInset();
  const androidTopInset = Platform.OS === "android" && floatingHeaderInset > 0 ? floatingHeaderInset : 0;
  const flatContentStyle = StyleSheet.flatten(props.contentContainerStyle);
  const basePaddingTop =
    typeof flatContentStyle?.paddingTop === "number" ? flatContentStyle.paddingTop : 12;
  const refreshControl =
    androidTopInset > 0 && isValidElement<{ progressViewOffset?: number }>(props.refreshControl)
      ? cloneElement(props.refreshControl, {
          progressViewOffset: props.refreshControl.props.progressViewOffset ?? androidTopInset,
        })
      : props.refreshControl;
  return (
    <ScrollView
      {...props}
      refreshControl={Platform.OS === "ios" ? (refreshControl ?? <></>) : refreshControl}
      className={Platform.OS === "ios" && surface ? cn(surface, props.className) : props.className}
      contentInset={
        Platform.OS === "ios" && bottomInset > 0
          ? { ...props.contentInset, bottom: (props.contentInset?.bottom ?? 0) + bottomInset }
          : props.contentInset
      }
      contentContainerStyle={[
        props.contentContainerStyle,
        Platform.OS === "android" && {
          width: "100%",
          maxWidth: 720,
          alignSelf: "center",
          ...(androidTopInset > 0 ? { paddingTop: androidTopInset + basePaddingTop } : undefined),
        },
      ]}
    />
  );
}`,
    "ScreenScrollView floating top inset",
  );
});

patchFile("src/features/home/HomeScreen.tsx", "home-screen-floating-header-inset", (src) => {
  let out = replaceOnce(
    src,
    'import { useContentTopInset } from "../../components/ui/useBarInset";',
    `${floatingHeaderMarker}
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useGlassFloatingHeaderInset } from "../../liquid-glass/GlassFloatingHeaderInset";`,
    "HomeScreen floating header import",
  );
  out = replaceOnce(
    out,
    "  const contentTopInset = useContentTopInset();",
    "  const contentTopInset = useContentTopInset();\n  const floatingHeaderInset = useGlassFloatingHeaderInset();",
    "HomeScreen floating header hook",
  );
  out = replaceOnce(
    out,
    'style={{ paddingBottom: insets.bottom }}',
    'style={{ paddingTop: floatingHeaderInset, paddingBottom: insets.bottom }}',
    "HomeScreen empty state top padding",
  );
  return replaceOnce(
    out,
    `                contentContainerStyle={{
                  paddingLeft:`,
    `                contentContainerStyle={{
                  paddingTop: Platform.OS === "android" ? floatingHeaderInset : undefined,
                  paddingLeft:`,
    "HomeScreen list paddingTop",
  );
}, floatingHeaderMarker);

patchFile("src/features/pull-requests/PullRequestsScreen.tsx", "pr-screen-floating-header-inset", (src) => {
  let out = replaceOnce(
    src,
    'import { useContentTopInset } from "../../components/ui/useBarInset";',
    `${MARKER}
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useGlassFloatingHeaderInset } from "../../liquid-glass/GlassFloatingHeaderInset";`,
    "PullRequestsScreen import",
  );
  out = replaceOnce(
    out,
    "  const contentTopInset = useContentTopInset();",
    "  const contentTopInset = useContentTopInset();\n  const floatingHeaderInset = useGlassFloatingHeaderInset();",
    "PullRequestsScreen hook",
  );
  out = replaceOnce(
    out,
    'progressViewOffset={Platform.OS === "ios" ? 60 : undefined}',
    'progressViewOffset={Platform.OS === "ios" ? 60 : floatingHeaderInset || undefined}',
    "PullRequestsScreen refresh offset",
  );
  return replaceOnce(
    out,
    `        contentContainerStyle={{
          paddingBottom: Math.max(bottomSafeArea, workspace.bottomClearance),
        }}`,
    `        contentContainerStyle={{
          paddingTop: Platform.OS === "android" ? floatingHeaderInset : undefined,
          paddingBottom: Math.max(bottomSafeArea, workspace.bottomClearance),
        }}`,
    "PullRequestsScreen paddingTop",
  );
});

patchFile("src/features/issues/IssuesScreen.tsx", "issues-screen-floating-header-inset", (src) => {
  let out = replaceOnce(
    src,
    'import { useContentTopInset } from "../../components/ui/useBarInset";',
    `${MARKER}
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useGlassFloatingHeaderInset } from "../../liquid-glass/GlassFloatingHeaderInset";`,
    "IssuesScreen import",
  );
  out = replaceOnce(
    out,
    "  const contentTopInset = useContentTopInset();",
    "  const contentTopInset = useContentTopInset();\n  const floatingHeaderInset = useGlassFloatingHeaderInset();",
    "IssuesScreen hook",
  );
  out = replaceOnce(
    out,
    'progressViewOffset={Platform.OS === "ios" ? 60 : undefined}',
    'progressViewOffset={Platform.OS === "ios" ? 60 : floatingHeaderInset || undefined}',
    "IssuesScreen refresh offset",
  );
  return replaceOnce(
    out,
    `        contentContainerStyle={{
          paddingBottom: Math.max(bottomSafeArea, workspace.bottomClearance),
        }}`,
    `        contentContainerStyle={{
          paddingTop: Platform.OS === "android" ? floatingHeaderInset : undefined,
          paddingBottom: Math.max(bottomSafeArea, workspace.bottomClearance),
        }}`,
    "IssuesScreen paddingTop",
  );
});

patchFile("src/features/threads/ThreadScreenHost.tsx", "thread-screen-floating-oval-header", (src) => {
  let out = replaceOnce(
    src,
    'import { View } from "react-native";',
    `${MARKER}
import { Platform, View } from "react-native";
import { useToolbarLayout } from "../../components/ui/useToolbarLayout";
import { GlassFloatingHeaderInsetContext } from "../../liquid-glass/GlassFloatingHeaderInset";`,
    "ThreadScreenHost imports",
  );
  return replaceOnce(
    out,
    `function ThreadScreenOutlet() {
  const store = useContext(ThreadScreenContext)!;
  const content = useSyncExternalStore(store.subscribe, store.getSnapshot);
  if (content === null) return null;
  const screenProps = "props" in content ? content.props : null;
  const fallback = "fallback" in content ? content.fallback : null;
  return (
    <>
      {content.header}
      <ScreenContent surface="canvas">
        {screenProps === null ? fallback : <ThreadDetailScreen {...screenProps} />}
      </ScreenContent>
    </>
  );
}`,
    `function ThreadScreenOutlet() {
  const store = useContext(ThreadScreenContext)!;
  const content = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const toolbar = useToolbarLayout();
  if (content === null) return null;
  const screenProps = "props" in content ? content.props : null;
  const fallback = "fallback" in content ? content.fallback : null;
  const body = screenProps === null ? fallback : <ThreadDetailScreen {...screenProps} />;
  if (Platform.OS === "android" && content.header) {
    const floatingInset = toolbar.paddingTop + toolbar.height + toolbar.paddingBottom;
    return (
      <View style={{ flex: 1 }}>
        <GlassFloatingHeaderInsetContext value={floatingInset}>
          <ScreenContent surface="canvas">{body}</ScreenContent>
        </GlassFloatingHeaderInsetContext>
        <View
          pointerEvents="box-none"
          style={{ position: "absolute", top: 0, left: 0, right: 0, zIndex: 20 }}
        >
          {content.header}
        </View>
      </View>
    );
  }
  return (
    <>
      {content.header}
      <ScreenContent surface="canvas">{body}</ScreenContent>
    </>
  );
}`,
    "ThreadScreenHost floating header overlay",
  );
});

patchFile("src/features/threads/ThreadFeed.tsx", "thread-feed-floating-header-inset", (src) => {
  let out = replaceOnce(
    src,
    'import { useBarInset, useContentTopInset } from "../../components/ui/useBarInset";',
    `${floatingHeaderMarker}
import { useBarInset, useContentTopInset } from "../../components/ui/useBarInset";
import { useGlassFloatingHeaderInset } from "../../liquid-glass/GlassFloatingHeaderInset";`,
    "ThreadFeed floating header import",
  );
  return replaceOnce(
    out,
    "  const topContentInset = usesNativeAutomaticInsets ? 0 : columnTopInset;",
    `  const floatingHeaderInset = useGlassFloatingHeaderInset();
  const topContentInset = usesNativeAutomaticInsets
    ? 0
    : columnTopInset + (Platform.OS === "android" ? floatingHeaderInset : 0);`,
    "ThreadFeed floating header topContentInset",
  );
}, floatingHeaderMarker);

patchFile("src/features/settings/SettingsOpenSourceLicensesRouteScreen.tsx", "licenses-floating-header-inset", (src) => {
  let out = replaceOnce(
    src,
    'import { SettingsScreen } from "./components/SettingsScreen";',
    `${MARKER}
import { useGlassFloatingHeaderInset } from "../../liquid-glass/GlassFloatingHeaderInset";
import { SettingsScreen } from "./components/SettingsScreen";`,
    "Licenses screen import",
  );
  out = replaceOnce(
    out,
    "  const searchInset = useSearchToolbarInset(search);",
    "  const searchInset = useSearchToolbarInset(search);\n  const floatingHeaderInset = useGlassFloatingHeaderInset();",
    "Licenses screen hook",
  );
  return replaceOnce(
    out,
    `        contentContainerStyle={{
          paddingBottom:`,
    `        contentContainerStyle={{
          paddingTop: Platform.OS === "android" ? floatingHeaderInset : undefined,
          paddingBottom:`,
    "Licenses screen paddingTop",
  );
});

patchFile("../../packages/shared/src/mobileTheme.ts", "mobile-theme-rgba-channels", (src) => {
  return replaceOnce(
    src,
    `function rgbChannels(color: string): readonly [number, number, number] | null {
  const match = /^#([\\da-f]{2})([\\da-f]{2})([\\da-f]{2})(?:[\\da-f]{2})?$/i.exec(color);
  if (!match) return null;
  const [, red = "0", green = "0", blue = "0"] = match;
  return [Number.parseInt(red, 16), Number.parseInt(green, 16), Number.parseInt(blue, 16)];
}`,
    `${MARKER}
function rgbChannels(color: string): readonly [number, number, number] | null {
  const match = /^#([\\da-f]{2})([\\da-f]{2})([\\da-f]{2})(?:[\\da-f]{2})?$/i.exec(color);
  if (match) {
    const [, red = "0", green = "0", blue = "0"] = match;
    return [Number.parseInt(red, 16), Number.parseInt(green, 16), Number.parseInt(blue, 16)];
  }
  const rgba = /^rgba?\\(\\s*(\\d+)[,\\s]+(\\d+)[,\\s]+(\\d+)(?:[,\\s/]+[\\d.]+)?\\s*\\)$/i.exec(
    color.trim(),
  );
  if (!rgba) return null;
  return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
}`,
    "mobileTheme rgbChannels rgba parsing",
  );
});

patchFile("src/features/threads/ThreadComposer.tsx", "thread-composer-transparent-android", (src) => {
  let out = replaceOnce(
    src,
    `import { themeColorWithAlpha } from "../../lib/mobileTheme";`,
    `${MARKER}
import { LiquidGlassBottomFade } from "../../liquid-glass/LiquidGlassBottomFade";`,
    "ThreadComposer bottom fade import",
  );
  out = replaceOnce(
    out,
    `        paddingBottom: (props.bottomInset ?? 0) + THREAD_COMPOSER_BOTTOM_GUTTER,
        backgroundColor:
          Platform.OS === "android" ? themeColorWithAlpha(composerPanel, 1) : undefined,`,
    `        paddingBottom: (props.bottomInset ?? 0) + THREAD_COMPOSER_BOTTOM_GUTTER,`,
    "ThreadComposer remove opaque Android panel bar",
  );
  return replaceOnce(
    out,
    `      {/* Use a plain View: Reanimated Animated.View drops experimental_backgroundImage on Android. */}
      <View
        className={
          Platform.OS === "android"
            ? "hidden"
            : "absolute inset-0 bg-linear-to-b from-screen/0 via-screen/60 to-screen/90"
        }
        pointerEvents="none"
      />`,
    `      {/* Use a plain View: Reanimated Animated.View drops experimental_backgroundImage on Android. */}
      {Platform.OS === "android" ? (
        <LiquidGlassBottomFade />
      ) : (
        <View
          className="absolute inset-0 bg-linear-to-b from-screen/0 via-screen/60 to-screen/90"
          pointerEvents="none"
        />
      )}`,
    "ThreadComposer Android bottom edge fade",
  );
});

const glassUpdaterMarker = "/* t3-liquid-glass: in-app-updater */";
patchFile("src/App.tsx", "app-glass-in-app-updater", (src) => {
  let out = replaceOnce(
    src,
    'import { LiquidGlassMenuBackdrop } from "./liquid-glass/LiquidGlassMenuBackdrop";',
    `${glassUpdaterMarker}
import { LiquidGlassMenuBackdrop } from "./liquid-glass/LiquidGlassMenuBackdrop";
import { installGlassUpdateChecker } from "./liquid-glass/glassUpdater";
import { LiquidGlassUpdateBanner } from "./liquid-glass/LiquidGlassUpdateBanner";`,
    "App.tsx glass updater imports",
  );
  out = replaceOnce(
    out,
    "  installAppUpdateChecks(),",
    "  installAppUpdateChecks(),\n  installGlassUpdateChecker(),",
    "App.tsx glass updater disposer",
  );
  return replaceOnce(
    out,
    "            <OverlayPortalHost />",
    "            <OverlayPortalHost />\n            <LiquidGlassUpdateBanner />",
    "App.tsx glass update banner",
  );
}, glassUpdaterMarker);

const localLiveUpdatesMarker = "/* t3-liquid-glass: local-live-updates */";
patchFile("src/App.tsx", "app-local-live-notifications", (src) => {
  let out = replaceOnce(
    src,
    'import { installGlassUpdateChecker } from "./liquid-glass/glassUpdater";',
    `${localLiveUpdatesMarker}
import { installGlassUpdateChecker } from "./liquid-glass/glassUpdater";
import { installLocalLiveNotifications } from "./liquid-glass/localLiveNotifications";`,
    "App.tsx local live notifications import",
  );
  return replaceOnce(
    out,
    "  installGlassUpdateChecker(),",
    "  installGlassUpdateChecker(),\n  installLocalLiveNotifications(),",
    "App.tsx local live notifications disposer",
  );
}, localLiveUpdatesMarker);

patchFile(
  "modules/t3-agent-notifications/android/src/main/java/expo/modules/t3agentnotifications/AgentNotifications.kt",
  "agent-notifications-local-live-bridge",
  (src) => {
    let out = replaceOnce(
      src,
      "  @Volatile private var threadOnScreen: String? = null",
      `${localLiveUpdatesMarker}
  @Volatile private var threadOnScreen: String? = null
  private var localForegroundMode: Boolean = false

  /** Local Live-Updates bridge delivery path (used when FCM is unavailable). */
  @Synchronized
  fun receiveLocal(context: Context, data: Map<String, String>) {
    localForegroundMode = true
    try {
      val userId = data["user_id"]
      val deviceId = data["device_id"]
      val resolved = if (data["user_hash"] == null && userId != null && deviceId != null) {
        data + ("user_hash" to userHash(userId, deviceId))
      } else {
        data
      }
      receive(context, resolved)
    } finally {
      localForegroundMode = false
    }
  }`,
      "AgentNotifications receiveLocal",
    );
    out = replaceOnce(
      out,
      `    if (ongoing) builder.addAction(0, "Dismiss", dismissIntent)
    manager(context).notify(ACTIVITY_TAG, ACTIVITY_ID, builder.build())`,
      `    if (ongoing) builder.addAction(0, "Dismiss", dismissIntent)
    val notification = builder.build()
    if (localForegroundMode) {
      if (active) {
        if (!T3LiveUpdatesForegroundService.startOrUpdate(context, notification)) {
          manager(context).notify(ACTIVITY_TAG, ACTIVITY_ID, notification)
        }
      } else if (T3LiveUpdatesForegroundService.stopDetaching(context)) {
        manager(context).cancel(ACTIVITY_TAG, ACTIVITY_ID)
        manager(context).notify(ACTIVITY_ID, notification)
      } else {
        manager(context).cancel(ACTIVITY_ID)
        manager(context).notify(ACTIVITY_TAG, ACTIVITY_ID, notification)
      }
    } else {
      manager(context).notify(ACTIVITY_TAG, ACTIVITY_ID, notification)
    }`,
      "AgentNotifications showActivity foreground bridge",
    );
    return replaceOnce(
      out,
      `  private fun cancelActivity(context: Context) {
    manager(context).cancel(ACTIVITY_TAG, ACTIVITY_ID)`,
      `  private fun cancelActivity(context: Context) {
    T3LiveUpdatesForegroundService.stopRemoving(context)
    manager(context).cancel(ACTIVITY_TAG, ACTIVITY_ID)
    manager(context).cancel(ACTIVITY_ID)`,
      "AgentNotifications cancelActivity stops local service",
    );
  },
  localLiveUpdatesMarker,
);

const compactHeadlineMarker = "/* t3-liquid-glass: compact-live-headline */";
patchFile(
  "src/features/threads/threadStreamHaptics.ts",
  "thread-stream-haptics-foreground-only",
  (src) => {
    let out = replaceOnce(
      src,
      'import * as Haptics from "expo-haptics";',
      `/* t3-liquid-glass: foreground-only-stream-haptics */
import * as Haptics from "expo-haptics";
import { isAppForegroundActive } from "../../liquid-glass/appForegroundState";`,
      "threadStreamHaptics foreground state import",
    );
    return replaceOnce(
      out,
      "        if (!tick) return;",
      "        if (!tick || !isAppForegroundActive()) return;",
      "threadStreamHaptics foreground guard",
    );
  },
  "/* t3-liquid-glass: foreground-only-stream-haptics */",
);

patchFile(
  "modules/t3-agent-notifications/android/src/main/java/expo/modules/t3agentnotifications/AgentNotifications.kt",
  "agent-notifications-compact-headline",
  (src) => {
    return replaceOnce(
      src,
      "    val presentation = ActivityPresentation(data, active)",
      `    ${compactHeadlineMarker}
    val presentation = ActivityPresentation(data, active, localForegroundMode)`,
      "AgentNotifications pass compactHeadline",
    );
  },
  compactHeadlineMarker,
);

patchFile(
  "modules/t3-agent-notifications/android/src/main/java/expo/modules/t3agentnotifications/AgentActivityPresentation.kt",
  "agent-activity-presentation-compact-headline",
  (src) => {
    let out = replaceOnce(
      src,
      "internal class ActivityPresentation(data: Map<String, String>, private val active: Boolean) {",
      `${compactHeadlineMarker}
internal class ActivityPresentation(
  data: Map<String, String>,
  private val active: Boolean,
  private val compactHeadline: Boolean = false
) {`,
      "ActivityPresentation constructor compactHeadline",
    );
    out = replaceOnce(
      out,
      `    val tintedSummary = tint != null && rows.size > 1 && phase != ActivityPhase.RUNNING &&
      phase != ActivityPhase.STARTING
    builder.setContentTitle(if (tintedSummary) tinted(summary, tint!!) else summary)`,
      `    if (compactHeadline && rows.size == 1 && hero != null) {
      builder.setContentTitle(compactSingleTitle(context, hero))
    } else {
      val tintedSummary = tint != null && rows.size > 1 && phase != ActivityPhase.RUNNING &&
        phase != ActivityPhase.STARTING
      builder.setContentTitle(if (tintedSummary) tinted(summary, tint!!) else summary)
    }`,
      "ActivityPresentation compact single-thread title",
    );
    out = replaceOnce(
      out,
      "    rows.size == 1 -> statusLine(context, hero.copy(title = hero.project), \"\")",
      `    rows.size == 1 && compactHeadline -> hero.title
    rows.size == 1 -> statusLine(context, hero.copy(title = hero.project), "")`,
      "ActivityPresentation compact single-thread body",
    );
    return replaceOnce(
      out,
      `  private fun tinted(text: String, color: Int, bold: Boolean = false) =`,
      `  private fun compactSingleTitle(context: Context, row: ActivityRow): CharSequence =
    SpannableStringBuilder().apply {
      val status = ActivityPhase.forStatus(row.status)
      val color = ContextCompat.getColor(context, status?.color ?: R.color.agent_activity_waiting)
      append(tinted(row.status, color, bold = true))
      if (row.project.isNotBlank()) {
        append(" · ").append(row.project)
      }
    }

  private fun tinted(text: String, color: Int, bold: Boolean = false) =`,
      "ActivityPresentation compactSingleTitle helper",
    );
  },
  compactHeadlineMarker,
);

patchFile(
  "modules/t3-agent-notifications/android/src/main/java/expo/modules/t3agentnotifications/T3AgentNotificationsModule.kt",
  "agent-notifications-module-local-bridge",
  (src) => {
    let out = replaceOnce(
      src,
      '    Name("T3AgentNotifications")',
      `${localLiveUpdatesMarker}
    Name("T3AgentNotifications")

    Events("onLocalLiveTick")

    OnCreate {
      T3LiveUpdatesForegroundService.setTickListener {
        runCatching {
          sendEvent("onLocalLiveTick", mapOf("ts" to System.currentTimeMillis()))
        }
      }
    }

    OnDestroy {
      T3LiveUpdatesForegroundService.setTickListener(null)
    }`,
      "T3AgentNotificationsModule tick event",
    );
    return replaceOnce(
      out,
      `    Function("clear") {
      appContext.reactContext?.let { AgentNotifications.clear(it) }
    }`,
      `    Function("clear") {
      appContext.reactContext?.let { AgentNotifications.clear(it) }
    }

    Function("receiveLocal") { data: Map<String, String> ->
      appContext.reactContext?.let { AgentNotifications.receiveLocal(it, data) }
    }

    Function("stopLocalService") {
      appContext.reactContext?.let { T3LiveUpdatesForegroundService.stopRemoving(it) }
    }

    Function("isLocalLiveUpdatesAvailable") { true }`,
      "T3AgentNotificationsModule local bridge functions",
    );
  },
  localLiveUpdatesMarker,
);

patchFile(
  "src/features/agent-awareness/androidNotifications.ts",
  "android-notifications-local-bridge",
  (src) => {
    let out = replaceOnce(
      src,
      `interface AndroidAgentNotifications {
  configure(deviceId: string, userId: string, scheme: string, ongoingEnabled: boolean): void;
  clear(): void;
  setThreadOnScreen?(path: string | null): void;
  openLiveUpdateSettings?(): boolean;
  showShowcaseActivity?(scheme: string, data: Record<string, string>): void;
}`,
      `${localLiveUpdatesMarker}
export interface AndroidAgentNotificationsConfig {
  readonly deviceId: string;
  readonly userId: string;
  readonly ongoingEnabled: boolean;
}

interface AndroidAgentNotifications {
  configure(deviceId: string, userId: string, scheme: string, ongoingEnabled: boolean): void;
  clear(): void;
  setThreadOnScreen?(path: string | null): void;
  openLiveUpdateSettings?(): boolean;
  showShowcaseActivity?(scheme: string, data: Record<string, string>): void;
  receiveLocal?(data: Record<string, string>): void;
  stopLocalService?(): void;
  isLocalLiveUpdatesAvailable?(): boolean;
  addListener?(eventName: string, listener: () => void): { remove(): void };
}

let lastConfigured: AndroidAgentNotificationsConfig | null = null;
const configuredListeners = new Set<(config: AndroidAgentNotificationsConfig | null) => void>();`,
      "androidNotifications interface",
    );
    out = replaceOnce(
      out,
      `export function configureAndroidAgentNotifications(
  deviceId: string,
  userId: string,
  ongoingEnabled: boolean,
): void {
  native?.configure?.(deviceId, userId, appScheme(), ongoingEnabled);
}`,
      `export function configureAndroidAgentNotifications(
  deviceId: string,
  userId: string,
  ongoingEnabled: boolean,
): void {
  lastConfigured = { deviceId, userId, ongoingEnabled };
  native?.configure?.(deviceId, userId, appScheme(), ongoingEnabled);
  for (const listener of configuredListeners) {
    listener(lastConfigured);
  }
}`,
      "androidNotifications configure notify",
    );
    out = replaceOnce(
      out,
      `export function clearAndroidAgentNotifications(): void {
  native?.clear?.();
}`,
      `export function clearAndroidAgentNotifications(): void {
  lastConfigured = null;
  native?.clear?.();
  for (const listener of configuredListeners) {
    listener(null);
  }
}

export function supportsLocalAndroidLiveUpdates(): boolean {
  return (
    Platform.OS === "android" &&
    typeof native?.receiveLocal === "function" &&
    native?.isLocalLiveUpdatesAvailable?.() === true
  );
}

export function receiveLocalAndroidAgentActivity(data: Record<string, string>): void {
  native?.receiveLocal?.(data);
}

export function stopLocalAndroidLiveService(): void {
  native?.stopLocalService?.();
}

export function addLocalAndroidLiveTickListener(listener: () => void): () => void {
  if (typeof native?.addListener !== "function") {
    return () => {};
  }
  const subscription = native.addListener("onLocalLiveTick", listener);
  return () => {
    subscription.remove();
  };
}

export function getLastAndroidAgentNotificationsConfig(): AndroidAgentNotificationsConfig | null {
  return lastConfigured;
}

export function subscribeAndroidAgentNotificationsConfigured(
  listener: (config: AndroidAgentNotificationsConfig | null) => void,
): () => void {
  configuredListeners.add(listener);
  return () => {
    configuredListeners.delete(listener);
  };
}`,
      "androidNotifications local bridge exports",
    );
    return out;
  },
  localLiveUpdatesMarker,
);

patchFile(
  "src/features/agent-awareness/remoteRegistration.ts",
  "remote-registration-local-live-bridge",
  (src) => {
    let out = replaceOnce(
      src,
      `import { supportsAgentAwarenessPush } from "./capabilities";`,
      `${localLiveUpdatesMarker}
import {
  emitLocalLiveAuthChanged,
  emitLocalLiveWorkArmed,
} from "../../liquid-glass/localLiveNotificationsBridge";
import { supportsAgentAwarenessPush } from "./capabilities";`,
      "remoteRegistration local live bridge import",
    );
    out = replaceOnce(
      out,
      `  relayTokenProvider = provider;
  relayTokenProviderIdentity = provider ? (identity ?? null) : null;`,
      `  relayTokenProvider = provider;
  relayTokenProviderIdentity = provider ? (identity ?? null) : null;
  emitLocalLiveAuthChanged(provider, relayTokenProviderIdentity);`,
      "remoteRegistration emit auth changed",
    );
    out = replaceOnce(
      out,
      `export function releaseAgentAwarenessRelayTokenProvider(): void {
  relayTokenProvider = null;
  relayTokenProviderIdentity = null;`,
      `export function releaseAgentAwarenessRelayTokenProvider(): void {
  relayTokenProvider = null;
  relayTokenProviderIdentity = null;
  emitLocalLiveAuthChanged(null, null);`,
      "remoteRegistration emit auth released",
    );
    return replaceOnce(
      out,
      `export function armAgentAwarenessLiveActivityForLocalWork(input: {
  readonly environmentId: EnvironmentId;
  readonly threadTitle: string;
  readonly projectTitle: string;
}): void {
  if (!canRegisterRemoteLiveActivities() || !relayTokenProvider) {`,
      `export function armAgentAwarenessLiveActivityForLocalWork(input: {
  readonly environmentId: EnvironmentId;
  readonly threadTitle: string;
  readonly projectTitle: string;
}): void {
  emitLocalLiveWorkArmed(input);
  if (!canRegisterRemoteLiveActivities() || !relayTokenProvider) {`,
      "remoteRegistration emit local work armed",
    );
  },
  localLiveUpdatesMarker,
);

patchFile(
  "src/features/settings/SettingsNotificationsRouteScreen.tsx",
  "settings-notifications-local-live-ready",
  (src) => {
    let out = replaceOnce(
      src,
      `import {
  openAndroidLiveUpdateSettings,
  supportsAndroidLiveUpdateSettings,
} from "../agent-awareness/androidNotifications";`,
      `${localLiveUpdatesMarker}
import {
  openAndroidLiveUpdateSettings,
  supportsAndroidLiveUpdateSettings,
  supportsLocalAndroidLiveUpdates,
} from "../agent-awareness/androidNotifications";`,
      "SettingsNotificationsRouteScreen import",
    );
    out = replaceOnce(
      out,
      `  const deviceRegistered = useDeviceRegistered();
  const notificationsReady = useNotificationsReady();`,
      `  const localLiveUpdatesAvailable = supportsLocalAndroidLiveUpdates();
  const deviceRegistered = useDeviceRegistered();
  const notificationsReady = useNotificationsReady();`,
      "SettingsNotificationsRouteScreen localLiveUpdatesAvailable",
    );
    out = replaceOnce(
      out,
      `      if (!agentAwarenessNotificationsReady()) {`,
      `      if (!agentAwarenessNotificationsReady() && !localLiveUpdatesAvailable) {`,
      "SettingsNotificationsRouteScreen requestNotifications guard",
    );
    out = replaceOnce(
      out,
      `    } else if (getAgentAwarenessRegistrationStatus() === "registered") {`,
      `    } else if (getAgentAwarenessRegistrationStatus() === "registered" || localLiveUpdatesAvailable) {`,
      "SettingsNotificationsRouteScreen linkEnvironments ready check",
    );
    out = replaceOnce(
      out,
      `            value={
              agentAwarenessPushAvailable && notificationStatus === "enabled" && notificationsReady
            }`,
      `            value={
              agentAwarenessPushAvailable &&
              notificationStatus === "enabled" &&
              (notificationsReady || localLiveUpdatesAvailable)
            }`,
      "SettingsNotificationsRouteScreen Device Notifications switch value",
    );
    return replaceOnce(
      out,
      `            value={
              agentAwarenessPushAvailable &&
              (liveActivityStatus === "enabled" || liveActivityStatus === "linking") &&
              deviceRegistered
            }`,
      `            value={
              agentAwarenessPushAvailable &&
              (liveActivityStatus === "enabled" || liveActivityStatus === "linking") &&
              (deviceRegistered || localLiveUpdatesAvailable)
            }`,
      "SettingsNotificationsRouteScreen Agent Live Updates switch value",
    );
  },
  localLiveUpdatesMarker,
);

patchFile("src/features/pull-requests/PullRequestDescription.tsx", "pr-description-fade-hex", (src) => {
  return replaceOnce(
    src,
    `  const fadeColor = colors[Platform.OS === "android" ? "--color-sheet-solid" : "--color-screen"];`,
    `${MARKER}
  const fadeColor = colors[Platform.OS === "android" ? "--color-status-bar" : "--color-screen"];`,
    "PullRequestDescription Android fade hex",
  );
});

const fastIntlMarker = "/* t3-liquid-glass: fast-intl */";
patchFile("src/i18n/intl-polyfills.ts", "fast-intl-polyfills", (src) => {
  return `${src.trimEnd()}

${fastIntlMarker}
import { installFastIntlPolyfills } from "../liquid-glass/fastIntlPolyfills";
installFastIntlPolyfills();
`;
}, fastIntlMarker);

const markdownCacheMarker = "/* t3-liquid-glass: markdown-parse-cache */";
patchFile("src/lib/markdownDocument.ts", "markdown-document-lru-cache", (src) => {
  let out = replaceOnce(
    src,
    `const parser = unified().use(remarkParse).use(remarkGfm).use(remarkKeepWindowsProsePaths);`,
    `${markdownCacheMarker}
import { getCachedMarkdownAst } from "../liquid-glass/markdownParseCache";
const rawParser = unified().use(remarkParse).use(remarkGfm).use(remarkKeepWindowsProsePaths);
const parser = {
  parse(markdown: string): Root {
    return getCachedMarkdownAst(markdown, (input) => rawParser.parse(input));
  },
};
export function parseMarkdownAst(markdown: string): Root {
  return parser.parse(markdown);
}`,
    "markdownDocument cached parser",
  );
  return out;
}, markdownCacheMarker);

patchFile("src/native/EnrichedMarkdownText.tsx", "enriched-markdown-fast-cache", (src) => {
  let out = replaceOnce(
    src,
    `  markdownWithTextDirection,
} from "../lib/markdownDocument";`,
    `  markdownWithTextDirection,
  parseMarkdownAst,
} from "../lib/markdownDocument";`,
    "EnrichedMarkdownText parseMarkdownAst import",
  );
  out = replaceOnce(
    out,
    `import { useGT } from "gt-react-native";`,
    `${markdownCacheMarker}
import { useGT } from "gt-react-native";
import {
  EMPTY_FILE_HREFS,
  getCachedEnrichedStaticLabels,
  getCachedMarkdownLinkUrls,
  getCachedNativeMarkdown,
} from "../liquid-glass/markdownParseCache";`,
    "EnrichedMarkdownText cache imports",
  );
  out = replaceOnce(
    out,
    `  // The library fills in {n}, {content} and {speech} itself when VoiceOver or TalkBack speaks.
  const accessibilityLabels = useMemo<AccessibilityLabels>(
    () => ({
      list: {
        bulletPoint: gt\`Bullet point\`,
        nestedBulletPoint: gt\`Nested bullet point\`,
        orderedItem: gt\`List item \${{ n: "{n}" }}\`,
        nestedOrderedItem: gt\`Nested list item \${{ n: "{n}" }}\`,
      },
      blockquote: { quote: gt\`Blockquote\`, nestedQuote: gt\`Nested blockquote\` },
      table: { row: gt\`Row \${{ n: "{n}" }}: \${{ content: "{content}" }}\` },
      math: { equation: gt\`Math: \${{ speech: "{speech}" }}\` },
      codeBlock: { wrap: gt\`Wrap lines\`, unwrap: gt\`Disable line wrap\` },
      rotor: {
        headings: gt({ context: "screen reader rotor category" })\`Headings\`,
        links: gt({ context: "screen reader rotor category" })\`Links\`,
        images: gt({ context: "screen reader rotor category" })\`Images\`,
      },
    }),
    [gt],
  );
  // The library's built-in selection menu items default to English labels.
  const selectionMenuConfig = useMemo<TextSelectionMenuConfig>(
    () => ({
      copy: { label: gt({ context: "verb" })\`Copy\` },
      copyAsMarkdown: { label: gt\`Copy as Markdown\` },
      copyImageUrl: {
        label: gt\`Copy Image URL\`,
        pluralLabels: { other: gt\`Copy \${{ count: "{count}" }} Image URLs\` },
      },
    }),
    [gt],
  );`,
    `  // The library fills in {n}, {content} and {speech} itself when VoiceOver or TalkBack speaks.
  // The library's built-in selection menu items default to English labels.
  const { accessibilityLabels, selectionMenuConfig } = useMemo(
    () =>
      getCachedEnrichedStaticLabels(gt, () => ({
        accessibilityLabels: {
          list: {
            bulletPoint: gt\`Bullet point\`,
            nestedBulletPoint: gt\`Nested bullet point\`,
            orderedItem: gt\`List item \${{ n: "{n}" }}\`,
            nestedOrderedItem: gt\`Nested list item \${{ n: "{n}" }}\`,
          },
          blockquote: { quote: gt\`Blockquote\`, nestedQuote: gt\`Nested blockquote\` },
          table: { row: gt\`Row \${{ n: "{n}" }}: \${{ content: "{content}" }}\` },
          math: { equation: gt\`Math: \${{ speech: "{speech}" }}\` },
          codeBlock: { wrap: gt\`Wrap lines\`, unwrap: gt\`Disable line wrap\` },
          rotor: {
            headings: gt({ context: "screen reader rotor category" })\`Headings\`,
            links: gt({ context: "screen reader rotor category" })\`Links\`,
            images: gt({ context: "screen reader rotor category" })\`Images\`,
          },
        } satisfies AccessibilityLabels,
        selectionMenuConfig: {
          copy: { label: gt({ context: "verb" })\`Copy\` },
          copyAsMarkdown: { label: gt\`Copy as Markdown\` },
          copyImageUrl: {
            label: gt\`Copy Image URL\`,
            pluralLabels: { other: gt\`Copy \${{ count: "{count}" }} Image URLs\` },
          },
        } satisfies TextSelectionMenuConfig,
      })),
    [gt],
  );`,
    "EnrichedMarkdownText shared static labels",
  );
  out = replaceOnce(
    out,
    `  const { markdown, fileHrefs } = useMemo(() => {
    const fileLink = inlineCodeFileLinkRegexFor(windowsDrivePaths);
    if (!fileEmbedLabel) {
      return {
        markdown: markdownWithTextDirection(
          markdownForNativeRendering(props.markdown, fileLink),
          mathEnabled,
        ),
        fileHrefs: new Set<string>(),
      };
    }
    const content = markdownWithInlineFileLinks(markdownForNativeParsing(props.markdown), fileLink);
    const files = markdownWithFileEmbeds(content, fileEmbedLabel);
    return {
      ...files,
      markdown: markdownWithTextDirection(markdownWithTableBreaks(files.markdown), mathEnabled),
    };
  }, [props.markdown, fileEmbedLabel, mathEnabled, windowsDrivePaths]);
  const [parsedLinkUrls, setParsedLinkUrls] = useState<ReadonlyArray<string>>([]);
  const onLinksChange = (links: MarkdownLinkOccurrence[]) => {
    const urls = [...new Set(links.map((link) => link.url))];
    setParsedLinkUrls((previous) =>
      previous.length === urls.length && previous.every((url, index) => url === urls[index])
        ? previous
        : urls,
    );
  };`,
    `  const { markdown, fileHrefs } = useMemo(() => {
    const fileLink = inlineCodeFileLinkRegexFor(windowsDrivePaths);
    if (!fileEmbedLabel || (!props.markdown.includes("![") && !/<img\\b/i.test(props.markdown))) {
      return {
        markdown: getCachedNativeMarkdown(
          props.markdown,
          (input) =>
            markdownWithTextDirection(
              markdownForNativeRendering(input, fileLink),
              mathEnabled,
            ),
          \`\${mathEnabled ? "math:1" : "math:0"};windows:\${windowsDrivePaths === false ? "0" : "1"}\`,
        ),
        fileHrefs: EMPTY_FILE_HREFS,
      };
    }
    const content = markdownWithInlineFileLinks(markdownForNativeParsing(props.markdown), fileLink);
    const files = markdownWithFileEmbeds(content, fileEmbedLabel);
    return {
      ...files,
      markdown: markdownWithTextDirection(markdownWithTableBreaks(files.markdown), mathEnabled),
    };
  }, [props.markdown, fileEmbedLabel, mathEnabled, windowsDrivePaths]);
  const initialLinkUrls = useMemo(
    () => getCachedMarkdownLinkUrls(markdown, parseMarkdownAst),
    [markdown],
  );
  const [overrideLinks, setOverrideLinks] = useState<{
    readonly markdown: string;
    readonly urls: ReadonlyArray<string>;
  } | null>(null);
  const parsedLinkUrls =
    overrideLinks !== null && overrideLinks.markdown === markdown
      ? overrideLinks.urls
      : initialLinkUrls;
  const onLinksChange = (links: MarkdownLinkOccurrence[]) => {
    const urls = [...new Set(links.map((link) => link.url))];
    if (
      parsedLinkUrls.length === urls.length &&
      parsedLinkUrls.every((url, index) => url === urls[index])
    ) {
      return;
    }
    setOverrideLinks({ markdown, urls });
  };`,
    "EnrichedMarkdownText cached single-pass markdown transform and render-1 link seeding",
  );
  return out;
}, markdownCacheMarker);

const mountFastPathMarker = "/* t3-liquid-glass: fast-thread-mount */";
patchFile("src/features/threads/ThreadFeed.tsx", "thread-feed-compact-viewport-seed", (src) => {
  let out = replaceOnce(
    src,
    `let lastSplitViewport: { windowWidth: number; width: number; height: number } | null = null;`,
    `${mountFastPathMarker}
let lastSplitViewport: { windowWidth: number; width: number; height: number } | null = null;
let lastCompactViewport: { windowWidth: number; windowHeight: number; height: number } | null = null;`,
    "ThreadFeed lastCompactViewport",
  );
  out = replaceOnce(
    out,
    `  const { width: windowWidth, fontScale } = useWindowDimensions();`,
    `  const { width: windowWidth, height: windowHeight, fontScale } = useWindowDimensions();`,
    "ThreadFeed windowHeight",
  );
  out = replaceOnce(
    out,
    `  const [viewportHeight, setViewportHeight] = useState(() => initialSplitViewport?.height ?? 0);`,
    `  const [viewportHeight, setViewportHeight] = useState(() =>
    splitLayout
      ? (initialSplitViewport?.height ?? 0)
      : lastCompactViewport?.windowWidth === windowWidth &&
          lastCompactViewport?.windowHeight === windowHeight
        ? lastCompactViewport.height
        : Math.round(windowHeight),
  );`,
    "ThreadFeed seed compact viewportHeight",
  );
  return replaceOnce(
    out,
    `    if (splitLayout) lastSplitViewport = { windowWidth, width: nextWidth, height: nextHeight };`,
    `    if (splitLayout) lastSplitViewport = { windowWidth, width: nextWidth, height: nextHeight };
    else if (nextHeight > 0) lastCompactViewport = { windowWidth, windowHeight, height: nextHeight };`,
    "ThreadFeed record lastCompactViewport",
  );
}, mountFastPathMarker);

patchFile("src/features/threads/ThreadDetailScreen.tsx", "thread-detail-skip-mount-rerenders", (src) => {
  let out = replaceOnce(
    src,
    `export function ThreadDetailScreen(props: ThreadDetailScreenProps) {`,
    `${mountFastPathMarker}
let lastThreadScreenLayout: {
  windowWidth: number;
  windowHeight: number;
  width: number;
  height: number;
} | null = null;
let lastThreadComposerHeight: number | null = null;

export function ThreadDetailScreen(props: ThreadDetailScreenProps) {`,
    "ThreadDetailScreen cached layout dimensions",
  );
  out = replaceOnce(
    out,
    `  const windowHeight = useWindowDimensions().height;`,
    `  const { width: windowWidth, height: windowHeight } = useWindowDimensions();`,
    "ThreadDetailScreen windowWidth+windowHeight",
  );
  out = replaceOnce(
    out,
    `  const [composerHeight, setComposerHeight] = useState<number | null>(null);
  // The composer animates its height and reports a layout every frame. The feed follows those
  // frames on the UI thread through measureComposerOverlay; this is only an estimate, so committing
  // each frame would re-render the whole screen for the length of the animation.
  const composerHeightSettle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveComposerHeight = useSharedValue(0);
  const handleComposerHeightChange = (height: number) => {
    liveComposerHeight.set(height);
    setComposerHeight((current) => current ?? height);
    if (composerHeightSettle.current !== null) clearTimeout(composerHeightSettle.current);
    composerHeightSettle.current = setTimeout(() => {
      composerHeightSettle.current = null;
      setComposerHeight(height);
    }, COMPOSER_HEIGHT_SETTLE_MS);
  };`,
    `  const [composerHeight, setComposerHeight] = useState<number | null>(() => lastThreadComposerHeight);
  // The composer animates its height and reports a layout every frame. The feed follows those
  // frames on the UI thread through measureComposerOverlay; this is only an estimate, so committing
  // each frame would re-render the whole screen for the length of the animation.
  const composerHeightSettle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveComposerHeight = useSharedValue(0);
  const handleComposerHeightChange = (height: number) => {
    liveComposerHeight.set(height);
    if (height > 0) lastThreadComposerHeight = height;
    setComposerHeight((current) =>
      current !== null && Math.abs(current - height) <= 1 ? current : (current ?? height),
    );
    if (composerHeightSettle.current !== null) clearTimeout(composerHeightSettle.current);
    composerHeightSettle.current = setTimeout(() => {
      composerHeightSettle.current = null;
      setComposerHeight((current) =>
        current !== null && Math.abs(current - height) <= 1 ? current : height,
      );
    }, COMPOSER_HEIGHT_SETTLE_MS);
  };`,
    "ThreadDetailScreen seed composerHeight",
  );
  out = replaceOnce(
    out,
    `  const [lifecycleNow, setLifecycleNow] = useState(() => new Date().toISOString());
  useFocusEffect(
    useCallback(() => {
      setLifecycleNow(new Date().toISOString());
      const timer = setInterval(() => setLifecycleNow(new Date().toISOString()), 60_000);
      return () => clearInterval(timer);
    }, []),
  );`,
    `  const [lifecycleNow, setLifecycleNow] = useState(() => new Date().toISOString());
  useFocusEffect(
    useCallback(() => {
      setLifecycleNow((current) =>
        Date.now() - Date.parse(current) < 10_000 ? current : new Date().toISOString(),
      );
      const timer = setInterval(() => setLifecycleNow(new Date().toISOString()), 60_000);
      return () => clearInterval(timer);
    }, []),
  );`,
    "ThreadDetailScreen skip redundant focus lifecycleNow setState",
  );
  return replaceOnce(
    out,
    `  const [screenHeight, setScreenHeight] = useState<number | null>(null);
  const [screenWidth, setScreenWidth] = useState<number | null>(null);
  const handleScreenLayout = (event: LayoutChangeEvent) => {
    setScreenHeight(event.nativeEvent.layout.height);
    const width = Math.round(event.nativeEvent.layout.width);
    setScreenWidth((current) =>
      current !== null && Math.abs(current - width) <= 1 ? current : width,
    );
  };`,
    `  const initialScreenLayout =
    lastThreadScreenLayout &&
    lastThreadScreenLayout.windowWidth === windowWidth &&
    lastThreadScreenLayout.windowHeight === windowHeight
      ? lastThreadScreenLayout
      : null;
  const [screenHeight, setScreenHeight] = useState<number | null>(
    () => initialScreenLayout?.height ?? null,
  );
  const [screenWidth, setScreenWidth] = useState<number | null>(
    () => initialScreenLayout?.width ?? null,
  );
  const handleScreenLayout = (event: LayoutChangeEvent) => {
    const height = event.nativeEvent.layout.height;
    const width = Math.round(event.nativeEvent.layout.width);
    if (height > 0 && width > 0) {
      lastThreadScreenLayout = { windowWidth, windowHeight, width, height };
    }
    setScreenHeight((current) =>
      current !== null && Math.abs(current - height) <= 1 ? current : height,
    );
    setScreenWidth((current) =>
      current !== null && Math.abs(current - width) <= 1 ? current : width,
    );
  };`,
    "ThreadDetailScreen seed screenHeight/screenWidth",
  );
}, mountFastPathMarker);

patchFile("src/components/ProviderIcon.tsx", "provider-instance-badge-glass-contrast", (src) => {
  let out = replaceOnce(
    src,
    `  const accentColor = normalizeProviderAccentColor(props.accentColor);`,
    `${MARKER}
  const accentColor = normalizeProviderAccentColor(props.accentColor);
  const visibleSurfaceColor =
    props.surfaceColor &&
    props.surfaceColor !== "transparent" &&
    !/,\\s*0(?:\\.0+)?\\s*\\)$/.test(props.surfaceColor.trim())
      ? props.surfaceColor
      : undefined;`,
    "ProviderIcon visibleSurfaceColor",
  );
  out = replaceOnce(
    out,
    `      className={props.surfaceColor ? undefined : (props.surfaceClassName ?? "border-screen")}`,
    `      className={visibleSurfaceColor ? undefined : (props.surfaceClassName && props.surfaceClassName !== "border-screen" ? props.surfaceClassName : "border-screen android:border-border")}`,
    "ProviderIcon badge glass surface & border",
  );
  return replaceOnce(
    out,
    `        ...(props.surfaceColor ? { borderColor: props.surfaceColor } : {}),`,
    `        ...(visibleSurfaceColor ? { borderColor: visibleSurfaceColor } : {}),`,
    "ProviderIcon badge visible borderColor",
  );
});

patchFile(
  "src/features/cloud/ConnectOnboardingRouteScreen.tsx",
  "connect-onboarding-glass-cards",
  (src) => {
    let out = replaceOnce(
      src,
      `import { View } from "react-native";`,
      `${MARKER}
import type { ReactNode } from "react";
import { Platform, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
      "ConnectOnboardingRouteScreen imports",
    );
    out = replaceOnce(
      out,
      `          <View collapsable={false} className="rounded-[24px] bg-grouped-card p-5">
            <Text className="text-sm leading-normal text-foreground-muted">
              {gt\`Sign in to your T3 account to set up \${{ product: "T3 Connect" }}.\`}
            </Text>
          </View>`,
      `          <ConnectOnboardingGlassCard className="p-5">
            <Text className="text-sm leading-normal text-foreground-muted">
              {gt\`Sign in to your T3 account to set up \${{ product: "T3 Connect" }}.\`}
            </Text>
          </ConnectOnboardingGlassCard>`,
      "ConnectOnboardingRouteScreen signed-out card",
    );
    out = replaceOnce(
      out,
      `            <View collapsable={false} className="overflow-hidden rounded-[24px] bg-grouped-card">
              <ConnectionTracesSwitch />
            </View>`,
      `            <ConnectOnboardingGlassCard>
              <ConnectionTracesSwitch />
            </ConnectOnboardingGlassCard>`,
      "ConnectOnboardingRouteScreen connection traces card",
    );
    return (
      out +
      `
function ConnectOnboardingGlassCard(props: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        look="card"
        dark={themeAppearance === "dark"}
        cornerRadius={24}
        className={props.className}
      >
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return (
    <View
      collapsable={false}
      className={
        props.className
          ? \`overflow-hidden rounded-[24px] bg-grouped-card \${props.className}\`
          : "overflow-hidden rounded-[24px] bg-grouped-card"
      }
    >
      {props.children}
    </View>
  );
}
`
    );
  },
);

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/workflows/WorkflowTimeline.tsx"))) {
  patchFile(
    "src/features/workflows/WorkflowTimeline.tsx",
    "workflow-timeline-opaque-mark-fill",
    (src) => {
      let out = replaceOnce(
        src,
        `import { Pressable, StyleSheet, View } from "react-native";`,
        `${MARKER}
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
        "WorkflowTimeline imports",
      );
      return replaceOnce(
        out,
        `function usePalette(): Palette {
  return {
    working: colorOf(useResolveClassNames("text-primary"), "color"),
    input: colorOf(useResolveClassNames("text-warning-foreground"), "color"),
    muted: colorOf(useResolveClassNames("text-foreground-muted"), "color"),
    failed: colorOf(useResolveClassNames("text-danger-foreground"), "color"),
    rail: colorOf(useResolveClassNames("bg-border"), "backgroundColor"),
    screen: colorOf(useResolveClassNames("bg-screen"), "backgroundColor"),
  };
}`,
        `function usePalette(): Palette {
  const { themeVariables } = useAppearancePreferences();
  const resolvedScreen = colorOf(useResolveClassNames("bg-screen"), "backgroundColor");
  return {
    working: colorOf(useResolveClassNames("text-primary"), "color"),
    input: colorOf(useResolveClassNames("text-warning-foreground"), "color"),
    muted: colorOf(useResolveClassNames("text-foreground-muted"), "color"),
    failed: colorOf(useResolveClassNames("text-danger-foreground"), "color"),
    rail: colorOf(useResolveClassNames("bg-border"), "backgroundColor"),
    screen: Platform.OS === "android" ? themeVariables["--color-status-bar"] : resolvedScreen,
  };
}`,
        "WorkflowTimeline Android opaque backdrop fill for SVG marks",
      );
    },
  );
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/workflows/WorkflowStepCard.tsx"))) {
  patchFile("src/features/workflows/WorkflowStepCard.tsx", "workflow-step-card-glass", (src) => {
    let out = replaceOnce(
      src,
      `import { View } from "react-native";`,
      `${MARKER}
import { Platform, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
      "WorkflowStepCard imports",
    );
    return replaceOnce(
      out,
      `export function Card(props: { readonly tone?: "input" | "failed"; readonly children: ReactNode }) {
  return (
    <View
      className={cn(
        "gap-2 rounded-2xl border p-4",
        props.tone === "input"
          ? "border-warning-border bg-warning"
          : props.tone === "failed"
            ? "border-danger-border bg-danger/5"
            : "border-border bg-card",
      )}
    >
      {props.children}
    </View>
  );
}`,
      `export function Card(props: { readonly tone?: "input" | "failed"; readonly children: ReactNode }) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  if (Platform.OS === "android") {
    const accentColor =
      props.tone === "input"
        ? themeVariables["--color-warning-foreground"]
        : props.tone === "failed"
          ? themeVariables["--color-danger-foreground"]
          : null;
    return (
      <LiquidGlassSurface
        look="card"
        dark={themeAppearance === "dark"}
        cornerRadius={20}
        accentColor={accentColor}
        accentOpacity={accentColor ? 0.14 : null}
        className="gap-2 p-4"
      >
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return (
    <View
      className={cn(
        "gap-2 rounded-2xl border p-4",
        props.tone === "input"
          ? "border-warning-border bg-warning"
          : props.tone === "failed"
            ? "border-danger-border bg-danger/5"
            : "border-border bg-card",
      )}
    >
      {props.children}
    </View>
  );
}`,
      "WorkflowStepCard Android LiquidGlassSurface card",
    );
  });
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/workflows/WorkflowRunRouteScreen.tsx"))) {
  patchFile(
    "src/features/workflows/WorkflowRunRouteScreen.tsx",
    "workflow-run-reason-input-glass",
    (src) => {
      let out = replaceOnce(
        src,
        `import { useRef, useState } from "react";
import { Pressable, View } from "react-native";`,
        `${MARKER}
import { type ComponentProps, useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
        "WorkflowRunRouteScreen imports",
      );
      out = replaceOnce(
        out,
        `          <View className="gap-1">
            <TextInput
              autoFocus`,
        `          <View className="gap-1">
            <WorkflowReasonInput
              autoFocus`,
        "WorkflowRunRouteScreen reason input glass",
      );
      return (
        out +
        `
function WorkflowReasonInput(props: ComponentProps<typeof TextInput>) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS !== "android") return <TextInput {...props} />;
  return (
    <LiquidGlassSurface look="input" dark={themeAppearance === "dark"} cornerRadius={16}>
      <TextInput {...props} className="border-0 bg-transparent" />
    </LiquidGlassSurface>
  );
}
`
      );
    },
  );
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/workflows/WorkflowRunsAbout.tsx"))) {
  patchFile("src/features/workflows/WorkflowRunsAbout.tsx", "workflow-runs-about-glass", (src) => {
    let out = replaceOnce(
      src,
      `import { Pressable, View } from "react-native";`,
      `${MARKER}
import type { ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
      "WorkflowRunsAbout imports",
    );
    out = replaceOnce(
      out,
      `          <Pressable
            key={\`\${environmentId}:\${node.run.runId}\`}
            accessibilityRole="button"
            accessibilityLabel={\`\${node.run.title}, \${state.word}\`}
            onPress={() =>
              navigation.dispatch(
                StackActions.push("WorkflowRun", {
                  environmentId,
                  runId: node.run.runId,
                }),
              )
            }
            className="flex-row items-center gap-2 rounded-2xl bg-grouped-card p-3 active:opacity-70"
          >`,
      `          <WorkflowRunsAboutCard
            key={\`\${environmentId}:\${node.run.runId}\`}
            accessibilityLabel={\`\${node.run.title}, \${state.word}\`}
            onPress={() =>
              navigation.dispatch(
                StackActions.push("WorkflowRun", {
                  environmentId,
                  runId: node.run.runId,
                }),
              )
            }
          >`,
      "WorkflowRunsAbout open glass card",
    );
    out = replaceOnce(
      out,
      `            <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
          </Pressable>`,
      `            <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
          </WorkflowRunsAboutCard>`,
      "WorkflowRunsAbout close glass card",
    );
    return (
      out +
      `
function WorkflowRunsAboutCard(props: {
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel}
        onPress={props.onPress}
        className="active:opacity-70"
      >
        <LiquidGlassSurface
          look="card"
          dark={themeAppearance === "dark"}
          cornerRadius={16}
          className="flex-row items-center gap-2 p-3"
        >
          {props.children}
        </LiquidGlassSurface>
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      className="flex-row items-center gap-2 rounded-2xl bg-grouped-card p-3 active:opacity-70"
    >
      {props.children}
    </Pressable>
  );
}
`
    );
  });
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/threads/FeedbackRequestCard.tsx"))) {
  patchFile(
    "src/features/threads/FeedbackRequestCard.tsx",
    "feedback-request-card-glass",
    (src) => {
      let out = replaceOnce(
        src,
        `import { useRef, useState } from "react";
import { Pressable, View, type ColorValue } from "react-native";`,
        `${MARKER}
import { type ReactNode, useRef, useState } from "react";
import { Platform, Pressable, View, type ColorValue } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
        "FeedbackRequestCard imports",
      );
      out = replaceOnce(
        out,
        `  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">`,
        `  return (
    <PendingFeedbackGlassCard>`,
        "FeedbackRequestCard open glass card",
      );
      out = replaceOnce(
        out,
        `      <Button
        label={gt\`Don't send\`}
        tone="text"
        disabled={submitting || !canAnswer}
        onPress={() => void send("decline")}
      />
    </View>
  );`,
        `      <Button
        label={gt\`Don't send\`}
        tone="text"
        disabled={submitting || !canAnswer}
        onPress={() => void send("decline")}
      />
    </PendingFeedbackGlassCard>
  );`,
        "FeedbackRequestCard close glass card",
      );
      return (
        out +
        `
function PendingFeedbackGlassCard(props: { readonly children: ReactNode }) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        look="card"
        dark={themeAppearance === "dark"}
        cornerRadius={20}
        className="mb-3 gap-3 p-4"
      >
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      {props.children}
    </View>
  );
}
`
      );
    },
  );
}

patchFile("src/components/ui/Toast.tsx", "toast-android-glass-tone-and-disclosure", (src) => {
  let out = replaceOnce(
    src,
    `import { GlassSurface } from "./GlassSurface";`,
    `${MARKER}
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { GlassSurface } from "./GlassSurface";`,
    "Toast glass imports",
  );
  out = replaceOnce(
    out,
    `  const { colorScheme } = useControlTheme();`,
    `  const { colors, colorScheme } = useControlTheme();`,
    "Toast control theme colors",
  );
  out = replaceOnce(
    out,
    `    <GlassSurface
      key={props.glassReady === false ? "entering" : "settled"}
      chrome={Platform.OS === "ios" && colorScheme === "dark" ? "none" : undefined}
      tintColor={Platform.OS === "ios" ? null : undefined}
      className={Platform.OS === "ios" ? "bg-transparent p-2" : "p-3"}
      style={{ borderRadius }}
    >`,
    `    <GlassSurface
      key={props.glassReady === false ? "entering" : "settled"}
      chrome={Platform.OS === "ios" && colorScheme === "dark" ? "none" : undefined}
      androidAccentColor={
        props.tone === "danger"
          ? colors["--color-danger-foreground"]
          : props.tone === "warning"
            ? colors["--color-warning-foreground"]
            : null
      }
      androidAccentOpacity={props.tone === "danger" || props.tone === "warning" ? 0.14 : null}
      tintColor={Platform.OS === "ios" ? null : undefined}
      className={Platform.OS === "ios" ? "bg-transparent p-2" : "p-3"}
      style={{ borderRadius }}
    >`,
    "Toast warning and danger glass accent",
  );
  return replaceOnce(
    out,
    `function Disclosure(props: {
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
}) {
  const gt = useGT();
  const { expanded } = props;
  const turn = useDerivedValue(() =>
    withTiming(expanded ? 1 : 0, expanded ? ENTER_TIMING : COLLAPSE_TIMING),
  );
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: \`\${turn.value * 180}deg\` }],
  }));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt\`Details\`}
      accessibilityState={{ expanded }}
      hitSlop={4}
      onPress={() => props.onExpandedChange(!expanded)}
      className={cn(
        "items-center justify-center rounded-full bg-secondary active:opacity-70",
        Platform.OS === "ios" ? "size-10" : "size-12",
      )}
    >
      <Animated.View style={chevronStyle}>
        <SymbolView name="chevron.up" size={16} tintColorClassName="accent-secondary-foreground" />
      </Animated.View>
    </Pressable>
  );
}`,
    `function Disclosure(props: {
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
}) {
  const gt = useGT();
  const { colorScheme } = useControlTheme();
  const { expanded } = props;
  const turn = useDerivedValue(() =>
    withTiming(expanded ? 1 : 0, expanded ? ENTER_TIMING : COLLAPSE_TIMING),
  );
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: \`\${turn.value * 180}deg\` }],
  }));
  if (Platform.OS === "android") {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt\`Details\`}
        accessibilityState={{ expanded }}
        hitSlop={4}
        onPress={() => props.onExpandedChange(!expanded)}
        className="active:opacity-70"
      >
        <LiquidGlassSurface
          look="tonal"
          dark={colorScheme === "dark"}
          cornerRadius={999}
          className="size-12 items-center justify-center"
        >
          <Animated.View style={chevronStyle}>
            <SymbolView name="chevron.up" size={16} tintColorClassName="accent-foreground" />
          </Animated.View>
        </LiquidGlassSurface>
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt\`Details\`}
      accessibilityState={{ expanded }}
      hitSlop={4}
      onPress={() => props.onExpandedChange(!expanded)}
      className={cn(
        "items-center justify-center rounded-full bg-secondary active:opacity-70",
        Platform.OS === "ios" ? "size-10" : "size-12",
      )}
    >
      <Animated.View style={chevronStyle}>
        <SymbolView name="chevron.up" size={16} tintColorClassName="accent-secondary-foreground" />
      </Animated.View>
    </Pressable>
  );
}`,
    "Toast Disclosure Android glass button",
  );
});

patchFile(
  "src/features/connection/ConnectionEnvironmentRow.tsx",
  "connection-environment-row-transparent-android",
  (src) => {
    let out = replaceOnce(
      src,
      `import { Platform, Pressable, View } from "react-native";`,
      `${MARKER}
import { Platform, Pressable, View } from "react-native";`,
      "ConnectionEnvironmentRow marker",
    );
    return replaceOnce(
      out,
      `  return (
    <View className="bg-grouped-card">`,
      `  return (
    <View className={Platform.OS === "android" ? "bg-transparent" : "bg-grouped-card"}>`,
      "ConnectionEnvironmentRow transparent inside Android glass card",
    );
  },
);

patchFile(
  "src/features/threads/ThreadRouteScreen.tsx",
  "thread-route-button-android-glass",
  (src) => {
    let out = replaceOnce(
      src,
      `import { Platform, Pressable, View } from "react-native";`,
      `${MARKER}
import { Platform, Pressable, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
      "ThreadRouteScreen glass imports",
    );
    return replaceOnce(
      out,
      `function ThreadRouteButton(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly tone: "primary" | "secondary";
  readonly busy?: boolean;
}) {
  const busy = props.busy === true;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      onPress={props.onPress}
      className={cn(
        "min-h-[44px] flex-1 flex-row items-center justify-center gap-2 rounded-full px-3 active:opacity-70 android:min-h-[48px]",
        props.tone === "primary" ? "bg-primary" : "border border-foreground/15",
        busy && "opacity-55",
      )}
    >
      {busy ? <AppActivityIndicator size={14} colorClassName="accent-primary-foreground" /> : null}
      {/* Large text sizes shrink the label rather than clip it, so both buttons keep their width. */}
      <Text
        textRole="footnote"
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
        className={cn(
          "shrink font-t3-bold",
          props.tone === "primary" ? "text-primary-foreground" : "text-foreground",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}`,
      `function ThreadRouteButton(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly tone: "primary" | "secondary";
  readonly busy?: boolean;
}) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const dark = themeAppearance === "dark";
  const busy = props.busy === true;
  if (Platform.OS === "android") {
    const primary = props.tone === "primary";
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: busy, busy }}
        disabled={busy}
        onPress={props.onPress}
        className={cn("flex-1 active:opacity-70", busy && "opacity-55")}
      >
        <LiquidGlassSurface
          look={primary ? "primary" : "tonal"}
          dark={dark}
          cornerRadius={999}
          accentColor={primary ? themeVariables["--color-primary"] : null}
          accentOpacity={primary ? (dark ? 0.28 : 0.22) : null}
          className="min-h-[48px] flex-row items-center justify-center gap-2 px-3"
        >
          {busy ? <AppActivityIndicator size={14} colorClassName="accent-foreground" /> : null}
          {/* Large text sizes shrink the label rather than clip it, so both buttons keep their width. */}
          <Text
            textRole="footnote"
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
            className="shrink font-t3-bold text-foreground"
          >
            {props.label}
          </Text>
        </LiquidGlassSurface>
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      onPress={props.onPress}
      className={cn(
        "min-h-[44px] flex-1 flex-row items-center justify-center gap-2 rounded-full px-3 active:opacity-70 android:min-h-[48px]",
        props.tone === "primary" ? "bg-primary" : "border border-foreground/15",
        busy && "opacity-55",
      )}
    >
      {busy ? <AppActivityIndicator size={14} colorClassName="accent-primary-foreground" /> : null}
      {/* Large text sizes shrink the label rather than clip it, so both buttons keep their width. */}
      <Text
        textRole="footnote"
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
        className={cn(
          "shrink font-t3-bold",
          props.tone === "primary" ? "text-primary-foreground" : "text-foreground",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}`,
      "ThreadRouteButton Android glass pill",
    );
  },
);

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/threads/HandoffRequestCard.tsx"))) {
  patchFile(
    "src/features/threads/HandoffRequestCard.tsx",
    "handoff-request-card-glass",
    (src) => {
      let out = replaceOnce(
        src,
        `import { useRef, useState } from "react";
import { View, type ColorValue } from "react-native";`,
        `${MARKER}
import { type ReactNode, useRef, useState } from "react";
import { Platform, View, type ColorValue } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
        "HandoffRequestCard imports",
      );
      out = replaceOnce(
        out,
        `  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">`,
        `  return (
    <PendingHandoffGlassCard>`,
        "HandoffRequestCard open glass card",
      );
      out = replaceOnce(
        out,
        `      <Button
        label={gt\`Not now\`}
        tone="text"
        loading={busy === "decline"}
        disabled={busy !== null || !canMove}
        onPress={() =>
          void answer("decline", () =>
            cancel({
              environmentId: props.environmentId,
              input: { threadId: item.threadId, turnItemId: item.id },
            }),
          )
        }
      />
    </View>
  );`,
        `      <Button
        label={gt\`Not now\`}
        tone="text"
        loading={busy === "decline"}
        disabled={busy !== null || !canMove}
        onPress={() =>
          void answer("decline", () =>
            cancel({
              environmentId: props.environmentId,
              input: { threadId: item.threadId, turnItemId: item.id },
            }),
          )
        }
      />
    </PendingHandoffGlassCard>
  );`,
        "HandoffRequestCard close glass card",
      );
      return (
        out +
        `
function PendingHandoffGlassCard(props: { readonly children: ReactNode }) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        look="card"
        dark={themeAppearance === "dark"}
        cornerRadius={20}
        className="mb-3 gap-3 p-4"
      >
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      {props.children}
    </View>
  );
}
`
      );
    },
  );
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/threads/ThreadHandoffCard.tsx"))) {
  patchFile(
    "src/features/threads/ThreadHandoffCard.tsx",
    "thread-handoff-card-glass",
    (src) => {
      let out = replaceOnce(
        src,
        `import { useEffect, useEffectEvent, useState } from "react";
import { View } from "react-native";`,
        `${MARKER}
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { Platform, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
        "ThreadHandoffCard imports",
      );
      out = replaceOnce(
        out,
        `  return (
    <View className="mx-3 mb-2 gap-2 rounded-xl border border-border-subtle bg-screen p-3">
      <Text className="text-sm font-t3-bold text-foreground">`,
        `  return (
    <ThreadHandoffGlassCard>
      <Text className="text-sm font-t3-bold text-foreground">`,
        "AdoptMovedThread open glass card",
      );
      out = replaceOnce(
        out,
        `          onPress={() => void makeNormal()}
        />
      ) : null}
    </View>
  );`,
        `          onPress={() => void makeNormal()}
        />
      ) : null}
    </ThreadHandoffGlassCard>
  );`,
        "AdoptMovedThread close glass card",
      );
      out = replaceOnce(
        out,
        `  return (
    <View className="mx-3 mb-2 gap-2 rounded-xl border border-border-subtle bg-screen p-3">
      <Text
        className={cn(`,
        `  return (
    <ThreadHandoffGlassCard failed={handoff.state === "failed"}>
      <Text
        className={cn(`,
        "ThreadHandoffCard open glass card",
      );
      out = replaceOnce(
        out,
        `              void cancel({
                environmentId: thread.environmentId,
                input: { threadId: thread.id, handoffId: handoff.handoffId },
              });
            }}
          />
        </View>
      ) : null}
    </View>
  );`,
        `              void cancel({
                environmentId: thread.environmentId,
                input: { threadId: thread.id, handoffId: handoff.handoffId },
              });
            }}
          />
        </View>
      ) : null}
    </ThreadHandoffGlassCard>
  );`,
        "ThreadHandoffCard close glass card",
      );
      return (
        out +
        `
function ThreadHandoffGlassCard(props: {
  readonly failed?: boolean;
  readonly children: ReactNode;
}) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        look="composer"
        dark={themeAppearance === "dark"}
        cornerRadius={16}
        accentColor={props.failed ? themeVariables["--color-danger-foreground"] : null}
        accentOpacity={props.failed ? 0.14 : null}
        className="mx-3 mb-2 gap-2 p-3"
      >
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return (
    <View className="mx-3 mb-2 gap-2 rounded-xl border border-border-subtle bg-screen p-3">
      {props.children}
    </View>
  );
}
`
      );
    },
  );
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/settings/SettingsThreadRowsRouteScreen.tsx"))) {
  patchFile(
    "src/features/settings/SettingsThreadRowsRouteScreen.tsx",
    "settings-thread-rows-glass",
    (src) => {
      let out = replaceOnce(
        src,
        `import { Platform, Pressable, ScrollView, View } from "react-native";`,
        `${MARKER}
import { Platform, Pressable, ScrollView, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "./appearance/AppearancePreferencesProvider";`,
        "SettingsThreadRowsRouteScreen imports",
      );
      out = replaceOnce(
        out,
        `function PictureChoice(props: {
  readonly label: string;
  readonly picture: ReactNode;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.selected, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "flex-1 justify-between gap-3 rounded-[22px] border-2 bg-grouped-card p-3 active:opacity-70",
        props.selected ? "border-primary" : "border-transparent",
      )}
    >
      {props.picture}
      <View className="flex-row items-center gap-2 px-0.5">
        {props.selected ? (
          <View className="size-5 items-center justify-center rounded-full bg-primary">
            <SymbolView name="checkmark" size={12} tintColorClassName="accent-primary-foreground" />
          </View>
        ) : (
          <View className="size-5 rounded-full border-[1.5px] border-foreground-tertiary" />
        )}
        <Text
          className={cn(
            "shrink",
            props.selected
              ? "font-t3-bold text-foreground"
              : "font-t3-medium text-foreground-muted",
          )}
        >
          {props.label}
        </Text>
      </View>
    </Pressable>
  );
}`,
        `function PictureChoice(props: {
  readonly label: string;
  readonly picture: ReactNode;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const body = (
    <>
      {props.picture}
      <View className="flex-row items-center gap-2 px-0.5">
        {props.selected ? (
          <View className="size-5 items-center justify-center rounded-full bg-primary">
            <SymbolView name="checkmark" size={12} tintColorClassName="accent-primary-foreground" />
          </View>
        ) : (
          <View className="size-5 rounded-full border-[1.5px] border-foreground-tertiary" />
        )}
        <Text
          className={cn(
            "shrink",
            props.selected
              ? "font-t3-bold text-foreground"
              : "font-t3-medium text-foreground-muted",
          )}
        >
          {props.label}
        </Text>
      </View>
    </>
  );
  if (Platform.OS === "android") {
    return (
      <Pressable
        accessibilityRole="radio"
        accessibilityLabel={props.label}
        accessibilityState={{ checked: props.selected, disabled: props.disabled }}
        disabled={props.disabled}
        onPress={props.onPress}
        className={cn(
          "flex-1 rounded-[22px] border-2 active:opacity-70",
          props.selected ? "border-primary" : "border-transparent",
        )}
      >
        <LiquidGlassSurface
          look="card"
          dark={themeAppearance === "dark"}
          cornerRadius={20}
          accentColor={props.selected ? themeVariables["--color-primary"] : null}
          accentOpacity={props.selected ? 0.14 : null}
          className="flex-1 justify-between gap-3 p-3"
        >
          {body}
        </LiquidGlassSurface>
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.selected, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "flex-1 justify-between gap-3 rounded-[22px] border-2 bg-grouped-card p-3 active:opacity-70",
        props.selected ? "border-primary" : "border-transparent",
      )}
    >
      {body}
    </Pressable>
  );
}`,
        "SettingsThreadRowsRouteScreen PictureChoice glass card",
      );
      out = replaceOnce(
        out,
        `<View className="gap-1 rounded-xl bg-screen p-2">`,
        `<View className="gap-1 rounded-xl bg-screen android:border android:border-border-subtle android:bg-status-bar/65 p-2">`,
        "SettingsThreadRowsRouteScreen HeightSketch inset well",
      );
      out = replaceOnce(
        out,
        `<View className="h-16 items-center justify-center overflow-hidden rounded-xl bg-screen px-3">`,
        `<View className="h-16 items-center justify-center overflow-hidden rounded-xl bg-screen android:border android:border-border-subtle android:bg-status-bar/65 px-3">`,
        "SettingsThreadRowsRouteScreen ItemFormSheet preview well",
      );
      out = replaceOnce(
        out,
        `        <View className="rounded-full bg-grouped-card">
          <Button
            label={gt\`Reset to default\`}
            tone="text"
            fullWidth
            disabled={!ready || isDefaultSidebarRowLayout(layout, MOBILE_DEFAULT_STORED_LAYOUT)}
            onPress={() => {
              void save({
                transform: (current) => ({
                  threadRowLayout: {},
                  threadRowLayoutSetAt: editedAt(current),
                }),
              });
            }}
          />
        </View>`,
        `        <ThreadRowActionGlassPill>
          <Button
            label={gt\`Reset to default\`}
            tone="text"
            fullWidth
            disabled={!ready || isDefaultSidebarRowLayout(layout, MOBILE_DEFAULT_STORED_LAYOUT)}
            onPress={() => {
              void save({
                transform: (current) => ({
                  threadRowLayout: {},
                  threadRowLayoutSetAt: editedAt(current),
                }),
              });
            }}
          />
        </ThreadRowActionGlassPill>`,
        "SettingsThreadRowsRouteScreen reset pill glass",
      );
      out = replaceOnce(
        out,
        `          <View className="rounded-full bg-grouped-card">
            <Button
              label={gt\`Hide \${{ item: name }}\`}
              tone="text"
              fullWidth
              disabled={props.disabled}
              onPress={props.onHide}
            />
          </View>`,
        `          <ThreadRowActionGlassPill>
            <Button
              label={gt\`Hide \${{ item: name }}\`}
              tone="text"
              fullWidth
              disabled={props.disabled}
              onPress={props.onHide}
            />
          </ThreadRowActionGlassPill>`,
        "SettingsThreadRowsRouteScreen hide pill glass",
      );
      out = replaceOnce(
        out,
        `          <View className="flex-row gap-2 px-0.5">
            {([false, true] as const).map((value) => {
              const active = showsEnvironments === value;
              const label = value ? gt\`Multiple environments\` : gt\`One environment\`;
              return (
                <Pressable
                  key={String(value)}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  accessibilityState={{ selected: active }}
                  onPress={() => setSeveral(value)}
                  className={cn(
                    "flex-1 items-center rounded-full border px-3 py-1.5 active:opacity-70",
                    active
                      ? "border-primary bg-grouped-card"
                      : "border-transparent bg-grouped-card/60",
                  )}
                >
                  <Text
                    numberOfLines={1}
                    className={cn(
                      "text-xs",
                      active
                        ? "font-t3-bold text-foreground"
                        : "font-t3-medium text-foreground-muted",
                    )}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>`,
        `          <View className="flex-row gap-2 px-0.5">
            {([false, true] as const).map((value) => {
              const active = showsEnvironments === value;
              const label = value ? gt\`Multiple environments\` : gt\`One environment\`;
              return (
                <ThreadRowEnvironmentGlassPill
                  key={String(value)}
                  active={active}
                  label={label}
                  onPress={() => setSeveral(value)}
                />
              );
            })}
          </View>`,
        "SettingsThreadRowsRouteScreen environment scope glass pills",
      );
      return (
        out +
        `
function ThreadRowEnvironmentGlassPill(props: {
  readonly active: boolean;
  readonly label: string;
  readonly onPress: () => void;
}) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const labelNode = (
    <Text
      numberOfLines={1}
      className={cn(
        "text-xs",
        props.active
          ? "font-t3-bold text-foreground"
          : "font-t3-medium text-foreground-muted",
      )}
    >
      {props.label}
    </Text>
  );
  if (Platform.OS === "android") {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.label}
        accessibilityState={{ selected: props.active }}
        onPress={props.onPress}
        className={cn(
          "flex-1 rounded-full border active:opacity-70",
          props.active ? "border-primary" : "border-transparent",
        )}
      >
        <LiquidGlassSurface
          look="tonal"
          dark={themeAppearance === "dark"}
          cornerRadius={999}
          accentColor={props.active ? themeVariables["--color-primary"] : null}
          accentOpacity={props.active ? 0.16 : null}
          className="items-center px-3 py-1.5"
        >
          {labelNode}
        </LiquidGlassSurface>
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.active }}
      onPress={props.onPress}
      className={cn(
        "flex-1 items-center rounded-full border px-3 py-1.5 active:opacity-70",
        props.active
          ? "border-primary bg-grouped-card"
          : "border-transparent bg-grouped-card/60",
      )}
    >
      {labelNode}
    </Pressable>
  );
}

function ThreadRowActionGlassPill(props: { readonly children: ReactNode }) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface look="tonal" dark={themeAppearance === "dark"} cornerRadius={999}>
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return <View className="rounded-full bg-grouped-card">{props.children}</View>;
}
`
      );
    },
  );
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/settings/ThreadRowLayoutLanes.tsx"))) {
  patchFile(
    "src/features/settings/ThreadRowLayoutLanes.tsx",
    "thread-row-layout-lanes-glass-contrast",
    (src) => {
      let out = replaceOnce(
        src,
        `import { View } from "react-native";`,
        `${MARKER}
import { View } from "react-native";`,
        "ThreadRowLayoutLanes marker",
      );
      out = replaceOnce(
        out,
        `          <View className="rounded-full bg-grouped-card shadow-md">`,
        `          <View className="rounded-full bg-grouped-card android:border android:border-border android:bg-card-alt shadow-md">`,
        "ThreadRowLayoutLanes lifted chip surface",
      );
      return replaceOnce(
        out,
        `<Text className="text-xs font-t3-bold text-screen">{itemLabel(dragged)}</Text>`,
        `<Text className="text-xs font-t3-bold text-screen android:text-status-bar">{itemLabel(dragged)}</Text>`,
        "ThreadRowLayoutLanes lifted chip inverted text contrast",
      );
    },
  );
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/issues/IssueRouteScreen.tsx"))) {
  patchFile("src/features/issues/IssueRouteScreen.tsx", "issue-comment-card-glass", (src) => {
    let out = replaceOnce(
      src,
      `import { useContext, useState } from "react";`,
      `${MARKER}
import { type ReactNode, useContext, useState } from "react";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
      "IssueRouteScreen glass imports",
    );
    out = replaceOnce(
      out,
      `  return (
    <View
      className={
        comment.internal
          ? "gap-3 rounded-2xl border border-warning-border bg-warning p-3"
          : "gap-3 rounded-2xl bg-grouped-card p-3"
      }
    >`,
      `  return (
    <IssueCommentGlassCard internal={comment.internal === true}>`,
      "IssueCommentCard open glass card",
    );
    out = replaceOnce(
      out,
      `      {comment.reactions !== undefined ? (
        <IssueReactions
          params={props.params}
          reactions={comment.reactions}
          canReact={props.canReact}
          subjectId={comment.id}
        />
      ) : null}
    </View>`,
      `      {comment.reactions !== undefined ? (
        <IssueReactions
          params={props.params}
          reactions={comment.reactions}
          canReact={props.canReact}
          subjectId={comment.id}
        />
      ) : null}
    </IssueCommentGlassCard>`,
      "IssueCommentCard close glass card",
    );
    return (
      out +
      `
function IssueCommentGlassCard(props: {
  readonly internal: boolean;
  readonly children: ReactNode;
}) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        look="card"
        dark={themeAppearance === "dark"}
        cornerRadius={16}
        accentColor={props.internal ? themeVariables["--color-warning-foreground"] : null}
        accentOpacity={props.internal ? 0.14 : null}
        className="gap-3 p-3"
      >
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return (
    <View
      className={
        props.internal
          ? "gap-3 rounded-2xl border border-warning-border bg-warning p-3"
          : "gap-3 rounded-2xl bg-grouped-card p-3"
      }
    >
      {props.children}
    </View>
  );
}
`
    );
  });
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/browser/PreviewStreamWebView.tsx"))) {
  patchFile(
    "src/features/browser/PreviewStreamWebView.tsx",
    "preview-stream-dialog-glass",
    (src) => {
      let out = replaceOnce(
        src,
        `  type Ref,
} from "react";`,
        `${MARKER}
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
        "PreviewStreamWebView glass imports",
      );
      out = replaceOnce(
        out,
        `      {!compact && control?.dialog ? (
        <View className="absolute inset-x-3 top-16 gap-3 rounded-xl border border-secondary-border bg-secondary p-4">`,
        `      {!compact && control?.dialog ? (
        <PreviewDialogGlassCard>`,
        "PreviewStreamWebView open dialog card",
      );
      out = replaceOnce(
        out,
        `              {control.dialog.type === "prompt" ? (
                <TextInput`,
        `              {control.dialog.type === "prompt" ? (
                <PreviewDialogInput`,
        "PreviewStreamWebView prompt input",
      );
      out = replaceOnce(
        out,
        `              {control.dialog.type === "auth" ? (
                <>
                  <TextInput`,
        `              {control.dialog.type === "auth" ? (
                <>
                  <PreviewDialogInput`,
        "PreviewStreamWebView auth username input",
      );
      out = replaceOnce(
        out,
        `                    onChangeText={setPromptText}
                  />
                  <TextInput`,
        `                    onChangeText={setPromptText}
                  />
                  <PreviewDialogInput`,
        "PreviewStreamWebView auth password input",
      );
      out = replaceOnce(
        out,
        `            <AppText className="text-xs text-foreground-muted">
              {gt\`Take control to respond.\`}
            </AppText>
          )}
        </View>
      ) : null}`,
        `            <AppText className="text-xs text-foreground-muted">
              {gt\`Take control to respond.\`}
            </AppText>
          )}
        </PreviewDialogGlassCard>
      ) : null}`,
        "PreviewStreamWebView close dialog card",
      );
      return (
        out +
        `
function PreviewDialogGlassCard(props: { readonly children: ReactNode }) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        look="menu"
        dark={themeAppearance === "dark"}
        cornerRadius={16}
        className="absolute inset-x-3 top-16 gap-3 p-4"
      >
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return (
    <View className="absolute inset-x-3 top-16 gap-3 rounded-xl border border-secondary-border bg-secondary p-4">
      {props.children}
    </View>
  );
}

function PreviewDialogInput({ className, ...props }: ComponentProps<typeof TextInput>) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS !== "android") return <TextInput {...props} className={className} />;
  return (
    <LiquidGlassSurface look="input" dark={themeAppearance === "dark"} cornerRadius={12}>
      <TextInput
        {...props}
        className="min-h-[50px] border-0 bg-transparent px-3 py-2 text-foreground"
      />
    </LiquidGlassSurface>
  );
}
`
      );
    },
  );
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/files/EpubFilePreview.tsx"))) {
  patchFile("src/features/files/EpubFilePreview.tsx", "epub-file-preview-glass", (src) => {
    let out = replaceOnce(
      src,
      `      <View className="flex-1 bg-sheet" style={{ paddingTop: header }}>`,
      `${MARKER}
      <View className="flex-1 bg-sheet android:bg-transparent" style={{ paddingTop: header }}>`,
      "EpubFilePreview notice backdrop",
    );
    return replaceOnce(
      out,
      `      className="flex-1 bg-sheet"`,
      `      className="flex-1 bg-sheet android:bg-transparent"`,
      "EpubFilePreview viewer backdrop",
    );
  });
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/components/PdfPreview.android.tsx"))) {
  patchFile("src/components/PdfPreview.android.tsx", "pdf-preview-glass-backdrop", (src) => {
    return replaceOnce(
      src,
      `    <View className="flex-1 bg-card">`,
      `${MARKER}
    <View className="flex-1 bg-transparent">`,
      "PdfPreview transparent backdrop",
    );
  });
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/threads/ThreadWorkspaceSheet.tsx"))) {
  patchFile(
    "src/features/threads/ThreadWorkspaceSheet.tsx",
    "thread-workspace-sheet-glass",
    (src) => {
      let out = replaceOnce(
        src,
        `import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";`,
        `${MARKER}
import { type ReactNode, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
        "ThreadWorkspaceSheet glass imports",
      );
      out = replaceOnce(
        out,
        `  return (
    <View className="mb-2 gap-2 rounded-2xl border border-warning-border bg-warning p-3">`,
        `  return (
    <MissingWorkspaceGlassCard>`,
        "MissingWorkspaceCard open glass card",
      );
      out = replaceOnce(
        out,
        `      <Button
        label={workspace.checking ? gt\`Checking…\` : gt\`Check again\`}
        disabled={workspace.checking}
        tone="text"
        onPress={workspace.check}
      />
    </View>
  );`,
        `      <Button
        label={workspace.checking ? gt\`Checking…\` : gt\`Check again\`}
        disabled={workspace.checking}
        tone="text"
        onPress={workspace.check}
      />
    </MissingWorkspaceGlassCard>
  );`,
        "MissingWorkspaceCard close glass card",
      );
      out = replaceOnce(
        out,
        `      {mode === "project" ? (
        <View className="gap-2">
          {projects.map((project) => (
            <Pressable
              key={project.id}
              accessibilityRole="radio"
              accessibilityState={{ checked: selection === project.id }}
              disabled={pending}
              onPress={() => setSelection(project.id)}
              className={
                selection === project.id
                  ? "rounded-xl border border-primary bg-subtle p-3"
                  : "rounded-xl border border-subtle-strong p-3"
              }
            >
              <Text className="font-t3-medium">{project.title}</Text>
              <Text className="font-mono text-xs text-foreground-secondary">
                {project.workspaceRoot}
              </Text>
            </Pressable>
          ))}
          {!current?.isScratch ? (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ checked: selection === "scratch" }}
              disabled={pending}
              onPress={() => setSelection("scratch")}
              className={
                selection === "scratch"
                  ? "rounded-xl border border-primary bg-subtle p-3"
                  : "rounded-xl border border-subtle-strong p-3"
              }
            >
              <Text className="font-t3-medium">
                <T>No project</T>
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}`,
        `      {mode === "project" ? (
        <View className="gap-2">
          {projects.map((project) => (
            <WorkspaceChoiceGlassCard
              key={project.id}
              selected={selection === project.id}
              disabled={pending}
              onPress={() => setSelection(project.id)}
            >
              <Text className="font-t3-medium">{project.title}</Text>
              <Text className="font-mono text-xs text-foreground-secondary">
                {project.workspaceRoot}
              </Text>
            </WorkspaceChoiceGlassCard>
          ))}
          {!current?.isScratch ? (
            <WorkspaceChoiceGlassCard
              selected={selection === "scratch"}
              disabled={pending}
              onPress={() => setSelection("scratch")}
            >
              <Text className="font-t3-medium">
                <T>No project</T>
              </Text>
            </WorkspaceChoiceGlassCard>
          ) : null}
        </View>
      ) : null}`,
        "ThreadWorkspaceSheet choice glass cards",
      );
      return (
        out +
        `
function MissingWorkspaceGlassCard(props: { readonly children: ReactNode }) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        look="card"
        dark={themeAppearance === "dark"}
        cornerRadius={16}
        accentColor={themeVariables["--color-warning-foreground"]}
        accentOpacity={0.14}
        className="mb-2 gap-2 p-3"
      >
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return (
    <View className="mb-2 gap-2 rounded-2xl border border-warning-border bg-warning p-3">
      {props.children}
    </View>
  );
}

function WorkspaceChoiceGlassCard(props: {
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ checked: props.selected }}
        disabled={props.disabled}
        onPress={props.onPress}
        className={
          props.selected
            ? "overflow-hidden rounded-xl border border-primary active:opacity-70"
            : "overflow-hidden rounded-xl border border-transparent active:opacity-70"
        }
      >
        <LiquidGlassSurface
          look="card"
          dark={themeAppearance === "dark"}
          cornerRadius={11}
          accentColor={props.selected ? themeVariables["--color-primary"] : null}
          accentOpacity={props.selected ? 0.14 : null}
          className="p-3"
        >
          {props.children}
        </LiquidGlassSurface>
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: props.selected }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={
        props.selected
          ? "rounded-xl border border-primary bg-subtle p-3"
          : "rounded-xl border border-subtle-strong p-3"
      }
    >
      {props.children}
    </Pressable>
  );
}
`
      );
    },
  );
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/threads/ThreadListSelectionBar.tsx"))) {
  patchFile(
    "src/features/threads/ThreadListSelectionBar.tsx",
    "thread-list-selection-bar-glass",
    (src) => {
      let out = replaceOnce(
        src,
        `import { GlassSurface } from "../../components/ui/GlassSurface";`,
        `${MARKER}
import { GlassSurface } from "../../components/ui/GlassSurface";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";`,
        "ThreadListSelectionBar imports",
      );
      out = replaceOnce(
        out,
        `  const secondaryButtonFace = (enabled: boolean) => (
    <View
      className={cn(
        "min-h-[44px] flex-row items-center justify-center gap-1.5 rounded-full px-3.5",
        enabled ? "border border-secondary-border bg-secondary" : "bg-subtle-strong",
      )}
    >
      <SymbolView
        name="clock"
        size={15}
        tintColorClassName={enabled ? "accent-secondary-foreground" : "accent-foreground-muted"}
        type="monochrome"
        weight="semibold"
      />
      <AppText
        textRole="footnote"
        numberOfLines={1}
        className={cn(
          "min-w-0 shrink font-t3-medium",
          enabled ? "text-secondary-foreground" : "text-foreground-muted",
        )}
      >
        {secondaryLabel}
      </AppText>
    </View>
  );

  const moreButtonFace = (enabled: boolean) => (
    <View
      className={cn(
        "h-[44px] w-[44px] items-center justify-center rounded-full",
        enabled ? "border border-secondary-border bg-secondary" : "bg-subtle-strong",
      )}
    >
      <SymbolView
        name="ellipsis"
        size={18}
        tintColorClassName={enabled ? "accent-secondary-foreground" : "accent-foreground-muted"}
        type="monochrome"
        weight="semibold"
      />
    </View>
  );`,
        `  const secondaryButtonFace = (enabled: boolean) => {
    const content = (
      <>
        <SymbolView
          name="clock"
          size={15}
          tintColorClassName={enabled ? "accent-secondary-foreground" : "accent-foreground-muted"}
          type="monochrome"
          weight="semibold"
        />
        <AppText
          textRole="footnote"
          numberOfLines={1}
          className={cn(
            "min-w-0 shrink font-t3-medium",
            enabled ? "text-secondary-foreground" : "text-foreground-muted",
          )}
        >
          {secondaryLabel}
        </AppText>
      </>
    );
    if (Platform.OS === "android" && enabled) {
      return (
        <LiquidGlassSurface
          look="tonal"
          dark={colorScheme === "dark"}
          cornerRadius={999}
          className="min-h-[44px] flex-row items-center justify-center gap-1.5 px-3.5"
        >
          {content}
        </LiquidGlassSurface>
      );
    }
    return (
      <View
        className={cn(
          "min-h-[44px] flex-row items-center justify-center gap-1.5 rounded-full px-3.5",
          enabled ? "border border-secondary-border bg-secondary" : "bg-subtle-strong",
        )}
      >
        {content}
      </View>
    );
  };

  const moreButtonFace = (enabled: boolean) => {
    const icon = (
      <SymbolView
        name="ellipsis"
        size={18}
        tintColorClassName={enabled ? "accent-secondary-foreground" : "accent-foreground-muted"}
        type="monochrome"
        weight="semibold"
      />
    );
    if (Platform.OS === "android" && enabled) {
      return (
        <LiquidGlassSurface
          look="tonal"
          dark={colorScheme === "dark"}
          cornerRadius={999}
          className="h-[44px] w-[44px] items-center justify-center"
        >
          {icon}
        </LiquidGlassSurface>
      );
    }
    return (
      <View
        className={cn(
          "h-[44px] w-[44px] items-center justify-center rounded-full",
          enabled ? "border border-secondary-border bg-secondary" : "bg-subtle-strong",
        )}
      >
        {icon}
      </View>
    );
  };`,
        "ThreadListSelectionBar Android tonal glass buttons",
      );
      return replaceOnce(
        out,
        `    <GlassSurface
      chrome={Platform.OS === "ios" && colorScheme === "dark" ? "none" : undefined}
      tintColor={Platform.OS === "ios" ? null : undefined}
      className={Platform.OS === "ios" ? "bg-transparent" : undefined}
      style={{ borderRadius }}
    >`,
        `    <GlassSurface
      chrome={Platform.OS === "ios" && colorScheme === "dark" ? "none" : undefined}
      androidCornerRadius={borderRadius}
      tintColor={Platform.OS === "ios" ? null : undefined}
      className={Platform.OS === "ios" ? "bg-transparent" : undefined}
      style={{ borderRadius }}
    >`,
        "ThreadListSelectionBar GlassSurface corner radius",
      );
    },
  );
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/settings/CatalogPicker.tsx"))) {
  patchFile("src/features/settings/CatalogPicker.tsx", "catalog-picker-input-glass", (src) => {
    let out = replaceOnce(
      src,
      `import { type ReactNode, useState } from "react";
import { TextInput, View } from "react-native";`,
      `${MARKER}
import { type ComponentProps, type ReactNode, useState } from "react";
import { Platform, TextInput, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "./appearance/AppearancePreferencesProvider";`,
      "CatalogPicker imports",
    );
    out = replaceOnce(
      out,
      `        <TextInput
          accessibilityLabel={searchLabel}
          placeholder={placeholder}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!disabled}
          value={query}
          onChangeText={setQuery}
          className="rounded-lg bg-background px-3 py-2 text-foreground"
        />`,
      `        <CatalogSearchInput
          accessibilityLabel={searchLabel}
          placeholder={placeholder}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!disabled}
          value={query}
          onChangeText={setQuery}
        />`,
      "CatalogPicker search input glass",
    );
    return (
      out +
      `
function CatalogSearchInput(props: ComponentProps<typeof TextInput>) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  if (Platform.OS !== "android") {
    return (
      <TextInput
        {...props}
        className="rounded-lg bg-background px-3 py-2 text-foreground"
      />
    );
  }
  return (
    <LiquidGlassSurface look="input" dark={themeAppearance === "dark"} cornerRadius={12}>
      <TextInput
        {...props}
        placeholderTextColor={themeVariables["--color-placeholder"]}
        className="px-3 py-2 text-foreground"
      />
    </LiquidGlassSurface>
  );
}
`
    );
  });
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/settings/OpenRouterSignIn.tsx"))) {
  patchFile("src/features/settings/OpenRouterSignIn.tsx", "openrouter-signin-input-glass", (src) => {
    let out = replaceOnce(
      src,
      `import { useEffect, useState } from "react";
import { AppState, TextInput, View } from "react-native";`,
      `${MARKER}
import { type ComponentProps, useEffect, useState } from "react";
import { AppState, Platform, TextInput, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "./appearance/AppearancePreferencesProvider";`,
      "OpenRouterSignIn imports",
    );
    out = replaceOnce(
      out,
      `          <TextInput
            accessibilityLabel={gt\`Code from OpenRouter\`}
            placeholder={gt\`Code from OpenRouter\`}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            className="rounded-lg border border-border-subtle px-3 py-2 text-foreground"
            value={code}
            onChangeText={setCode}
          />`,
      `          <OpenRouterCodeInput
            accessibilityLabel={gt\`Code from OpenRouter\`}
            placeholder={gt\`Code from OpenRouter\`}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            value={code}
            onChangeText={setCode}
          />`,
      "OpenRouterSignIn code input glass",
    );
    return (
      out +
      `
function OpenRouterCodeInput(props: ComponentProps<typeof TextInput>) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  if (Platform.OS !== "android") {
    return (
      <TextInput
        {...props}
        className="rounded-lg border border-border-subtle px-3 py-2 text-foreground"
      />
    );
  }
  return (
    <LiquidGlassSurface look="input" dark={themeAppearance === "dark"} cornerRadius={12}>
      <TextInput
        {...props}
        placeholderTextColor={themeVariables["--color-placeholder"]}
        className="px-3 py-2 text-foreground"
      />
    </LiquidGlassSurface>
  );
}
`
    );
  });
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/settings/ReadAloudSection.tsx"))) {
  patchFile("src/features/settings/ReadAloudSection.tsx", "read-aloud-inputs-glass", (src) => {
    let out = replaceOnce(
      src,
      `import { useEffect, useRef, useState, useSyncExternalStore } from "react";`,
      `${MARKER}
import { type ComponentProps, useEffect, useRef, useState, useSyncExternalStore } from "react";`,
      "ReadAloudSection react import",
    );
    out = replaceOnce(
      out,
      `import { ScrollView, TextInput, View } from "react-native";`,
      `import { Platform, ScrollView, TextInput, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "./appearance/AppearancePreferencesProvider";`,
      "ReadAloudSection rn/glass imports",
    );
    out = replaceOnce(
      out,
      `            <TextInput
              accessibilityLabel={gt\`Read-aloud API key\`}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              textContentType="none"
              importantForAutofill="no"
              className="rounded-lg border border-border-subtle px-3 py-2 text-foreground"
              value={key}
              onChangeText={setKey}
            />`,
      `            <ReadAloudGlassInput
              accessibilityLabel={gt\`Read-aloud API key\`}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              textContentType="none"
              importantForAutofill="no"
              value={key}
              onChangeText={setKey}
            />`,
      "ReadAloudSection API key input glass",
    );
    out = replaceOnce(
      out,
      `                  <TextInput
                    accessibilityLabel={gt\`Read-aloud voice\`}
                    placeholder={gt\`Default voice\`}
                    value={settings.voice}
                    onChangeText={(voice) => change({ voice })}
                    autoCapitalize="none"
                    autoCorrect={false}
                    className="rounded-lg border border-border-subtle px-3 py-2 text-foreground"
                  />`,
      `                  <ReadAloudGlassInput
                    accessibilityLabel={gt\`Read-aloud voice\`}
                    placeholder={gt\`Default voice\`}
                    value={settings.voice}
                    onChangeText={(voice) => change({ voice })}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />`,
      "ReadAloudSection custom voice input glass",
    );
    return (
      out +
      `
function ReadAloudGlassInput(props: ComponentProps<typeof TextInput>) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  if (Platform.OS !== "android") {
    return (
      <TextInput
        {...props}
        className="rounded-lg border border-border-subtle px-3 py-2 text-foreground"
      />
    );
  }
  return (
    <LiquidGlassSurface look="input" dark={themeAppearance === "dark"} cornerRadius={12}>
      <TextInput
        {...props}
        placeholderTextColor={themeVariables["--color-placeholder"]}
        className="px-3 py-2 text-foreground"
      />
    </LiquidGlassSurface>
  );
}
`
    );
  });
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/settings/VoiceModelSection.tsx"))) {
  patchFile(
    "src/features/settings/VoiceModelSection.tsx",
    "voice-status-row-transparent-android",
    (src) => {
      return replaceOnce(
        src,
        `<View accessible className="bg-grouped-card">`,
        `${MARKER}
    <View accessible className={Platform.OS === "android" ? "bg-transparent" : "bg-grouped-card"}>`,
        "VoiceStatusRow transparent inside Android glass card",
      );
    },
  );
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/review/ReviewSheet.tsx"))) {
  patchFile("src/features/review/ReviewSheet.tsx", "review-selection-action-bar-glass", (src) => {
    let out = replaceOnce(
      src,
      `  type ReactElement,`,
      `${MARKER}
  type ReactElement,
  type ReactNode,`,
      "ReviewSheet ReactNode import",
    );
    out = replaceOnce(
      out,
      `import { Pressable, ScrollView, type NativeSyntheticEvent, StyleSheet, View } from "react-native";`,
      `import { Platform, Pressable, ScrollView, type NativeSyntheticEvent, StyleSheet, View } from "react-native";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";`,
      "ReviewSheet glass imports",
    );
    out = replaceOnce(
      out,
      `      <View className="gap-2.5 rounded-[22px] border border-border bg-card p-3">`,
      `      <ReviewSelectionGlassCard>`,
      "ReviewSelectionActionBar open glass card",
    );
    out = replaceOnce(
      out,
      `          ) : null}
        </View>
      </View>
    </View>
  );
}

interface ReviewNavigatorFile {`,
      `          ) : null}
        </View>
      </ReviewSelectionGlassCard>
    </View>
  );
}

function ReviewSelectionGlassCard(props: { readonly children: ReactNode }) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS === "android") {
    return (
      <LiquidGlassSurface
        look="composer"
        dark={themeAppearance === "dark"}
        cornerRadius={22}
        className="gap-2.5 p-3"
      >
        {props.children}
      </LiquidGlassSurface>
    );
  }
  return (
    <View className="gap-2.5 rounded-[22px] border border-border bg-card p-3">
      {props.children}
    </View>
  );
}

interface ReviewNavigatorFile {`,
      "ReviewSelectionActionBar close glass card",
    );
    return out;
  });
}

if (fs.existsSync(path.join(MOBILE_DIR, "src/features/voice-input/ComposerDictationControl.tsx"))) {
  patchFile(
    "src/features/voice-input/ComposerDictationControl.tsx",
    "composer-dictation-floating-error-glass",
    (src) => {
      let out = replaceOnce(
        src,
        `import { ComposerSurface } from "../../components/ComposerSurface";`,
        `${MARKER}
import { ComposerSurface } from "../../components/ComposerSurface";
import { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
        "ComposerDictationControl glass imports",
      );
      out = replaceOnce(
        out,
        `  const gt = useGT();
  const heardNothing = props.error !== null && props.code === "no-speech";`,
        `  const gt = useGT();
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const heardNothing = props.error !== null && props.code === "no-speech";`,
        "ComposerDictationError appearance",
      );
      out = replaceOnce(
        out,
        `  if (!props.error) return null;
  return (
    <View
      className={cn(
        "min-w-0 flex-row items-center gap-2 px-4 py-3",
        props.floating && "rounded-3xl border border-border bg-card",
      )}
    >`,
        `  if (!props.error) return null;
  const content = (
    <>`,
        "ComposerDictationError open content",
      );
      return replaceOnce(
        out,
        `      {heardNothing ? null : (
        <Pressable
          accessibilityLabel={gt\`Dismiss voice input error\`}
          accessibilityRole="button"
          className="size-7 items-center justify-center active:opacity-70"
          hitSlop={8}
          onPress={props.onDismiss}
        >
          <SymbolView
            name="xmark"
            size={12}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      )}
    </View>
  );`,
        `      {heardNothing ? null : (
        <Pressable
          accessibilityLabel={gt\`Dismiss voice input error\`}
          accessibilityRole="button"
          className="size-7 items-center justify-center active:opacity-70"
          hitSlop={8}
          onPress={props.onDismiss}
        >
          <SymbolView
            name="xmark"
            size={12}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      )}
    </>
  );
  if (Platform.OS === "android" && props.floating) {
    return (
      <LiquidGlassSurface
        look="card"
        dark={themeAppearance === "dark"}
        cornerRadius={24}
        accentColor={heardNothing ? null : themeVariables["--color-danger-foreground"]}
        accentOpacity={heardNothing ? null : 0.14}
        className="min-w-0 flex-row items-center gap-2 px-4 py-3"
      >
        {content}
      </LiquidGlassSurface>
    );
  }
  return (
    <View
      className={cn(
        "min-w-0 flex-row items-center gap-2 px-4 py-3",
        props.floating && "rounded-3xl border border-border bg-card",
      )}
    >
      {content}
    </View>
  );`,
        "ComposerDictationError Android floating glass",
      );
    },
  );
}

for (const [file, mock] of [
  ["components/ui/AppBar.android.test.tsx", 'vi.mock("../../liquid-glass/LiquidGlassHeader", () => ({ GLASS_HEADER_CONTENT_PADDING: 14, LiquidGlassHeader: () => null }));'],
  ["features/layout/workspace/workspace-tabs-state.test.ts", 'vi.mock("../../../liquid-glass/LiquidGlassSource", () => ({ LiquidGlassSource: ({ children }: { readonly children?: ReactNode }) => children }));'],
]) {
  patchFile(`src/${file}`, "glass-view-test-mock", (src) =>
    src.includes('vi.mock("react-native",')
      ? replaceOnce(src, 'vi.mock("react-native",', `${MARKER}\n${mock}\nvi.mock("react-native",`, `${file} native view mocks`)
      : replaceOnce(src, 'vi.mock("../../../components/ui/WorkspaceAppBar.android",', `${MARKER}\n${mock}\nvi.mock("../../../components/ui/WorkspaceAppBar.android",`, `${file} native view mocks`),
  );
}

patchFile("src/features/threads/ThreadGroupEditSheet.tsx", "thread-group-editor-glass-inputs", (src) => {
  let out = replaceOnce(src,
    'import { useState } from "react";',
    `${MARKER}\nimport { useState, type ComponentProps } from "react";\nimport { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";\nimport { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`,
    "thread group input imports");
  out = replaceOnce(out, 'import { Pressable, View } from "react-native";',
    'import { Platform, Pressable, View } from "react-native";', "thread group platform import");
  out = replaceOnce(out, '        <AppTextInput\n          className={`${inputStyle} flex-1`}',
    '        <ThreadGroupGlassInput\n          fill\n          className={inputStyle}', "thread group name input");
  out = replaceOnce(out, '      <AppTextInput\n        key={draft.mode}',
    '      <ThreadGroupGlassInput\n        key={draft.mode}', "thread group icon search input");
  return out + `
function ThreadGroupGlassInput({ fill, ...props }: ComponentProps<typeof AppTextInput> & { readonly fill?: boolean }) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS !== "android") return <AppTextInput {...props} className={fill ? \`\${props.className} flex-1\` : props.className} />;
  return (
    <LiquidGlassSurface look="input" dark={themeAppearance === "dark"} cornerRadius={12} style={fill ? { flex: 1 } : undefined}>
      <AppTextInput {...props} className={\`\${props.className ?? ""} bg-transparent\`} />
    </LiquidGlassSurface>
  );
}
`;
});

patchFile("src/features/pull-requests/PullRequestBodyToggle.tsx", "pull-request-body-toggle-glass", (src) => {
  let out = replaceOnce(src, 'import { Pressable, View } from "react-native";',
    `${MARKER}\nimport type { ReactNode } from "react";\nimport { Platform, Pressable, View } from "react-native";\nimport { LiquidGlassSurface } from "../../liquid-glass/LiquidGlassSurface";\nimport { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";`, "PR body toggle imports");
  out = replaceOnce(out, '        <View className="flex-row items-center gap-1.5 rounded-full border border-foreground/15 bg-grouped-card px-3 py-1">',
    '        <PullRequestBodyToggleSurface>', "PR body toggle open");
  out = replaceOnce(out, '        </View>\n      </Pressable>', '        </PullRequestBodyToggleSurface>\n      </Pressable>', "PR body toggle close");
  return out + `
function PullRequestBodyToggleSurface({ children }: { readonly children: ReactNode }) {
  const { themeAppearance } = useAppearancePreferences();
  if (Platform.OS !== "android") return <View className="flex-row items-center gap-1.5 rounded-full border border-foreground/15 bg-grouped-card px-3 py-1">{children}</View>;
  return <LiquidGlassSurface look="tonal" dark={themeAppearance === "dark"} cornerRadius={999} className="flex-row items-center gap-1.5 px-3 py-1">{children}</LiquidGlassSurface>;
}
`;
});

console.log("\n[hooks] Integration summary:");
for (const entry of results) {
  console.log(`  - ${entry.status.padEnd(15)} ${entry.hookName} (${entry.relPath})`);
}
console.log(`\nAll ${results.length} Liquid Glass hooks verified cleanly!`);
