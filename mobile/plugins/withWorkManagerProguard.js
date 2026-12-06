const { withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const RULES = `
# WorkManager / RoomDatabase (used by expo-background-task) instantiate
# WorkDatabase_Impl and Workers via reflection in release R8 builds.
-keep class * extends androidx.room.RoomDatabase { <init>(); }
-keep class androidx.work.impl.WorkDatabase_Impl { <init>(); }
-keep class * extends androidx.work.ListenableWorker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}
`;

/**
 * Preserves Room/WorkManager reflection constructors under R8 release shrinking
 * when EAS runs Continuous Native Generation (`expo prebuild`).
 */
module.exports = function withWorkManagerProguard(config) {
  return withDangerousMod(config, [
    'android',
    (modConfig) => {
      const file = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro',
      );
      const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      if (!current.includes('androidx.work.impl.WorkDatabase_Impl')) {
        fs.writeFileSync(file, `${current.trimEnd()}\n${RULES}`);
      }
      return modConfig;
    },
  ]);
};
