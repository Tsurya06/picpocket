/**
 * Development-only readout of the app's real layout numbers.
 *
 * It answers one question: is a half-height screen the app's layout (the root
 * view is shorter than the window) or the phone's window (the window is shorter
 * than the screen, e.g. resized by the keyboard or split screen)?
 *
 *   win    – the window the app was given (useWindowDimensions)
 *   screen – the physical display (Dimensions.get('screen'))
 *   root   – the box the app's root view actually got
 *
 * The badge sits at the bottom edge of the root view, so if it is drawn in the
 * middle of the screen the app itself was laid out short; if it is at the very
 * bottom, the app fills its window and the missing part is outside the app.
 * The same line is printed to the Expo terminal.
 */
import { useEffect, useState, type JSX } from 'react';
import {
  Dimensions,
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface Size {
  readonly width: number;
  readonly height: number;
}

const round = (value: number): number => Math.round(value);

export function LayoutProbe(): JSX.Element {
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [root, setRoot] = useState<Size | null>(null);
  const screen = Dimensions.get('screen');

  useEffect(() => {
    const line = [
      `[layout] platform=${Platform.OS} ${String(Platform.Version)}`,
      `window=${round(win.width)}x${round(win.height)}`,
      `screen=${round(screen.width)}x${round(screen.height)}`,
      `root=${root ? `${round(root.width)}x${round(root.height)}` : 'pending'}`,
      `insets=${round(insets.top)}/${round(insets.bottom)}`,
      `scale=${win.scale}`,
    ].join(' ');
    console.log(line);
  }, [insets.bottom, insets.top, root, screen.height, screen.width, win.height, win.scale, win.width]);

  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setRoot((current) =>
          current && round(current.width) === round(width) && round(current.height) === round(height)
            ? current
            : { width, height },
        );
      }}
    >
      <View style={styles.badge}>
        <Text style={styles.text}>
          win {round(win.width)}×{round(win.height)} · screen {round(screen.width)}×
          {round(screen.height)}
        </Text>
        <Text style={styles.text}>
          root {root ? `${round(root.width)}×${round(root.height)}` : '…'} · insets{' '}
          {round(insets.top)}/{round(insets.bottom)} · {win.scale}x · {Platform.OS}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: 'absolute',
    left: 4,
    bottom: 2,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 4,
    backgroundColor: 'rgba(214,0,123,0.9)',
    gap: 1,
  },
  text: { color: '#ffffff', fontSize: 9, fontVariant: ['tabular-nums'] },
});
