/**
 * PBKDF2 on the phone's own browser engine.
 *
 * Expo Go has no native PBKDF2, so pure JS has to chew through 600k HMAC rounds
 * in the same JS thread as the UI — that is the long "Building your encryption
 * key" wait. The WebView that ships inside Expo Go runs the same Chromium /
 * WebKit crypto stack as a browser, and `crypto.subtle.deriveBits` does exactly
 * this PBKDF2 natively, in a fraction of the time.
 *
 * Best effort only: if the bridge is missing, lacks WebCrypto or does not
 * answer quickly, callers fall back to the JS implementation in `pbkdf2.ts`, so
 * unlocking always works. The derived bytes are the same either way.
 */
import { useEffect, useRef } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView as NativeWebView } from 'react-native-webview';
import { fromBase64, toBase64, utf8ToBytes } from '../encoding';

/**
 * react-native-webview's shared `.d.ts` intersects the iOS/Android/Windows
 * prop types, which collapses to `never` under our TypeScript version. The
 * Android implementation does own a ref with `injectJavaScript`, so we declare
 * the little we use here instead of fighting those types.
 */
interface WebViewHandle {
  readonly injectJavaScript: (script: string) => void;
}

interface WebViewEvent {
  readonly nativeEvent: { readonly data: string };
}

interface BridgeWebViewProps {
  readonly style?: StyleProp<ViewStyle>;
  readonly pointerEvents?: 'none';
  readonly originWhitelist?: readonly string[];
  readonly javaScriptEnabled?: boolean;
  readonly setSupportMultipleWindows?: boolean;
  readonly androidLayerType?: 'none' | 'software' | 'hardware';
  readonly source?: { readonly html: string; readonly baseUrl: string };
  readonly onMessage?: (event: WebViewEvent) => void;
}

const WebView = NativeWebView as unknown as React.ForwardRefExoticComponent<
  BridgeWebViewProps & React.RefAttributes<WebViewHandle>
>;

const PAGE = `<!doctype html>
<html>
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width" /></head>
<body style="margin:0;background:transparent">
<script>
(function () {
  var post = function (payload) {
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(payload));
  };
  var fromB64 = function (value) {
    var binary = atob(value);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  };
  var toB64 = function (bytes) {
    var binary = '';
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  };
  window.__picpocketDerive = function (id, passB64, saltB64, iterations) {
    var run = async function () {
      if (!window.crypto || !window.crypto.subtle) throw new Error('no-webcrypto');
      var key = await window.crypto.subtle.importKey(
        'raw', fromB64(passB64), 'PBKDF2', false, ['deriveBits']);
      var bits = await window.crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: fromB64(saltB64), iterations: iterations, hash: 'SHA-256' },
        key,
        256);
      post({ id: id, key: toB64(new Uint8Array(bits)) });
    };
    run().catch(function (error) {
      post({ id: id, error: String((error && error.message) || error) });
    });
  };
  post({ ready: Boolean(window.crypto && window.crypto.subtle) });
})();
</script>
</body>
</html>`;

/** Long enough for a slow phone, short enough that a dead bridge is not a hang. */
const FAST_TIMEOUT_MS = 6_000;

interface PendingRequest {
  readonly id: number;
  readonly resolve: (key: Uint8Array | null) => void;
}

const bridge: {
  ready: boolean;
  send: ((script: string) => void) | null;
  pending: PendingRequest | null;
  lastId: number;
} = { ready: false, send: null, pending: null, lastId: 0 };

/**
 * Returns the derived key, or `null` when the native path is unavailable so the
 * caller can use the JS implementation.
 */
export async function deriveKeyWithWebCrypto(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array | null> {
  const send = bridge.send;
  if (!bridge.ready || !send) {
    if (__DEV__) console.log('[keybridge] not loaded, deriving in JS (slower)');
    return null;
  }

  bridge.lastId += 1;
  const id = bridge.lastId;
  const script = `window.__picpocketDerive(${id}, ${JSON.stringify(
    toBase64(utf8ToBytes(passphrase)),
  )}, ${JSON.stringify(toBase64(salt))}, ${iterations}); true;`;

  return new Promise<Uint8Array | null>((resolve) => {
    const finish = (key: Uint8Array | null): void => {
      clearTimeout(timer);
      if (bridge.pending?.id === id) bridge.pending = null;
      resolve(key);
    };
    const timer = setTimeout(() => finish(null), FAST_TIMEOUT_MS);
    bridge.pending = { id, resolve: finish };
    try {
      send(script);
    } catch {
      finish(null);
    }
  });
}

/**
 * The 1x1 host is what keeps the bridge invisible. Android WebView paints its
 * own opaque white surface and ignored this view's `position: absolute` and
 * 1x1 size, so it behaved like a flex sibling of the whole app and kept the
 * bottom half of the screen for that surface. Inside a fixed 1x1 box it has
 * nothing to grow into, whatever it does with its own style, and a 1x1 page
 * still loads and runs WebCrypto.
 */
const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, top: 0, width: 1, height: 1, overflow: 'hidden' },
});

/** Must stay mounted while the app runs; it only computes keys on demand. */
export function Pbkdf2WebViewBridge(): React.JSX.Element {
  const webViewRef = useRef<WebViewHandle>(null);

  useEffect(
    () => () => {
      bridge.ready = false;
      bridge.send = null;
      bridge.pending?.resolve(null);
      bridge.pending = null;
    },
    [],
  );

  const sendScript = (script: string): void => {
    webViewRef.current?.injectJavaScript(script);
  };

  const handleMessage = (event: WebViewEvent): void => {
    let data: { ready?: boolean; id?: number; key?: string; error?: string };
    try {
      data = JSON.parse(event.nativeEvent.data) as typeof data;
    } catch {
      return;
    }
    if (typeof data.ready === 'boolean') {
      // The page has run, so it answers injected scripts from here on.
      bridge.ready = data.ready;
      bridge.send = data.ready ? sendScript : null;
      if (__DEV__) console.log(`[keybridge] webcrypto ${data.ready ? 'ready' : 'unavailable'}`);
      return;
    }
    const pending = bridge.pending;
    if (!pending || pending.id !== data.id) return;
    if (typeof data.key === 'string') {
      try {
        const key = fromBase64(data.key);
        if (key.byteLength === 32) {
          pending.resolve(key);
          return;
        }
      } catch {
        // Fall through to the JS implementation.
      }
    }
    pending.resolve(null);
  };

  return (
    <View style={styles.host} pointerEvents="none">
      <WebView
        ref={webViewRef}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
        originWhitelist={['*']}
        javaScriptEnabled
        setSupportMultipleWindows={false}
        androidLayerType="none"
        source={{ html: PAGE, baseUrl: 'https://picpocket.vault/' }}
        onMessage={handleMessage}
      />
    </View>
  );
}
