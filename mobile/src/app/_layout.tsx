import type { ReactNode } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { VaultProvider, useVault } from '../state/VaultProvider';
import { Onboarding } from '../screens/Onboarding';
import { ThemeProvider, useTheme } from '../theme';

function Gate(): React.JSX.Element {
  const { stage } = useVault();
  const { mode, palette } = useTheme();
  const barStyle = mode === 'dark' ? 'light' : 'dark';
  if (stage !== 'ready') {
    return (
      <>
        <StatusBar style={barStyle} />
        <Onboarding />
      </>
    );
  }
  return (
    <>
      <StatusBar style={barStyle} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: palette.bg },
        }}
      />
    </>
  );
}

/**
 * The app shell always covers the whole window. On a device where the root
 * view ends up as tall as its content (seen on Android), the navigator only
 * paints the top part of the screen and the tab bar lands mid-screen, so the
 * shell is pinned to the window height.
 */
function Shell({ children }: { children: ReactNode }): React.JSX.Element {
  const { height } = useWindowDimensions();
  const { palette } = useTheme();
  return (
    <View style={{ flex: 1, minHeight: height, backgroundColor: palette.bg }}>{children}</View>
  );
}

export default function RootLayout(): React.JSX.Element {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <Shell>
          <VaultProvider>
            <Gate />
          </VaultProvider>
        </Shell>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
