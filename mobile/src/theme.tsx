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
    bg: '#0f1115',
    surface: '#16181d',
    elevated: '#1e2126',
    ink: '#e8eaed',
    muted: '#9aa0a6',
    border: '#2a2e35',
    accent: '#8ab4f8',
    accentInk: '#0b1020',
    accentSoft: '#1b2a41',
    danger: '#f28b82',
    dangerSoft: '#3b1d1b',
    success: '#81c995',
    successSoft: '#12301f',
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
  const [mode, setMode] = useState<ThemeMode>('light');

  useEffect(() => {
    void getSetting(THEME_KEY)
      .then((value) => {
        if (value === 'dark' || value === 'light') setMode(value);
      })
      .catch(() => undefined);
  }, []);

  const toggle = useCallback((): void => {
    setMode((current) => {
      const next: ThemeMode = current === 'dark' ? 'light' : 'dark';
      void setSetting(THEME_KEY, next).catch(() => undefined);
      return next;
    });
  }, []);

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

/** Rebuilds a `StyleSheet` whenever the palette changes. */
export function useStyles<T>(factory: (palette: Palette) => T): T {
  const { palette } = useTheme();
  return useMemo(() => factory(palette), [factory, palette]);
}
