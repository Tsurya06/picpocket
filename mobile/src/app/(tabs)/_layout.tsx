import { Slot } from 'expo-router';
import { LibraryProvider } from '../../state/LibraryProvider';

export default function TabsLayout(): React.JSX.Element {
  return (
    <LibraryProvider>
      <Slot />
    </LibraryProvider>
  );
}
