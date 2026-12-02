import { View, useWindowDimensions } from 'react-native';
import { Tabs } from 'expo-router';
import Feather from '@expo/vector-icons/Feather';
import { useTheme } from '../../theme';

export default function TabsLayout(): React.JSX.Element {
  const { palette } = useTheme();
  const { height } = useWindowDimensions();
  return (
    <View style={{ flex: 1, minHeight: height, backgroundColor: palette.bg }}>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarStyle: {
            backgroundColor: palette.bg,
            borderTopColor: palette.border,
          },
          sceneStyle: { backgroundColor: palette.bg },
          tabBarActiveTintColor: palette.accent,
          tabBarInactiveTintColor: palette.muted,
          tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Photos',
            tabBarIcon: ({ focused, size }) => (
              <Feather name="image" size={size} color={focused ? palette.accent : palette.muted} />
            ),
          }}
        />
        <Tabs.Screen
          name="whatsapp"
          options={{
            title: 'WhatsApp',
            tabBarIcon: ({ focused, size }) => (
              <Feather
                name="message-circle"
                size={size}
                color={focused ? palette.accent : palette.muted}
              />
            ),
          }}
        />
      </Tabs>
    </View>
  );
}
