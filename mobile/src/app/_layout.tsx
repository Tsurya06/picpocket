import { useEffect } from 'react';
import { AppState } from 'react-native';
import { deactivateKeepAwake } from 'expo-keep-awake';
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
  /*
   * The gallery mounts as soon as the vault is open. It paints the saved
   * channels and cached timeline immediately; Telegram connects behind it.
   */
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
 * Expo Go and development builds switch keep-awake on by themselves, which is
 * why the phone never dimmed while a project was open. A gallery should sleep
 * exactly like every other app, so the lock is released on start and whenever
 * the app comes back to the front. Nothing here keeps the screen on.
 */
function useReleaseKeepAwake(): void {
  useEffect(() => {
    const release = (): void => {
      void deactivateKeepAwake();
    };
    release();
    // Development clients enable it just after the project loads.
    const timer = setTimeout(release, 2500);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') release();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, []);
}

export default function RootLayout(): React.JSX.Element {
  useReleaseKeepAwake();
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <VaultProvider>
          <Gate />
        </VaultProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
