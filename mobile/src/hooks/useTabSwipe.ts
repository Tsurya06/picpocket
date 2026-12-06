/**
 * A left/right swipe on the screen body switches the two bottom tabs, the way
 * a pager feels. Vertical drags are left to the list/scroll view, and callers
 * can disable the gesture while another gesture owns the screen (e.g. a pinch).
 */
import { useEffect, useRef, useState } from 'react';
import { PanResponder, type GestureResponderHandlers } from 'react-native';
import { useRouter, type Href } from 'expo-router';

interface TabSwipeOptions {
  /** Swipe right goes here (the tab on the left). */
  readonly previous?: Href;
  /** Swipe left goes here (the tab on the right). */
  readonly next?: Href;
  readonly enabled?: boolean;
}

const MIN_DX = 18;
const SWITCH_DX = 56;

export function useTabSwipe(options: TabSwipeOptions): GestureResponderHandlers {
  const router = useRouter();
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const [panHandlers, setPanHandlers] = useState<GestureResponderHandlers>({});
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setPanHandlers(
        PanResponder.create({
          // Start only after a mostly-horizontal drag, so vertical scrolling and
          // taps inside the screen keep working untouched.
          onMoveShouldSetPanResponder: (_event, gesture) => {
            const current = latest.current;
            if (current.enabled === false) return false;
            return (
              Math.abs(gesture.dx) > MIN_DX &&
              Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.6
            );
          },
          onPanResponderRelease: (_event, gesture) => {
            const current = latest.current;
            if (gesture.dx <= -SWITCH_DX && current.next) {
              router.navigate(current.next);
            } else if (gesture.dx >= SWITCH_DX && current.previous) {
              router.navigate(current.previous);
            }
          },
        }).panHandlers,
      );
    });
    return () => {
      active = false;
    };
  }, [router]);

  return panHandlers;
}
