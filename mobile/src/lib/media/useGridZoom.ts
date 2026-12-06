/**
 * Pinch to change a grid's tile size, like the Photos app.
 *
 * While the fingers move, the only thing that changes is a native Animated
 * transform (a GPU scale anchored at the pinch point). React never re-renders
 * and the list never re-lays-out, so the grid tracks the fingers frame by
 * frame. When the fingers lift, the transform animates to the nearest tile
 * size and the grid swaps to that layout; the caller resets the transform in
 * the same frame (`reset()` inside a layout effect), so nothing jumps.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  type GestureResponderHandlers,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewStyle,
} from 'react-native';

type Touch = { readonly pageX: number; readonly pageY: number };

const distanceOf = (touches: readonly Touch[]): number => {
  const first = touches[0];
  const second = touches[1];
  if (!first || !second) return 0;
  return Math.hypot(first.pageX - second.pageX, first.pageY - second.pageY);
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export interface ZoomAnchor {
  /** Where the pinch was, measured from the top of the list on screen. */
  readonly focalY: number;
  /** The list's scroll offset when the fingers lifted. */
  readonly offset: number;
}

export interface GridZoomOptions {
  /** How far the grid may be scaled while the fingers are down. */
  readonly minScale?: number;
  readonly maxScale?: number;
  /**
   * The nearest layout for a raw pinch factor, expressed as a scale of the
   * current layout: old layout at this scale looks like the new layout at 1.
   */
  readonly snap: (factor: number) => number;
  /** Swap to the layout that matches `settled` (a state update). */
  readonly commit: (settled: number, anchor: ZoomAnchor) => void;
}

export interface GridZoom {
  /** Attach to the animated wrapper so the pinch point can be measured. */
  readonly hostRef: (node: ComponentRef<typeof Animated.View> | null) => void;
  readonly panHandlers: GestureResponderHandlers;
  readonly onLayout: (event: LayoutChangeEvent) => void;
  readonly onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  readonly style: Animated.WithAnimatedValue<ViewStyle>;
  /** True while two fingers are down, so the list can stop scrolling. */
  readonly zooming: boolean;
  /** Puts the transform back to neutral; call after the new layout rendered. */
  readonly reset: () => void;
}

const SNAP_MS = 140;

export function useGridZoom(options: GridZoomOptions): GridZoom {
  // The callbacks close over grid state that changes on every commit, so they
  // are read through a ref instead of being recreated (and re-attached).
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const [scale] = useState(() => new Animated.Value(1));
  const [shiftX] = useState(() => new Animated.Value(0));
  const [shiftY] = useState(() => new Animated.Value(0));
  const [zooming, setZooming] = useState(false);

  const host = useRef<ComponentRef<typeof Animated.View> | null>(null);
  const frame = useRef({ x: 0, y: 0, width: 0, height: 0 });
  const focal = useRef({ x: 0, y: 0 });
  const gesture = useRef<{ distance: number; factor: number } | null>(null);
  const offset = useRef(0);
  const settling = useRef(false);

  const measure = useCallback(() => {
    host.current?.measureInWindow((x, y, width, height) => {
      if (width > 0 && height > 0) frame.current = { x, y, width, height };
    });
  }, []);

  /** Scale about the pinch point instead of the middle of the grid. */
  const place = useCallback(
    (factor: number) => {
      const { width, height } = frame.current;
      scale.setValue(factor);
      shiftX.setValue((1 - factor) * (focal.current.x - width / 2));
      shiftY.setValue((1 - factor) * (focal.current.y - height / 2));
    },
    [scale, shiftX, shiftY],
  );

  const reset = useCallback(() => {
    settling.current = false;
    scale.stopAnimation();
    shiftX.stopAnimation();
    shiftY.stopAnimation();
    scale.setValue(1);
    shiftX.setValue(0);
    shiftY.setValue(0);
  }, [scale, shiftX, shiftY]);

  const stopAll = useCallback(() => {
    scale.stopAnimation();
    shiftX.stopAnimation();
    shiftY.stopAnimation();
  }, [scale, shiftX, shiftY]);

  const finish = useCallback(() => {
    const started = gesture.current;
    gesture.current = null;
    setZooming(false);
    if (!started || Math.abs(started.factor - 1) < 0.02) {
      reset();
      return;
    }

    const settled = latest.current.snap(started.factor);
    const { width, height } = frame.current;
    const toX = (1 - settled) * (focal.current.x - width / 2);
    const toY = (1 - settled) * (focal.current.y - height / 2);
    settling.current = true;

    Animated.parallel([
      Animated.timing(scale, {
        toValue: settled,
        duration: SNAP_MS,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(shiftX, {
        toValue: toX,
        duration: SNAP_MS,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(shiftY, {
        toValue: toY,
        duration: SNAP_MS,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    ]).start(({ finished: done }) => {
      if (!done || !settling.current) return;
      latest.current.commit(settled, {
        focalY: focal.current.y,
        offset: offset.current,
      });
    });
  }, [reset, scale, shiftX, shiftY]);

  const [panHandlers, setPanHandlers] = useState<GestureResponderHandlers>({});
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setPanHandlers(
        PanResponder.create({
          // Capture runs parent-first, so two fingers never scroll the list nor
          // press a tile: the grid takes the gesture itself.
          onStartShouldSetPanResponderCapture: (event) =>
            event.nativeEvent.touches.length >= 2,
          onMoveShouldSetPanResponderCapture: (event) =>
            event.nativeEvent.touches.length >= 2,
          onPanResponderGrant: (event) => {
            const touches = event.nativeEvent.touches;
            const distance = distanceOf(touches);
            if (touches.length < 2 || distance < 12) return;
            const first = touches[0];
            const second = touches[1];
            if (!first || !second) return;
            // A fresh pinch cancels a snap that was still running.
            settling.current = false;
            stopAll();
            measure();
            focal.current = {
              x: (first.pageX + second.pageX) / 2 - frame.current.x,
              y: (first.pageY + second.pageY) / 2 - frame.current.y,
            };
            gesture.current = { distance, factor: 1 };
            setZooming(true);
          },
          onPanResponderMove: (event) => {
            const started = gesture.current;
            const touches = event.nativeEvent.touches;
            if (!started || touches.length < 2 || started.distance < 12) return;
            const factor = clamp(
              distanceOf(touches) / started.distance,
              latest.current.minScale ?? 0.4,
              latest.current.maxScale ?? 2.6,
            );
            started.factor = factor;
            place(factor);
          },
          onPanResponderRelease: finish,
          onPanResponderTerminate: finish,
          onPanResponderTerminationRequest: () => false,
        }).panHandlers,
      );
    });
    return () => {
      active = false;
    };
  }, [finish, measure, place, stopAll]);

  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      frame.current = { ...frame.current, width, height };
      measure();
    },
    [measure],
  );

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = event.nativeEvent.contentOffset.y;
  }, []);

  const style = useMemo(
    () => ({ transform: [{ translateX: shiftX }, { translateY: shiftY }, { scale }] }),
    [scale, shiftX, shiftY],
  );

  const setHostRef = useCallback((node: ComponentRef<typeof Animated.View> | null) => {
    host.current = node;
  }, []);

  return {
    hostRef: setHostRef,
    panHandlers,
    onLayout,
    onScroll,
    style,
    zooming,
    reset,
  };
}
