import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { LayoutProbe } from '../components/LayoutProbe';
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

export default function RootLayout(): React.JSX.Element {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <VaultProvider>
          <Gate />
        </VaultProvider>
      </ThemeProvider>
      {__DEV__ ? <LayoutProbe /> : null}
    </SafeAreaProvider>
  );
}
