// Polyfills must land before mtcute, noble or any Expo module is evaluated.
import './src/polyfills';

import 'expo-router/entry';

// Android's background worker needs both tasks defined in the global scope, so
// this must run at startup, not inside a screen.
import { defineFolderSyncBackgroundTask } from './src/lib/folders/background';
import { defineWhatsAppBackgroundTask } from './src/lib/whatsapp/background';

defineFolderSyncBackgroundTask();
defineWhatsAppBackgroundTask();
