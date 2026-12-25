import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { FormSheet } from "react-native-screens";

import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { LiquidGlassBackdrop } from "../../liquid-glass/LiquidGlassBackdrop";
import { GLASS_BACKDROP_BASE_DARK, GLASS_BACKDROP_BASE_LIGHT } from "../../liquid-glass/liquidGlassTheme";
import { AppBar } from "./AppBar";
import { BottomSheetContext } from "./BottomSheetContext";
import { RoutedFormSheetContext } from "./RoutedFormSheetContext";
import { ScreenContent } from "./ScreenContent";
import { SheetOpenContext } from "./SheetOpenContext";
import type { SheetProps } from "./Sheet.types";
export type { SheetProps } from "./Sheet.types";

export function Sheet(props: SheetProps) {
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  const gt = useGT();
  const dark = themeAppearance === "dark";
  const [kept, setKept] = useState(true);
  const isOpen = kept && props.open !== false;
  const { confirm, pages = [] } = props;
  const page = pages.at(-1);
  const close = props.dismissDisabled
    ? undefined
    : (props.onCloseRequest ?? (() => setKept(false)));
  return (
    <FormSheet
      isOpen={isOpen}
      detents={props.fullHeight ? [0.9] : [0.5, 0.9]}
      prefersGrabberVisible={false}
      preventNativeDismiss={
        props.dismissDisabled || page !== undefined || props.onCloseRequest !== undefined
      }
      onNativeDismissPrevented={
        page ? page.onBack : props.dismissDisabled ? undefined : props.onCloseRequest
      }
      nativeContainerStyle={{ backgroundColor: dark ? GLASS_BACKDROP_BASE_DARK : GLASS_BACKDROP_BASE_LIGHT }}
      onDidAppear={props.onShown}
      onDismiss={props.onClose}
      onNativeDismiss={props.onClose}
    >
      <BottomSheetContext value>
        <RoutedFormSheetContext value={false}>
          {/* Android FormSheet does not bound flex children. */}
          <View collapsable={false} className="absolute inset-0">
            <LiquidGlassBackdrop dark={dark} accentColor={themeVariables["--color-primary"]}>
              {page ? (
                <AppBar
                  sheet
                  title={page.title}
                  onBack={page.onBack}
                  hideBottomBorder
                  {...(page.confirm ? { confirm: page.confirm } : {})}
                />
              ) : (
                <AppBar
                  sheet
                  title={props.title}
                  hideBottomBorder
                  {...(confirm
                    ? { confirm, onClose: close, closeAccessibilityLabel: gt`Cancel` }
                    : { onBack: close })}
                />
              )}
              <ScreenContent avoidsKeyboard={confirm !== undefined || page?.confirm !== undefined}>
                <SheetOpenContext value={isOpen}>
                  <View collapsable={false} className={page ? "hidden" : "flex-1"}>
                    {props.children}
                  </View>
                  {pages.map((entry) => (
                    <View
                      key={entry.key}
                      collapsable={false}
                      className={entry === page ? "flex-1" : "hidden"}
                    >
                      {entry.children}
                    </View>
                  ))}
                </SheetOpenContext>
              </ScreenContent>
              <View
                pointerEvents="none"
                className="absolute top-1 h-1 w-8 self-center rounded-full bg-header-foreground/40"
              />
            </LiquidGlassBackdrop>
          </View>
        </RoutedFormSheetContext>
      </BottomSheetContext>
    </FormSheet>
  );
}
