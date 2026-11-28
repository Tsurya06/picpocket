import { Tabs } from 'expo-router';
import { Text } from 'react-native';
import { useTheme } from '../../theme';

const icon = (glyph: string) => (): React.JSX.Element =>
  <Text style={{ fontSize: 18 }}>{glyph}</Text>;

export default function TabsLayout(): React.JSX.Element {
  const { palette } = useTheme();
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: palette.bg },
        headerTitleStyle: { fontSize: 16, color: palette.ink },
        headerShadowVisible: false,
        tabBarStyle: {
          backgroundColor: palette.bg,
          borderTopColor: palette.border,
        },
        sceneStyle: { backgroundColor: palette.bg },
        tabBarActiveTintColor: palette.accent,
        tabBarInactiveTintColor: palette.muted,
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Photos', tabBarIcon: icon('🖼️') }} />
      <Tabs.Screen name="whatsapp" options={{ title: 'WhatsApp', tabBarIcon: icon('💬') }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings', tabBarIcon: icon('⚙️') }} />
    </Tabs>
  );
}
