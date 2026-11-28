import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useVault } from '../state/VaultProvider';
import { Button, Card, Label, Notice } from '../ui';
import { colors, radius, space } from '../theme';

type LoginStep = 'phone' | 'code' | 'password';

export function Onboarding(): React.JSX.Element {
  const {
    stage,
    busy,
    keyProgress,
    error,
    info,
    hasVault,
    unlockVault,
    sendLoginCode,
    submitLoginCode,
    submitLoginPassword,
  } = useVault();

  const [passphrase, setPassphrase] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [loginStep, setLoginStep] = useState<LoginStep>('phone');
  const [localError, setLocalError] = useState<string | null>(null);

  const run = async (action: () => Promise<void>): Promise<void> => {
    setLocalError(null);
    try {
      await action();
    } catch (failure) {
      setLocalError(failure instanceof Error ? failure.message : 'Something went wrong.');
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.brand}>
            <Text style={styles.logo}>PicPocket</Text>
            <Text style={styles.tagline}>
              Private vault in your own Telegram channel — WhatsApp chats, photos, videos and PDFs.
            </Text>
          </View>

          {stage === 'loading' ? (
            <Card>
              <View style={styles.center}>
                <ActivityIndicator color={colors.accent} />
                <Text style={styles.help}>Opening the vault…</Text>
              </View>
            </Card>
          ) : null}

          {info ? <Notice tone="info">{info}</Notice> : null}
          {error ? <Notice tone="error">{error}</Notice> : null}
          {localError ? <Notice tone="error">{localError}</Notice> : null}

          {stage === 'unlock' ? (
            <Card
              title={
                hasVault
                  ? '1. Unlock your vault (not a Telegram login)'
                  : '1. Choose your vault passphrase (not a Telegram login)'
              }
              subtitle={
                hasVault
                  ? 'This passphrase is the key for the files already backed up. Use the same one as the web app. Telegram login comes next.'
                  : 'You invent this passphrase yourself — at least 8 characters. It encrypts everything before it reaches Telegram and is never uploaded. Telegram login (phone number) comes next.'
              }
            >
              <Label>Passphrase</Label>
              <TextInput
                style={styles.input}
                value={passphrase}
                onChangeText={setPassphrase}
                secureTextEntry
                placeholder="••••••••"
                placeholderTextColor={colors.muted}
              />
              <Button
                label={hasVault ? 'Unlock vault' : 'Create vault'}
                busy={busy}
                disabled={passphrase.length < 8}
                onPress={() =>
                  void run(async () => {
                    await unlockVault(passphrase, hasVault ? 'unlock' : 'create');
                  })
                }
              />
              {busy ? (
                <Text style={styles.help}>
                  Building your encryption key on this phone — keep the app open.
                  {keyProgress !== null ? ` ${Math.round(keyProgress * 100)}% done` : ''}
                </Text>
              ) : null}
            </Card>
          ) : null}

          {stage === 'login' ? (
            <Card
              title="2. Sign in to Telegram"
              subtitle="Your account is used only to read and write this vault's channels."
            >
              {loginStep === 'phone' ? (
                <>
                  <Label>Phone number</Label>
                  <TextInput
                    style={styles.input}
                    value={phone}
                    onChangeText={setPhone}
                    keyboardType="phone-pad"
                    placeholder="+91 98765 43210"
                    placeholderTextColor={colors.muted}
                    autoComplete="tel"
                  />
                  <Button
                    label="Send code"
                    busy={busy}
                    disabled={phone.trim().length < 6}
                    onPress={() =>
                      void run(async () => {
                        const result = await sendLoginCode(phone);
                        if (!result.authorized) setLoginStep('code');
                      })
                    }
                  />
                </>
              ) : null}

              {loginStep === 'code' ? (
                <>
                  <Label>Login code from Telegram</Label>
                  <TextInput
                    style={styles.input}
                    value={code}
                    onChangeText={setCode}
                    keyboardType="number-pad"
                    placeholder="12345"
                    placeholderTextColor={colors.muted}
                  />
                  <Button
                    label="Verify code"
                    busy={busy}
                    disabled={code.trim().length < 3}
                    onPress={() =>
                      void run(async () => {
                        const result = await submitLoginCode(code);
                        if (result.passwordNeeded) setLoginStep('password');
                      })
                    }
                  />
                  <Button
                    label="Use a different number"
                    variant="secondary"
                    small
                    onPress={() => setLoginStep('phone')}
                  />
                </>
              ) : null}

              {loginStep === 'password' ? (
                <>
                  <Label>Two-step password</Label>
                  <TextInput
                    style={styles.input}
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    placeholder="Your Telegram cloud password"
                    placeholderTextColor={colors.muted}
                  />
                  <Button
                    label="Sign in"
                    busy={busy}
                    disabled={password.length < 1}
                    onPress={() => void run(async () => { await submitLoginPassword(password); })}
                  />
                </>
              ) : null}
            </Card>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  content: { padding: space(4), gap: space(3) },
  brand: { gap: space(2), paddingVertical: space(4) },
  logo: { fontSize: 28, fontWeight: '700', color: colors.ink },
  tagline: { fontSize: 13, color: colors.muted, lineHeight: 19 },
  center: { alignItems: 'center', gap: space(2) },
  help: { fontSize: 12, color: colors.muted },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space(3),
    paddingVertical: space(3),
    fontSize: 15,
    color: colors.ink,
    backgroundColor: colors.bg,
  },
});
