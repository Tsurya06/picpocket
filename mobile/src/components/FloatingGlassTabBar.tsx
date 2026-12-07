/**
 * Floating glass bottom navigation pill with a real-time scroll-synced jelly
 * indicator (translateX + horizontal stretch peaking mid-swipe) and haptic pop.
 */
import { memo, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Feather from '@expo/vector-icons/Feather';
import { useTheme, useStyles, type Palette } from '../theme';

export interface FloatingTabItem {
  readonly key: string;
  readonly label: string;
  readonly icon: keyof typeof Feather.glyphMap;
}

export const FloatingGlassTabBar = memo(function FloatingGlassTabBar({
  tabs,
  activeIndex,
  scrollX,
  pageWidth,
  onSelect,
}: {
  readonly tabs: readonly FloatingTabItem[];
  readonly activeIndex: number;
  readonly scrollX: Animated.Value;
  readonly pageWidth: number;
  readonly onSelect: (index: number) => void;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { mode, palette } = useTheme();
  const insets = useSafeAreaInsets();
  const [pillWidth, setPillWidth] = useState(0);

  // Per-tab icon scale for the subtle spring pop when a tab becomes active.
  const iconScales = useRef(tabs.map((_, idx) => new Animated.Value(idx === activeIndex ? 1.04 : 1))).current;

  useEffect(() => {
    tabs.forEach((_, idx) => {
      const anim = iconScales[idx];
      if (!anim) return;
      anim.stopAnimation();
      if (idx === activeIndex) {
        anim.setValue(1.06);
      }
      Animated.spring(anim, {
        toValue: 1.0,
        stiffness: 380,
        damping: 24,
        useNativeDriver: true,
      }).start();
    });
  }, [activeIndex, iconScales, tabs]);

  const innerWidth = Math.max(0, pillWidth - 8);
  const tabWidth = tabs.length > 0 ? innerWidth / tabs.length : 0;
  const safePageWidth = Math.max(1, pageWidth);

  const { translateX, scaleX, scaleY } = useMemo(() => {
    const progress = Animated.divide(scrollX, safePageWidth);
    const tx = progress.interpolate({
      inputRange: tabs.map((_, i) => i),
      outputRange: tabs.map((_, i) => i * tabWidth),
      extrapolate: 'clamp',
    });

    const stretchInput: number[] = [];
    const stretchXOutput: number[] = [];
    const stretchYOutput: number[] = [];
    for (let i = 0; i < tabs.length; i += 1) {
      stretchInput.push(i);
      stretchXOutput.push(1.0);
      stretchYOutput.push(1.0);
      if (i < tabs.length - 1) {
        stretchInput.push(i + 0.5);
        stretchXOutput.push(1.18);
        stretchYOutput.push(0.92);
      }
    }

    return {
      translateX: tx,
      scaleX: progress.interpolate({
        inputRange: stretchInput,
        outputRange: stretchXOutput,
        extrapolate: 'clamp',
      }),
      scaleY: progress.interpolate({
        inputRange: stretchInput,
        outputRange: stretchYOutput,
        extrapolate: 'clamp',
      }),
    };
  }, [safePageWidth, scrollX, tabWidth, tabs]);

  const glassBg =
    mode === 'dark' ? 'rgba(22, 24, 29, 0.90)' : 'rgba(255, 255, 255, 0.92)';
  const indicatorBg =
    mode === 'dark' ? 'rgba(123, 164, 255, 0.16)' : 'rgba(26, 115, 232, 0.12)';

  return (
    <View
      pointerEvents="box-none"
      style={[styles.wrap, { bottom: Math.max(insets.bottom, 10) + 6 }]}
    >
      <View
        onLayout={(event) => setPillWidth(event.nativeEvent.layout.width)}
        style={[styles.pill, { backgroundColor: glassBg }]}
      >
        {tabWidth > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.indicator,
              {
                width: tabWidth,
                backgroundColor: indicatorBg,
                transform: [{ translateX }, { scaleX }, { scaleY }],
              },
            ]}
          />
        ) : null}

        {tabs.map((tab, idx) => {
          const active = idx === activeIndex;
          const color = active ? palette.accent : palette.muted;
          return (
            <Pressable
              key={tab.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={tab.label}
              onPress={() => onSelect(idx)}
              style={styles.tabButton}
            >
              <Animated.View
                style={[
                  styles.tabInner,
                  { transform: [{ scale: iconScales[idx] ?? 1 }] },
                ]}
              >
                <Feather name={tab.icon} size={19} color={color} />
                <Text style={[styles.tabLabel, { color }]} numberOfLines={1}>
                  {tab.label}
                </Text>
              </Animated.View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
});

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    wrap: {
      position: 'absolute',
      left: 24,
      right: 24,
      alignItems: 'center',
    },
    pill: {
      width: '100%',
      maxWidth: 340,
      height: 58,
      borderRadius: 999,
      padding: 4,
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    indicator: {
      position: 'absolute',
      left: 4,
      top: 4,
      bottom: 4,
      borderRadius: 999,
    },
    tabButton: {
      flex: 1,
      height: '100%',
      alignItems: 'center',
      justifyContent: 'center',
    },
    tabInner: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: 2,
    },
    tabLabel: {
      fontSize: 11,
      fontWeight: '500',
    },
  });
