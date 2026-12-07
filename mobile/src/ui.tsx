import { useState, type JSX, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import { radius, space, useStyles, useTheme, type Palette } from './theme';

export function Screen({
  children,
  style,
  ...rest
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
} & ViewProps): JSX.Element {
  const styles = useStyles(createStyles);
  return (
    <View style={[styles.screen, style]} {...rest}>
      {children}
    </View>
  );
}

export function Card({
  title,
  subtitle,
  children,
  icon,
}: {
  title?: string;
  subtitle?: string;
  children: ReactNode;
  icon?: ReactNode;
}): JSX.Element {
  const styles = useStyles(createStyles);
  return (
    <View style={styles.card}>
      {icon ? <View style={styles.cardIcon}>{icon}</View> : null}
      {title ? <Text style={styles.cardTitle}>{title}</Text> : null}
      {subtitle ? <Text style={styles.cardSubtitle}>{subtitle}</Text> : null}
      {children}
    </View>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * A small spring on press. It runs on the UI thread (`useNativeDriver`), so a
 * tap feels physical without adding work to the JS thread.
 */
function useJelly(): {
  scale: Animated.Value;
  onPressIn: () => void;
  onPressOut: () => void;
} {
  const [scale] = useState(() => new Animated.Value(1));
  const to = (value: number): void => {
    Animated.spring(scale, {
      toValue: value,
      useNativeDriver: true,
      speed: 32,
      bounciness: 8,
    }).start();
  };
  return { scale, onPressIn: () => to(0.95), onPressOut: () => to(1) };
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  busy = false,
  small = false,
  icon,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  disabled?: boolean;
  busy?: boolean;
  small?: boolean;
  icon?: ReactNode;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const jelly = useJelly();
  const background =
    variant === 'primary'
      ? palette.accent
      : variant === 'danger'
        ? palette.dangerSoft
        : variant === 'secondary'
          ? palette.elevated
          : 'transparent';
  const textColor =
    variant === 'primary'
      ? palette.accentInk
      : variant === 'danger'
        ? palette.danger
        : variant === 'ghost'
          ? palette.muted
          : palette.ink;
  return (
    <AnimatedPressable
      accessibilityRole="button"
      onPress={onPress}
      onPressIn={jelly.onPressIn}
      onPressOut={jelly.onPressOut}
      disabled={disabled || busy}
      style={[
        styles.button,
        small && styles.buttonSmall,
        { backgroundColor: background, opacity: disabled || busy ? 0.5 : 1 },
        variant === 'secondary' ? styles.buttonOutline : null,
        { transform: [{ scale: jelly.scale }] },
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={textColor} /> : icon}
      <Text style={[styles.buttonLabel, small && styles.buttonLabelSmall, { color: textColor }]}>
        {label}
      </Text>
    </AnimatedPressable>
  );
}

export function IconButton({
  onPress,
  children,
  label,
}: {
  onPress: () => void;
  children: ReactNode;
  label: string;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const jelly = useJelly();
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onPressIn={jelly.onPressIn}
      onPressOut={jelly.onPressOut}
      style={[styles.iconButton, { transform: [{ scale: jelly.scale }] }]}
    >
      {children}
    </AnimatedPressable>
  );
}

/** Two-option switch, same as the web login's phone / QR toggle. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { readonly value: T; readonly label: string; readonly icon?: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  return (
    <View style={styles.segmented}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(option.value)}
            style={[styles.segment, active && { backgroundColor: palette.elevated }]}
          >
            {option.icon}
            <Text
              style={[styles.segmentLabel, { color: active ? palette.ink : palette.muted }]}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Toggle({
  label,
  description,
  value,
  onValueChange,
}: {
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { mode, palette } = useTheme();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      onPress={() => onValueChange(!value)}
      style={styles.toggleRow}
    >
      <View style={styles.toggleText}>
        <Text style={styles.toggleLabel}>{label}</Text>
        {description ? <Text style={styles.toggleDescription}>{description}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{
          false: mode === 'dark' ? 'rgba(255, 255, 255, 0.16)' : '#D4D6DC',
          true: palette.accent,
        }}
        thumbColor="#FFFFFF"
      />
    </Pressable>
  );
}

export function Chip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}): JSX.Element {
  const styles = useStyles(createStyles);
  return (
    <Pressable
      onPress={onPress}
      style={[styles.chip, active && styles.chipActive]}
      accessibilityRole="button"
    >
      <Text style={[styles.chipLabel, active && styles.chipLabelActive]}>{label}</Text>
    </Pressable>
  );
}

export function ProgressBar({
  fraction,
  label,
}: {
  fraction: number;
  label?: string;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const percent = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  return (
    <View style={styles.progressWrap}>
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: `${percent}%` }]} />
      </View>
      {label ? (
        <Text style={styles.progressLabel} numberOfLines={2}>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

export function Notice({
  tone,
  children,
}: {
  tone: 'info' | 'error' | 'success';
  children: ReactNode;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const background =
    tone === 'error' ? palette.dangerSoft : tone === 'success' ? palette.successSoft : palette.accentSoft;
  const foreground =
    tone === 'error' ? palette.danger : tone === 'success' ? palette.success : palette.accent;
  return (
    <View style={[styles.notice, { backgroundColor: background }]}>
      <Text style={[styles.noticeText, { color: foreground }]}>{children}</Text>
    </View>
  );
}

export function Label({ children }: { children: ReactNode }): JSX.Element {
  const styles = useStyles(createStyles);
  return <Text style={styles.label}>{children}</Text>;
}

export function Hint({ children }: { children: ReactNode }): JSX.Element {
  const styles = useStyles(createStyles);
  return <Text style={styles.hint}>{children}</Text>;
}

export function Value({ children }: { children: ReactNode }): JSX.Element {
  const styles = useStyles(createStyles);
  return <Text style={styles.value}>{children}</Text>;
}

export function Row({ children }: { children: ReactNode }): JSX.Element {
  const styles = useStyles(createStyles);
  return <View style={styles.row}>{children}</View>;
}

/** Two bars, exactly like the web auth screen's progress dots. */
export function StepBars({ step }: { step: 1 | 2 }): JSX.Element {
  const styles = useStyles(createStyles);
  return (
    <View style={styles.stepRow}>
      {[1, 2].map((value) => (
        <View key={value} style={[styles.stepBar, value <= step && styles.stepBarActive]} />
      ))}
    </View>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg, padding: space(4) },
    card: {
      backgroundColor: colors.surface,
      borderRadius: radius.lg,
      padding: space(5),
      gap: space(2),
      marginBottom: space(3),
    },
    cardIcon: {
      width: 48,
      height: 48,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.accentSoft,
      marginBottom: space(2),
    },
    cardTitle: { fontSize: 22, fontWeight: '600', color: colors.ink },
    cardSubtitle: { fontSize: 13, color: colors.muted, lineHeight: 19 },
    button: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: space(2),
      paddingVertical: space(3.5),
      paddingHorizontal: space(4),
      borderRadius: radius.md,
      minHeight: 48,
    },
    buttonSmall: { paddingVertical: space(2), paddingHorizontal: space(3), minHeight: 0 },
    buttonOutline: { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
    buttonLabel: { fontSize: 15, fontWeight: '600' },
    buttonLabelSmall: { fontSize: 12 },
    iconButton: {
      width: 40,
      height: 40,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pressed: { opacity: 0.6 },
    segmented: {
      flexDirection: 'row',
      backgroundColor: colors.surface,
      borderRadius: radius.pill,
      padding: 4,
      gap: 4,
    },
    segment: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: space(2),
      paddingVertical: space(2.5),
      borderRadius: radius.pill,
    },
    segmentLabel: { fontSize: 13, fontWeight: '600' },
    toggleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(3),
      paddingVertical: space(2),
    },
    toggleText: { flex: 1, gap: 2 },
    toggleLabel: { fontSize: 14, color: colors.ink },
    toggleDescription: { fontSize: 11, color: colors.muted, lineHeight: 16 },
    switchTrack: {
      width: 46,
      height: 28,
      borderRadius: radius.pill,
      backgroundColor: colors.border,
      padding: 3,
      justifyContent: 'center',
    },
    switchTrackOn: { backgroundColor: colors.accent },
    switchThumb: {
      width: 22,
      height: 22,
      borderRadius: radius.pill,
      backgroundColor: '#ffffff',
    },
    switchThumbOn: { alignSelf: 'flex-end' },
    chip: {
      paddingVertical: space(2),
      paddingHorizontal: space(3),
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    chipActive: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
    chipLabel: { fontSize: 12, color: colors.muted, fontWeight: '500' },
    chipLabelActive: { color: colors.accent },
    progressWrap: { gap: space(2) },
    progressTrack: {
      height: 6,
      borderRadius: radius.pill,
      backgroundColor: colors.border,
      overflow: 'hidden',
    },
    progressFill: { height: 6, backgroundColor: colors.accent },
    progressLabel: { fontSize: 12, color: colors.muted, lineHeight: 17 },
    notice: { borderRadius: radius.md, padding: space(3) },
    noticeText: { fontSize: 12, lineHeight: 17 },
    label: {
      fontSize: 11,
      color: colors.muted,
      textTransform: 'uppercase',
      letterSpacing: 0.6,
      marginBottom: space(1),
    },
    hint: { fontSize: 11, color: colors.muted, lineHeight: 16 },
    value: { fontSize: 14, color: colors.ink },
    row: { flexDirection: 'row', gap: space(2), alignItems: 'center', flexWrap: 'wrap' },
    stepRow: { flexDirection: 'row', gap: space(2), marginBottom: space(5) },
    stepBar: { height: 6, flex: 1, borderRadius: radius.pill, backgroundColor: colors.border },
    stepBarActive: { backgroundColor: colors.accent },
  });
