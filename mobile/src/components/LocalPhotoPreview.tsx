/**
 * Full-screen look at the photos still on the phone, the way Google Photos
 * does it: tapping a tile opens it, swiping moves to the next or previous one,
 * and backing up is a deliberate action (with a Stop while it runs).
 */
import { useRef, type JSX } from 'react';
import {
  FlatList,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Feather from '@expo/vector-icons/Feather';
import { Button } from '../ui';
import { space } from '../theme';
import type { LocalPhoto } from '../lib/folders/useLocalLibrary';

interface Props {
  readonly items: readonly LocalPhoto[];
  /** Index of the open photo, or -1 when the preview is closed. */
  readonly index: number;
  readonly uploadingId: string | null;
  readonly onIndexChange: (index: number) => void;
  readonly onUpload: (photo: LocalPhoto) => void;
  readonly onStop: () => void;
  readonly onClose: () => void;
}

export function LocalPhotoPreview({
  items,
  index,
  uploadingId,
  onIndexChange,
  onUpload,
  onStop,
  onClose,
}: Props): JSX.Element {
  const { width } = useWindowDimensions();
  const list = useRef<FlatList<LocalPhoto>>(null);
  const current = index >= 0 ? items[index] : undefined;
  const uploading = current !== undefined && uploadingId === current.id;

  const onScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const page = Math.round(event.nativeEvent.contentOffset.x / Math.max(1, width));
    if (page !== index) onIndexChange(page);
  };

  return (
    <Modal visible={index >= 0} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
          <View style={styles.topBar}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close preview"
              onPress={onClose}
              hitSlop={10}
              style={styles.iconButton}
            >
              <Feather name="x" size={22} color="#ffffff" />
            </Pressable>
            <Text style={styles.counter} numberOfLines={1}>
              {index >= 0 ? `${index + 1} / ${items.length}` : ''}
            </Text>
            {current && !current.uploaded ? (
              uploading ? (
                <Button label="Stop" small variant="secondary" onPress={onStop} />
              ) : (
                <Button
                  label="Back up now"
                  small
                  onPress={() => onUpload(current)}
                  icon={<Feather name="upload-cloud" size={14} color="#ffffff" />}
                />
              )
            ) : null}
          </View>

          <FlatList
            ref={list}
            data={items}
            horizontal
            // Not pagingEnabled: that needed half a screen of finger travel.
            // Snapping to a page with fast deceleration flips on a short swipe.
            snapToInterval={width}
            snapToAlignment="start"
            decelerationRate="fast"
            disableIntervalMomentum
            showsHorizontalScrollIndicator={false}
            initialScrollIndex={Math.max(0, index)}
            getItemLayout={(_, itemIndex) => ({
              length: width,
              offset: width * itemIndex,
              index: itemIndex,
            })}
            keyExtractor={(item) => item.id}
            onMomentumScrollEnd={onScrollEnd}
            windowSize={3}
            initialNumToRender={1}
            maxToRenderPerBatch={2}
            removeClippedSubviews
            renderItem={({ item }) => (
              <View style={[styles.page, { width }]}>
                {item.file.kind === 'video' ? (
                  <View style={styles.missing}>
                    <Feather name="film" size={30} color="#9aa0a6" />
                    <Text style={styles.missingText}>Videos open from the uploader.</Text>
                  </View>
                ) : (
                  <Image
                    source={{ uri: item.file.file.uri }}
                    style={styles.image}
                    resizeMode="contain"
                    accessibilityLabel={item.file.name}
                  />
                )}
              </View>
            )}
          />

          <View style={styles.bottomBar}>
            <Text style={styles.name} numberOfLines={1}>
              {current?.file.name ?? ''}
            </Text>
            <Text style={styles.state}>
              {current?.uploaded
                ? 'Backed up'
                : uploading
                  ? 'Uploading… tap Stop to cancel'
                  : 'Not backed up yet'}
            </Text>
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: '#000000' },
  safe: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(3),
    paddingHorizontal: space(3),
    paddingVertical: space(2),
  },
  iconButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  counter: { flex: 1, color: '#e8eaed', fontSize: 13 },
  page: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  image: { width: '100%', height: '100%' },
  missing: { alignItems: 'center', gap: space(2) },
  missingText: { color: '#9aa0a6', fontSize: 13 },
  bottomBar: { paddingHorizontal: space(4), paddingVertical: space(3), gap: 2 },
  name: { color: '#ffffff', fontSize: 14, fontWeight: '500' },
  state: { color: '#9aa0a6', fontSize: 12 },
});
