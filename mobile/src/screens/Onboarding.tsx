import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Feather from '@expo/vector-icons/Feather';
import QRCode from 'react-native-qrcode-svg';
import { useVault } from '../state/VaultProvider';
import {
  Button,
  Hint,
  IconButton,
  Label,
  Notice,
  ProgressBar,
  Segmented,
  StepBars,
} from '../ui';
import { CountryPicker } from '../components/CountryPicker';
import { VaultRecoverySetupModal } from '../components/VaultRecoverySetupModal';
import { ResetPassphraseModal } from '../components/ResetPassphraseModal';
import { detectDefaultCountry, parseInternationalPhone, type Country } from '../lib/countries';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

type LoginStep = 'phone' | 'code' | 'password';
type LoginMethod = 'phone' | 'qr';

export function Onboarding(): React.JSX.Element {
  const {
    stage,
    busy,
    keyProgress,
    error,
    info,
    hasVault,
    hasRecovery,
    recoverySetup,
    qr,
    qrScanned,
    unlockVault,
    confirmRecoverySetup,
    cancelRecoverySetup,
    resetPassphraseWithRecovery,
    resetLocalData,
    prepareLogin,
    sendLoginCode,
    submitLoginCode,
    submitLoginPassword,
    startQrLogin,
    cancelQrLogin,
  } = useVault();
  const { mode, palette, toggle } = useTheme();
  const styles = useStyles(createStyles);

  const [passphrase, setPassphrase] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState<Country>(detectDefaultCountry);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [loginStep, setLoginStep] = useState<LoginStep>('phone');
  const [resetOpen, setResetOpen] = useState(false);
  const [method, setMethod] = useState<LoginMethod>('phone');
  const [localError, setLocalError] = useState<string | null>(null);
  /** The same failure is stored in the provider and rethrown here; show it once. */
  const shownError = error ?? localError;

  // A submit that shows a loader should not leave the keyboard covering it.
  useEffect(() => {
    if (busy) Keyboard.dismiss();
  }, [busy]);

  // Open the Telegram socket while the number is being typed, so tapping
  // "Send login code" does not wait for a cold connection.
  useEffect(() => {
    if (loginStep === 'phone' && method === 'phone') void prepareLogin();
  }, [loginStep, method, prepareLogin]);

  const run = async (action: () => Promise<void>): Promise<void> => {
    setLocalError(null);
    Keyboard.dismiss();
    try {
      await action();
    } catch (failure) {
      setLocalError(failure instanceof Error ? failure.message : 'Something went wrong.');
    }
  };

  const secretField = (
    value: string,
    onChange: (next: string) => void,
    placeholder: string,
  ): React.JSX.Element => (
    <View style={styles.secretRow}>
      <TextInput
        style={[styles.input, styles.secretInput]}
        value={value}
        onChangeText={onChange}
        secureTextEntry={!showSecret}
        placeholder={placeholder}
        placeholderTextColor={palette.muted}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={showSecret ? 'Hide text' : 'Show text'}
        onPress={() => setShowSecret((current) => !current)}
        style={styles.secretToggle}
      >
        <Feather name={showSecret ? 'eye-off' : 'eye'} size={17} color={palette.muted} />
      </Pressable>
    </View>
  );

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.topBar}>
          <View style={styles.brand}>
            <View style={styles.brandBadge}>
              <Feather name="folder" size={16} color={palette.accentInk} />
            </View>
            <Text style={styles.brandName}>PicPocket</Text>
          </View>
          <IconButton
            label={mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onPress={toggle}
          >
            <Feather name={mode === 'dark' ? 'sun' : 'moon'} size={18} color={palette.muted} />
          </IconButton>
        </View>

        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {stage === 'loading' ? (
            <View style={styles.centerBlock}>
              <ActivityIndicator color={palette.accent} />
              <Text style={styles.centerText}>Opening your local vault…</Text>
            </View>
          ) : null}

          {stage === 'unlock' ? (
            <View>
              <StepBars step={hasVault ? 1 : 2} />
              <View style={styles.iconBadge}>
                <Feather name="lock" size={22} color={palette.accent} />
              </View>
              <Text style={styles.title}>
                {hasVault ? 'Welcome back' : 'Create your vault key'}
              </Text>
              <Text style={styles.subtitle}>
                {hasVault
                  ? 'Enter your vault passphrase to unlock this phone and your sealed Telegram session.'
                  : 'Telegram is connected. Pick a passphrase that seals this session on the phone and encrypts every upload.'}
              </Text>

              {info ? <Notice tone="info">{info}</Notice> : null}
              {shownError ? <Notice tone="error">{shownError}</Notice> : null}

              <View style={styles.form}>
                <Label>Vault passphrase</Label>
                {secretField(
                  passphrase,
                  setPassphrase,
                  hasVault ? 'Your passphrase' : 'At least 8 characters',
                )}
                <Button
                  label={
                    busy
                      ? 'Deriving key…'
                      : hasVault
                        ? 'Unlock vault'
                        : 'Create vault & continue'
                  }
                  icon={
                    busy ? undefined : (
                      <Feather
                        name={hasVault ? 'key' : 'shield'}
                        size={17}
                        color={palette.accentInk}
                      />
                    )
                  }
                  busy={busy}
                  disabled={passphrase.length < 8}
                  onPress={() =>
                    void run(async () => {
                      await unlockVault(passphrase, hasVault ? 'unlock' : 'create');
                    })
                  }
                />
                {busy && keyProgress !== null ? (
                  <ProgressBar
                    fraction={keyProgress}
                    label={`Deriving the key on this phone… ${Math.round(keyProgress * 100)}%`}
                  />
                ) : null}

                {hasVault ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setLocalError(null);
                      setResetOpen(true);
                    }}
                    style={styles.forgot}
                  >
                    <Text style={styles.forgotText}>
                      Forgot passphrase? Use your 24-word recovery key
                    </Text>
                  </Pressable>
                ) : (
                  <Hint>
                    You can also paste your 24-word recovery key instead of the passphrase.
                  </Hint>
                )}
              </View>

              <View style={styles.footCard}>
                <Text style={styles.footTitle}>
                  <Feather name="shield" size={13} color={palette.ink} /> Derivation happens on this
                  device
                </Text>
                <Text style={styles.footText}>
                  PBKDF2-SHA-256 · 600,000 iterations · AES-256-GCM. The key never leaves the phone.
                </Text>
              </View>
            </View>
          ) : null}

          {stage === 'login' ? (
            <View>
              <StepBars step={1} />
              <View style={styles.iconBadge}>
                <Feather
                  name={method === 'qr' ? 'maximize' : 'smartphone'}
                  size={22}
                  color={palette.accent}
                />
              </View>

              {loginStep === 'phone' ? (
                <>
                  <Text style={styles.title}>Connect your Telegram</Text>
                  <Text style={styles.subtitle}>
                    Sign in with your own account. There is no bot, no token, and no server in
                    between.
                  </Text>

                  {info ? <Notice tone="info">{info}</Notice> : null}
                  {shownError ? <Notice tone="error">{shownError}</Notice> : null}

                  <View style={styles.form}>
                    <Segmented
                      value={method}
                      onChange={(next) => {
                        setMethod(next);
                        setLocalError(null);
                        if (next === 'qr') void run(startQrLogin);
                        else cancelQrLogin();
                      }}
                      options={[
                        {
                          value: 'phone',
                          label: 'Phone number',
                          icon: <Feather name="smartphone" size={14} color={palette.muted} />,
                        },
                        {
                          value: 'qr',
                          label: 'QR code',
                          icon: <Feather name="maximize" size={14} color={palette.muted} />,
                        },
                      ]}
                    />

                    {method === 'phone' ? (
                      <>
                        <Label>Phone number</Label>
                        <View style={styles.phoneRow}>
                          <CountryPicker
                            value={country}
                            onChange={(next) => {
                              setCountry(next);
                              setLocalError(null);
                            }}
                          />
                          <TextInput
                            style={[styles.input, styles.phoneInput]}
                            value={phone}
                            onChangeText={(value) => {
                              const parsed = parseInternationalPhone(value);
                              if (parsed) {
                                setCountry(parsed.country);
                                setPhone(parsed.national);
                              } else {
                                setPhone(value);
                              }
                            }}
                            keyboardType="phone-pad"
                            placeholder="Mobile number"
                            placeholderTextColor={palette.muted}
                            autoComplete="tel"
                          />
                        </View>
                        <Hint>Choose your country code and enter your mobile number.</Hint>
                        <Button
                          label="Send login code"
                          icon={
                            <Feather name="arrow-right" size={17} color={palette.accentInk} />
                          }
                          busy={busy}
                          disabled={phone.replace(/[^0-9]/g, '').length < 4}
                          onPress={() =>
                            void run(async () => {
                              const digits = phone.replace(/[^0-9]/g, '');
                              const full = `${country.dial}${digits}`;
                              if (digits.length < 4 || !/^\+[0-9]{7,16}$/.test(full)) {
                                throw new Error('Enter a valid phone number with country code.');
                              }
                              const result = await sendLoginCode(full);
                              if (!result.authorized) setLoginStep('code');
                            })
                          }
                        />
                      </>
                    ) : (
                      <View style={styles.qrBlock}>
                        {qr ? (
                          <>
                            <View style={styles.qrFrame}>
                              <QRCode
                                value={qr.url}
                                size={190}
                                backgroundColor={palette.elevated}
                                color={palette.ink}
                              />
                            </View>
                            <Text style={styles.qrSteps}>
                              Open Telegram on another device → Settings → Devices → Link Desktop
                              Device, then scan this code.
                            </Text>
                            {qrScanned ? (
                              <Notice tone="success">Scanned — finishing sign-in…</Notice>
                            ) : (
                              <View style={styles.qrStatus}>
                                <ActivityIndicator size="small" color={palette.accent} />
                                <Text style={styles.footText}>Waiting for the scan…</Text>
                              </View>
                            )}
                            <Button
                              label="Cancel QR login"
                              variant="secondary"
                              onPress={cancelQrLogin}
                            />
                          </>
                        ) : (
                          <>
                            <ActivityIndicator color={palette.accent} />
                            <Text style={styles.qrSteps}>Preparing your QR code…</Text>
                          </>
                        )}
                      </View>
                    )}
                  </View>

                  <Text style={styles.legal}>
                    By continuing you confirm you are allowed to access the selected channels.
                    PicPocket is an independent open-source project, not affiliated with Telegram or
                    Google.
                  </Text>
                </>
              ) : null}

              {loginStep === 'code' ? (
                <>
                  <Text style={styles.title}>Enter your code</Text>
                  <Text style={styles.subtitle}>
                    Telegram just sent a login code to {country.dial}
                    {phone.replace(/[^0-9]/g, '')}.
                  </Text>
                  {shownError ? <Notice tone="error">{shownError}</Notice> : null}
                  <View style={styles.form}>
                    <Label>Login code</Label>
                    <TextInput
                      style={[styles.input, styles.codeInput]}
                      value={code}
                      onChangeText={(value) => setCode(value.replace(/\s/g, ''))}
                      keyboardType="number-pad"
                      placeholder="12345"
                      placeholderTextColor={palette.muted}
                      maxLength={10}
                    />
                    <Button
                      label="Continue"
                      icon={<Feather name="arrow-right" size={17} color={palette.accentInk} />}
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
                      variant="ghost"
                      small
                      onPress={() => setLoginStep('phone')}
                    />
                  </View>
                </>
              ) : null}

              {loginStep === 'password' ? (
                <>
                  <Text style={styles.title}>Two-step verification</Text>
                  <Text style={styles.subtitle}>
                    This account is protected by a cloud password.
                  </Text>
                  {shownError ? <Notice tone="error">{shownError}</Notice> : null}
                  <View style={styles.form}>
                    <Label>Telegram password</Label>
                    {secretField(password, setPassword, 'Cloud password')}
                    <Button
                      label="Sign in"
                      icon={<Feather name="arrow-right" size={17} color={palette.accentInk} />}
                      busy={busy}
                      disabled={password.length === 0}
                      onPress={() =>
                        void run(async () => {
                          await submitLoginPassword(password);
                        })
                      }
                    />
                  </View>
                </>
              ) : null}
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>

      <VaultRecoverySetupModal
        visible={recoverySetup !== null}
        words={recoverySetup?.words ?? ''}
        busy={busy}
        error={error}
        onCancel={() => void cancelRecoverySetup()}
        onConfirm={() => {
          setLocalError(null);
          void run(confirmRecoverySetup);
        }}
      />

      <ResetPassphraseModal
        visible={resetOpen}
        hasRecovery={hasRecovery}
        busy={busy}
        progress={keyProgress}
        error={error}
        onClose={() => setResetOpen(false)}
        onReset={(words, next) => resetPassphraseWithRecovery(words, next)}
        onStartOver={() => {
          setResetOpen(false);
          void run(resetLocalData);
        }}
      />
    </SafeAreaView>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    flex: { flex: 1 },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space(4),
      paddingVertical: space(3),
    },
    brand: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
    brandBadge: {
      width: 32,
      height: 32,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.accent,
    },
    brandName: { fontSize: 14, fontWeight: '600', color: colors.ink },
    content: {
      paddingHorizontal: space(5),
      paddingBottom: space(10),
      paddingTop: space(2),
      gap: space(3),
    },
    centerBlock: { alignItems: 'center', gap: space(3), paddingVertical: space(16) },
    centerText: { fontSize: 13, color: colors.muted },
    iconBadge: {
      width: 48,
      height: 48,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.accentSoft,
      marginBottom: space(4),
    },
    title: { fontSize: 24, fontWeight: '600', color: colors.ink, letterSpacing: -0.3 },
    subtitle: { fontSize: 13, color: colors.muted, lineHeight: 19, marginTop: space(2) },
    form: { gap: space(3), marginTop: space(5) },
    input: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: radius.md,
      paddingHorizontal: space(3.5),
      paddingVertical: space(3),
      fontSize: 15,
      color: colors.ink,
      backgroundColor: colors.bg,
      minHeight: 48,
    },
    codeInput: { fontSize: 18, textAlign: 'center', letterSpacing: 8 },
    secretRow: { flexDirection: 'row', alignItems: 'center' },
    secretInput: { flex: 1, paddingRight: space(10) },
    secretToggle: {
      position: 'absolute',
      right: space(1),
      width: 40,
      height: 40,
      alignItems: 'center',
      justifyContent: 'center',
    },
    phoneRow: { flexDirection: 'row', gap: space(2), alignItems: 'center' },
    phoneInput: { flex: 1 },
    footCard: {
      marginTop: space(6),
      backgroundColor: colors.surface,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      padding: space(4),
      gap: space(1),
    },
    footTitle: { fontSize: 11, fontWeight: '600', color: colors.ink },
    footText: { fontSize: 11, color: colors.muted, lineHeight: 16 },
    qrBlock: { alignItems: 'center', gap: space(3), paddingVertical: space(2) },
    qrFrame: {
      padding: space(3),
      borderRadius: radius.md,
      backgroundColor: colors.elevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    qrSteps: { fontSize: 12, color: colors.muted, lineHeight: 18, textAlign: 'center' },
    qrStatus: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
    legal: {
      fontSize: 11,
      color: colors.muted,
      lineHeight: 16,
      textAlign: 'center',
      marginTop: space(6),
    },
    forgot: { paddingVertical: space(2), alignItems: 'center' },
    forgotText: { fontSize: 12, fontWeight: '600', color: colors.accent },
  });
