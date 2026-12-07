/**
 * Design tokens shared with the web app: the same light/dark palettes, and the
 * same idea of a theme switch that survives an app restart.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useColorScheme } from 'react-native';
import { getSetting, setSetting } from './lib/db';

export type ThemeMode = 'light' | 'dark';

export interface Palette {
  readonly bg: string;
  readonly surface: string;
  readonly elevated: string;
  readonly ink: string;
  readonly muted: string;
  readonly border: string;
  readonly accent: string;
  readonly accentInk: string;
  readonly accentSoft: string;
  readonly danger: string;
  readonly dangerSoft: string;
  readonly success: string;
  readonly successSoft: string;
}

export const palettes: Record<ThemeMode, Palette> = {
  light: {
    bg: '#ffffff',
    surface: '#f6f7f9',
    elevated: '#ffffff',
    ink: '#1f2023',
    muted: '#5f6368',
    border: '#e3e5e8',
    accent: '#1a73e8',
    accentInk: '#ffffff',
    accentSoft: '#e8f0fe',
    danger: '#d93025',
    dangerSoft: '#fce8e6',
    success: '#137333',
    successSoft: '#e6f4ea',
  },
  dark: {
    bg: '#0D0E11',
    surface: '#16181D',
    elevated: '#16181D',
    ink: '#FFFFFF',
    muted: 'rgba(255, 255, 255, 0.55)',
    border: 'rgba(255, 255, 255, 0.07)',
    accent: '#7BA4FF',
    accentInk: '#0D0E11',
    accentSoft: 'rgba(123, 164, 255, 0.14)',
    danger: '#F2726F',
    dangerSoft: 'rgba(242, 114, 111, 0.12)',
    success: '#4ADE80',
    successSoft: 'rgba(74, 222, 128, 0.12)',
  },
};

export const radius = { sm: 10, md: 14, lg: 20, pill: 999 } as const;
export const space = (n: number): number => n * 4;

interface ThemeContextValue {
  readonly mode: ThemeMode;
  readonly palette: Palette;
  readonly toggle: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const THEME_KEY = 'themeMode';

export function ThemeProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const systemScheme = useColorScheme();
  const [override, setOverride] = useState<ThemeMode | null>(null);
  const mode: ThemeMode = override ?? (systemScheme === 'dark' ? 'dark' : 'light');

  useEffect(() => {
    void getSetting(THEME_KEY)
      .then((value) => {
        if (value === 'dark' || value === 'light') setOverride(value);
      })
      .catch(() => undefined);
  }, []);

  const toggle = useCallback((): void => {
    const next: ThemeMode = mode === 'dark' ? 'light' : 'dark';
    setOverride(next);
    void setSetting(THEME_KEY, next).catch(() => undefined);
  }, [mode]);

  const value = useMemo<ThemeContextValue>(
    () => ({ mode, palette: palettes[mode], toggle }),
    [mode, toggle],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used inside ThemeProvider.');
  return context;
}

/**
 * Rebuilds a `StyleSheet` whenever the palette changes.
 *
 * The result is cached per palette and factory, so a grid of fifty tiles
 * shares one stylesheet instead of building fifty identical ones on mount.
 */
const styleCache = new WeakMap<Palette, Map<unknown, unknown>>();

export function useStyles<T>(factory: (palette: Palette) => T): T {
  const { palette } = useTheme();
  let byFactory = styleCache.get(palette);
  if (!byFactory) {
    byFactory = new Map();
    styleCache.set(palette, byFactory);
  }
  const cached = byFactory.get(factory) as T | undefined;
  if (cached !== undefined) return cached;
  const styles = factory(palette);
  byFactory.set(factory, styles);
  return styles;
}
