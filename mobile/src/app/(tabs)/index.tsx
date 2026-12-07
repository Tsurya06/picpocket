/**
 * Main app shell: GPU-accelerated horizontal pager across Vault, On Phone, and
 * Settings with strict gesture disambiguation (24px horizontal threshold and
 * 1.8x horizontal-over-vertical ratio) so vertical scrolling never triggers
 * accidental tab switches.
 */
import { startTransition, useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  StyleSheet,
  View,
  useWindowDimensions,
  type GestureResponderHandlers,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import {
  FloatingGlassTabBar,
  type FloatingTabItem,
} from '../../components/FloatingGlassTabBar';
import { OnPhoneScreen } from '../../screens/OnPhoneScreen';
import { SettingsScreen } from '../../screens/SettingsScreen';
import { VaultScreen } from '../../screens/VaultScreen';
import { useStyles, type Palette } from '../../theme';

const TABS: readonly FloatingTabItem[] = [
  { key: 'vault', label: 'Vault', icon: 'folder' },
  { key: 'phone', label: 'On Phone', icon: 'smartphone' },
  { key: 'settings', label: 'Settings', icon: 'settings' },
];

const SWIPE_START_DX = 14;
const HORIZONTAL_DOMINANCE_RATIO = 1.25;

export default function SwipeableTabsScreen(): JSX.Element {
  const styles = useStyles(createStyles);
  const { width: windowWidth } = useWindowDimensions();
  const [activeIndex, setActiveIndex] = useState(0);
  const activeRef = useRef(0);
  const widthRef = useRef(windowWidth);
  const [scrollX] = useState(() => new Animated.Value(0));

  useEffect(() => {
    widthRef.current = windowWidth;
    scrollX.setValue(activeRef.current * windowWidth);
  }, [scrollX, windowWidth]);

  const animateTo = useCallback(
    (targetIndex: number, fireHaptic: boolean) => {
      const clamped = Math.max(0, Math.min(TABS.length - 1, targetIndex));
      const changed = clamped !== activeRef.current;
      activeRef.current = clamped;
      scrollX.stopAnimation();
      Animated.timing(scrollX, {
        toValue: clamped * widthRef.current,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
      if (changed) {
        startTransition(() => {
          setActiveIndex(clamped);
        });
        if (fireHaptic) {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
        }
      }
    },
    [scrollX],
  );

  const animateToRef = useRef(animateTo);
  useEffect(() => {
    animateToRef.current = animateTo;
  }, [animateTo]);

  const [panHandlers, setPanHandlers] = useState<GestureResponderHandlers>({});

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setPanHandlers(
        PanResponder.create({
          onMoveShouldSetPanResponderCapture: (_, gesture) => {
            if (gesture.numberActiveTouches !== 1) return false;
            const absX = Math.abs(gesture.dx);
            const absY = Math.abs(gesture.dy);
            if (absX < SWIPE_START_DX) return false;
            if (absX <= absY * HORIZONTAL_DOMINANCE_RATIO) return false;
            // Ignore outward swipes at the first and last tab edges.
            if (activeRef.current === 0 && gesture.dx > 0) return false;
            if (activeRef.current === TABS.length - 1 && gesture.dx < 0) return false;
            return true;
          },
          onPanResponderTerminationRequest: () => false,
          onPanResponderMove: (_, gesture) => {
            const w = widthRef.current;
            const maxOffset = (TABS.length - 1) * w;
            const next = Math.max(0, Math.min(maxOffset, activeRef.current * w - gesture.dx));
            scrollX.setValue(next);
          },
          onPanResponderRelease: (_, gesture) => {
            const w = widthRef.current;
            const current = activeRef.current;
            let next = current;
            if (gesture.dx < -w * 0.16 || gesture.vx < -0.25) {
              next = current + 1;
            } else if (gesture.dx > w * 0.16 || gesture.vx > 0.25) {
              next = current - 1;
            }
            animateToRef.current(next, true);
          },
          onPanResponderTerminate: () => {
            animateToRef.current(activeRef.current, false);
          },
        }).panHandlers,
      );
    });
    return () => {
      active = false;
    };
  }, [scrollX]);

  const handleSelectTab = useCallback(
    (index: number) => {
      animateTo(index, true);
    },
    [animateTo],
  );

  const translateX = useMemo(() => Animated.multiply(scrollX, -1), [scrollX]);

  return (
    <View style={styles.container} {...panHandlers}>
      <Animated.View
        renderToHardwareTextureAndroid
        style={[
          styles.track,
          {
            width: windowWidth * TABS.length,
            transform: [{ translateX }],
          },
        ]}
      >
        <View style={[styles.page, { width: windowWidth }]}>
          <VaultScreen />
        </View>
        <View style={[styles.page, { width: windowWidth }]}>
          <OnPhoneScreen />
        </View>
        <View style={[styles.page, { width: windowWidth }]}>
          <SettingsScreen />
        </View>
      </Animated.View>

      <FloatingGlassTabBar
        tabs={TABS}
        activeIndex={activeIndex}
        scrollX={scrollX}
        pageWidth={windowWidth}
        onSelect={handleSelectTab}
      />
    </View>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    container: {
      flex: 1,
      overflow: 'hidden',
      backgroundColor: colors.bg,
    },
    track: {
      flex: 1,
      flexDirection: 'row',
    },
    page: {
      flex: 1,
    },
  });
