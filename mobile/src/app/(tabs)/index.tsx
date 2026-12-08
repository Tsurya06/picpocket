/**
 * Main app shell: native horizontal pager across Vault, On Phone and Settings.
 *
 * ViewPager2 (`react-native-pager-view`) keeps the swipe on the UI thread
 * instead of driving a JS PanResponder. The secondary pages are pre-mounted
 * once the first frame is on screen and the UI is idle, so a swipe never has
 * to render a heavy screen mid-gesture. Their data work still waits for
 * selection, so opening the vault no longer starts the On Phone folder scan
 * or the Settings cache read.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import Feather from '@expo/vector-icons/Feather';
import PagerView, {
  type PagerViewOnPageSelectedEvent,
} from 'react-native-pager-view';
import {
  FloatingGlassTabBar,
  type FloatingTabItem,
} from '../../components/FloatingGlassTabBar';
import { OnPhoneScreen } from '../../screens/OnPhoneScreen';
import { SettingsScreen } from '../../screens/SettingsScreen';
import { VaultScreen } from '../../screens/VaultScreen';
import { useStyles, useTheme, type Palette } from '../../theme';

const AnimatedPagerView = Animated.createAnimatedComponent(PagerView);

const TABS: readonly FloatingTabItem[] = [
  { key: 'vault', label: 'Vault', icon: 'folder' },
  { key: 'phone', label: 'On Phone', icon: 'smartphone' },
  { key: 'settings', label: 'Settings', icon: 'settings' },
];

export default function SwipeableTabsScreen(): JSX.Element {
  const styles = useStyles(createStyles);
  const pagerRef = useRef<PagerView>(null);
  const scrollPosition = useRef(new Animated.Value(0)).current;
  const scrollOffset = useRef(new Animated.Value(0)).current;
  const scrollProgress = useMemo(
    () => Animated.add(scrollPosition, scrollOffset),
    [scrollOffset, scrollPosition],
  );
  const handlePageScroll = useMemo(
    () =>
      Animated.event(
        [{ nativeEvent: { position: scrollPosition, offset: scrollOffset } }],
        { useNativeDriver: true },
      ),
    [scrollOffset, scrollPosition],
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [visibleIndex, setVisibleIndex] = useState(0);
  const activeRef = useRef(0);
  const [mounted, setMounted] = useState<ReadonlySet<number>>(() => new Set([0]));
  const mountedRef = useRef(mounted);

  const mountPage = useCallback((index: number): void => {
    if (index < 0 || index >= TABS.length || mountedRef.current.has(index)) return;
    const next = new Set(mountedRef.current);
    next.add(index);
    mountedRef.current = next;
    setMounted(next);
  }, []);

  const handleSelectTab = useCallback(
    (index: number): void => {
      const clamped = Math.max(0, Math.min(TABS.length - 1, index));
      mountPage(clamped);
      pagerRef.current?.setPage(clamped);
      if (activeRef.current === clamped) return;
      activeRef.current = clamped;
      setActiveIndex(clamped);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    },
    [mountPage],
  );

  useEffect(() => {
    // Pre-mount the secondary tabs after the initial screen has painted, never
    // during onPageScroll, so a swipe cannot trigger their render on the JS
    // thread. Mounting is cheap: scanning and cache reads stay gated on
    // `active` until the page is selected. `InteractionManager` is gone from
    // RN 0.88; one post-commit delay is enough to stay off the first frame.
    const timer = setTimeout(() => {
      mountPage(1);
      mountPage(2);
    }, 300);
    return () => clearTimeout(timer);
  }, [mountPage]);

  const handlePageSelected = useCallback(
    (event: PagerViewOnPageSelectedEvent): void => {
      const index = Math.round(event.nativeEvent.position);
      mountPage(index);
      const changed = activeRef.current !== index;
      activeRef.current = index;
      setActiveIndex(index);
      // Heavy screens start their work only once the page has settled, not
      // while it is still sliding in.
      setVisibleIndex(index);
      if (changed) {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
      }
    },
    [mountPage],
  );

  return (
    <View style={styles.container}>
      <AnimatedPagerView
        ref={pagerRef}
        style={styles.pager}
        initialPage={0}
        orientation="horizontal"
        offscreenPageLimit={0}
        overScrollMode="never"
        onPageScroll={handlePageScroll}
        onPageSelected={handlePageSelected}
      >
        <View key="vault" style={styles.page} collapsable={false}>
          <VaultScreen />
        </View>
        <View key="phone" style={styles.page} collapsable={false}>
          {mounted.has(1) ? (
            <OnPhoneScreen active={visibleIndex === 1} />
          ) : (
            <TabPlaceholder icon="smartphone" label="On Phone" />
          )}
        </View>
        <View key="settings" style={styles.page} collapsable={false}>
          {mounted.has(2) ? (
            <SettingsScreen active={visibleIndex === 2} />
          ) : (
            <TabPlaceholder icon="settings" label="Settings" />
          )}
        </View>
      </AnimatedPagerView>

      <FloatingGlassTabBar
        tabs={TABS}
        activeIndex={activeIndex}
        scrollProgress={scrollProgress}
        onSelect={handleSelectTab}
      />
    </View>
  );
}

function TabPlaceholder({
  icon,
  label,
}: {
  readonly icon: keyof typeof Feather.glyphMap;
  readonly label: string;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  return (
    <View style={styles.placeholder}>
      <Feather name={icon} size={24} color={palette.muted} />
      <Text style={[styles.placeholderText, { color: palette.muted }]}>{label}</Text>
    </View>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.bg,
    },
    pager: {
      flex: 1,
    },
    page: {
      flex: 1,
      backgroundColor: colors.bg,
    },
    placeholder: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: colors.bg,
    },
    placeholderText: {
      fontSize: 13,
      fontWeight: '500',
    },
  });
