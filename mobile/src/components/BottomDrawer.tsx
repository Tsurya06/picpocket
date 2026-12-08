/**
 * Reusable bottom drawer sheet:
 * - Dragging the handle down past the threshold closes the drawer.
 * - Dragging the handle up expands it smoothly up to `maxHeightRatio`.
 */
import { useCallback, useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type GestureResponderHandlers,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { radius, useStyles, type Palette } from '../theme';

export interface BottomDrawerProps {
  readonly visible: boolean;
  readonly onClose: () => void;
  /** Initial height as a fraction of window height (default 0.62). */
  readonly initialHeightRatio?: number;
  /** Maximum height when dragged up (default 0.92). */
  readonly maxHeightRatio?: number;
  readonly children: ReactNode;
}

export function BottomDrawer({
  visible,
  onClose,
  initialHeightRatio = 0.62,
  maxHeightRatio = 0.92,
  children,
}: BottomDrawerProps): JSX.Element {
  const styles = useStyles(createStyles);
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();

  const minHeight = Math.round(windowHeight * initialHeightRatio);
  const maxHeight = Math.round(windowHeight * maxHeightRatio);

  const heightAnim = useRef(new Animated.Value(minHeight)).current;
  const currentHeightRef = useRef(minHeight);
  const dragStartHeightRef = useRef(minHeight);
  const minHeightRef = useRef(minHeight);
  const maxHeightRef = useRef(maxHeight);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    minHeightRef.current = minHeight;
    maxHeightRef.current = maxHeight;
    onCloseRef.current = onClose;
  }, [maxHeight, minHeight, onClose]);

  const animateHeight = useCallback(
    (toValue: number, done?: () => void) => {
      currentHeightRef.current = toValue;
      Animated.spring(heightAnim, {
        toValue,
        useNativeDriver: false,
        damping: 24,
        stiffness: 260,
        mass: 0.9,
      }).start(() => done?.());
    },
    [heightAnim],
  );

  useEffect(() => {
    if (!visible) return;
    currentHeightRef.current = minHeightRef.current;
    heightAnim.setValue(0);
    Animated.spring(heightAnim, {
      toValue: minHeightRef.current,
      useNativeDriver: false,
      damping: 24,
      stiffness: 260,
      mass: 0.9,
    }).start();
  }, [heightAnim, visible]);

  const [panHandlers, setPanHandlers] = useState<GestureResponderHandlers>({});
  useEffect(() => {
    const responder = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dy) > 4,
      onPanResponderGrant: () => {
        dragStartHeightRef.current = currentHeightRef.current;
      },
      onPanResponderMove: (_, gesture) => {
        const next = Math.max(
          80,
          Math.min(maxHeightRef.current, dragStartHeightRef.current - gesture.dy),
        );
        currentHeightRef.current = next;
        heightAnim.setValue(next);
      },
      onPanResponderRelease: (_, gesture) => {
        const min = minHeightRef.current;
        const max = maxHeightRef.current;
        const current = currentHeightRef.current;

        // Fast downward swipe or dragged below 68% of initial height closes.
        if (gesture.vy > 0.75 || current < min * 0.68) {
          Animated.timing(heightAnim, {
            toValue: 0,
            duration: 180,
            useNativeDriver: false,
          }).start(() => onCloseRef.current());
          return;
        }

        // Fast upward swipe or dragged above midpoint snaps to expanded limit.
        const midpoint = (min + max) / 2;
        if (gesture.vy < -0.55 || current > midpoint) {
          animateHeight(max);
          return;
        }

        animateHeight(min);
      },
    });
    const timer = setTimeout(() => {
      setPanHandlers(responder.panHandlers);
    }, 0);
    return () => clearTimeout(timer);
  }, [animateHeight, heightAnim]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <Pressable style={styles.dismissArea} onPress={onClose} />
        <Animated.View
          style={[
            styles.sheet,
            {
              height: heightAnim,
              paddingBottom: Math.max(insets.bottom, 16) + 8,
            },
          ]}
        >
          <View style={styles.handleZone} {...panHandlers}>
            <View style={styles.handle} />
          </View>
          <View style={styles.body}>{children}</View>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.62)',
      justifyContent: 'flex-end',
    },
    dismissArea: {
      flex: 1,
    },
    sheet: {
      backgroundColor: colors.bg,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    handleZone: {
      alignItems: 'center',
      paddingTop: 10,
      paddingBottom: 8,
    },
    handle: {
      width: 38,
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.border,
    },
    body: {
      flex: 1,
    },
  });
