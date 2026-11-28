import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as LocalAuthentication from 'expo-local-authentication';
import Constants from 'expo-constants';

import { registerForPush, unregisterPush } from '../lib/notifications';
import { api, getErrorMessage } from '../lib/api';
import { useTheme } from '../context/ThemeContext';
import { useRole } from '../lib/useRole';
import { APP_NAME, ORGANIZATION_NAME } from '../constants';
import { APP_LOCK_KEY } from '../components/AppLock';
import { PageTitle } from '../components/PageTitle';
import { FadeInView } from '../components/Motion';
import { DEMO_ENABLED, triggerLowBatteryDemo } from '../lib/demo'; // TEMPORARY demo (client screenshot)

const NOTIFICATIONS_KEY = '@securtap_notifications';
const THEMES = [
  { key: 'light', label: 'Light', icon: 'sunny-outline' },
  { key: 'dark', label: 'Dark', icon: 'moon-outline' },
  { key: 'system', label: 'System', icon: 'phone-portrait-outline' },
];
const APP_VERSION = Constants?.expoConfig?.version || '1.0.0';

// How long checked-out / cancelled guest records are kept before automatic deletion.
const RETENTION_OPTIONS = [
  { months: 6, label: '6 months' },
  { months: 12, label: '1 year' },
  { months: 24, label: '2 years' },
  { months: 36, label: '3 years', note: 'Recommended (default)' },
  { months: 60, label: '5 years' },
];

function retentionLabel(months) {
  const option = RETENTION_OPTIONS.find((o) => o.months === months);
  if (option) return option.label;
  return months % 12 === 0 ? `${months / 12} years` : `${months} months`;
}

export default function SettingsScreen({ navigation, onLogout }) {
  const { colors, themeMode, setThemeMode } = useTheme();
  const { role, isOwner } = useRole();
  const s = styles(colors);

  const [user, setUser] = useState(null);
  const [fullName, setFullName] = useState('');
  const [notifications, setNotifications] = useState(true);
  const [appLock, setAppLock] = useState(false);
  const [retention, setRetention] = useState(36);
  const [retentionModal, setRetentionModal] = useState(false);

  const [profileModal, setProfileModal] = useState(false);
  const [passwordModal, setPasswordModal] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);

  // Reset password with an emailed 6-digit code: 'send' -> 'code' -> 'password'
  const [resetModal, setResetModal] = useState(false);
  const [resetStep, setResetStep] = useState('send');
  const [resetCode, setResetCode] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirm, setResetConfirm] = useState('');
  const [resending, setResending] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const { data } = await api.auth.getUser();
        if (data?.user) {
          setUser(data.user);
          const name = data.user.user_metadata?.full_name || '';
          setFullName(name);
          setProfileName(name);
          const { data: row } = await api
            .from('admin_settings')
            .select('guest_data_retention_months')
            .eq('admin_id', data.user.id)
            .maybeSingle();
          if (row?.guest_data_retention_months) setRetention(Number(row.guest_data_retention_months));
        }
      } catch (error) {
        console.error('Load user error:', error);
      }
      try {
        const [[, n], [, l]] = await AsyncStorage.multiGet([NOTIFICATIONS_KEY, APP_LOCK_KEY]);
        setNotifications(n !== 'false');
        setAppLock(l === 'true');
      } catch {
        // defaults are fine
      }
    })();
  }, []);

  // ---- actions ----------------------------------------------------------

  const toggleNotifications = async (value) => {
    setNotifications(value);
    try {
      await AsyncStorage.setItem(NOTIFICATIONS_KEY, String(value));
    } catch {
      // not critical
    }
    if (value) {
      const token = await registerForPush(user?.id);
      if (!token) {
        Alert.alert(
          'Notifications',
          'Notifications are on, but this phone could not be registered yet. Allow notifications for ' +
            `${APP_NAME} in the phone settings. (Test versions in Expo Go cannot receive push notifications.)`
        );
      }
    } else {
      await unregisterPush();
    }
  };

  const toggleAppLock = async (value) => {
    if (!value) {
      setAppLock(false);
      await AsyncStorage.setItem(APP_LOCK_KEY, 'false').catch(() => {});
      return;
    }
    try {
      if (!(await LocalAuthentication.hasHardwareAsync())) {
        Alert.alert('Not available', 'This phone has no fingerprint or face sensor.');
        return;
      }
      if (!(await LocalAuthentication.isEnrolledAsync())) {
        Alert.alert('Set it up first', 'Add a fingerprint or face in your phone settings, then try again.');
        return;
      }
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: `Turn on ${APP_NAME} app lock`,
        cancelLabel: 'Cancel',
      });
      if (!result.success) return;
      setAppLock(true);
      await AsyncStorage.setItem(APP_LOCK_KEY, 'true');
      Alert.alert('App lock on', `${APP_NAME} will ask for your fingerprint or face when it opens.`);
    } catch (error) {
      Alert.alert('App lock', 'Could not set up fingerprint / face on this phone.');
    }
  };

  const saveProfile = async () => {
    const clean = profileName.trim();
    if (!clean) {
      Alert.alert('Name required', 'Please enter your name.');
      return;
    }
    setSaving(true);
    try {
      const { error } = await api.auth.updateUser({ data: { full_name: clean } });
      if (error) throw error;
      setFullName(clean);
      setProfileModal(false);
    } catch (error) {
      Alert.alert('Could not save', getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const savePassword = async () => {
    if (!currentPassword) {
      Alert.alert('Current password needed', 'Enter the password you use now. Forgot it? Use Reset password.');
      return;
    }
    if (newPassword.length < 8) {
      Alert.alert('Password too short', 'Use at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert('Passwords do not match', 'Enter the same password twice.');
      return;
    }
    setSaving(true);
    try {
      const { error } = await api.auth.updateUser({ password: newPassword, currentPassword });
      if (error) throw error;
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordModal(false);
      Alert.alert('Password changed', 'Use your new password next time you sign in.');
    } catch (error) {
      Alert.alert('Could not change password', getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const saveRetention = async (months) => {
    if (!user?.id) return;
    setSaving(true);
    try {
      const { error } = await api
        .from('admin_settings')
        .upsert({ admin_id: user.id, guest_data_retention_months: months }, { onConflict: 'admin_id' });
      if (error) throw error;
      setRetention(months);
      setRetentionModal(false);
    } catch (error) {
      Alert.alert('Could not save', getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const confirmLogout = () =>
    Alert.alert('Log out?', `You will need your email and password to sign in to ${APP_NAME} again.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Log Out', style: 'destructive', onPress: onLogout },
    ]);

  // ---- reset password with code ----------------------------------------

  const openReset = () => {
    setResetStep('send');
    setResetCode('');
    setResetPassword('');
    setResetConfirm('');
    setResetModal(true);
  };

  const closeReset = () => {
    if (saving) return;
    setResetModal(false);
  };

  const sendResetCode = async () => {
    if (!user?.email) {
      Alert.alert('No email', 'Your account email could not be loaded. Please try again.');
      return;
    }
    setSaving(true);
    try {
      const { error } = await api.auth.resetPasswordForEmail(user.email);
      if (error) throw error;
      setResetStep('code');
    } catch (error) {
      Alert.alert('Could not send code', getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const resendResetCode = async () => {
    setResending(true);
    try {
      const { error } = await api.auth.resend({ type: 'recovery', email: user?.email });
      if (error) throw error;
      setResetCode('');
      Alert.alert('New code sent', 'Check your inbox and spam folder. Use the latest code you receive.');
    } catch (error) {
      Alert.alert('Could not resend', getErrorMessage(error));
    } finally {
      setResending(false);
    }
  };

  const verifyResetCode = async () => {
    if (!/^\d{6}$/.test(resetCode)) {
      Alert.alert('Invalid code', 'Enter the 6-digit code from your email.');
      return;
    }
    setSaving(true);
    try {
      const { error } = await api.auth.verifyOtp({
        email: user?.email,
        token: resetCode,
        type: 'recovery',
        inApp: true,
      });
      if (error) throw error;
      setResetStep('password');
    } catch (error) {
      Alert.alert('Verification failed', getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const saveResetPassword = async () => {
    if (resetPassword.length < 8) {
      Alert.alert('Password too short', 'Use at least 8 characters.');
      return;
    }
    if (resetPassword !== resetConfirm) {
      Alert.alert('Passwords do not match', 'Enter the same password twice.');
      return;
    }
    setSaving(true);
    try {
      const { error } = await api.auth.updateUser({ password: resetPassword });
      if (error) throw error;
      setResetModal(false);
      Alert.alert(
        'Password reset',
        'Your password has been changed. Other devices signed in to your account have been signed out.'
      );
    } catch (error) {
      Alert.alert('Could not reset password', getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  // ---- UI pieces --------------------------------------------------------

  const Row = ({ icon, tint, title, subtitle, right, onPress, last }) => (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [s.row, !last && s.rowBorder, pressed && onPress && { opacity: 0.6 }]}
    >
      <View style={[s.rowIcon, { backgroundColor: (tint || colors.text) + '18' }]}>
        <Ionicons name={icon} size={19} color={tint || colors.text} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={s.rowTitle}>{title}</Text>
        {subtitle ? <Text style={s.rowSubtitle}>{subtitle}</Text> : null}
      </View>
      {right !== undefined ? right : onPress ? <Ionicons name="chevron-forward" size={18} color={colors.muted} /> : null}
    </Pressable>
  );

  const initial = (fullName || user?.email || '?').trim().charAt(0).toUpperCase();

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
        <View style={s.titleWrap}>
          <PageTitle>SETTINGS</PageTitle>
          <Text style={s.subtitle}>App preferences and Records</Text>
        </View>

        {/* Profile */}
        <Pressable style={s.profile} onPress={() => setProfileModal(true)} accessibilityRole="button">
          <View style={s.avatar}>
            <Text style={s.avatarText}>{initial}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.profileName} numberOfLines={1}>{fullName || 'Add your name'}</Text>
            <Text style={s.profileEmail} numberOfLines={1}>{user?.email || 'Admin account'}</Text>
          </View>
          <Ionicons name="create-outline" size={20} color={colors.secondaryText} />
        </Pressable>

        {/* Records */}
        <Text style={s.section}>RECORDS</Text>
        <FadeInView index={0} style={s.card}>
          <Row
            icon="document-text-outline"
            tint={colors.info}
            title="Entry Logs"
            subtitle="Every door event: unlocks, denied attempts, alerts"
            onPress={() => navigation?.navigate('EntryLogs')}
          />
          <Row
            icon="chatbox-ellipses-outline"
            tint={colors.warning}
            title="Complaints"
            subtitle="Guest concerns from the complaints form"
            onPress={() => navigation?.navigate('Complaints')}
            last
          />
        </FadeInView>

        {/* Team */}
        <Text style={s.section}>TEAM</Text>
        <FadeInView index={1} style={s.card}>
          <Row
            icon="people-outline"
            tint={colors.success}
            title="Admin accounts"
            subtitle={`${ORGANIZATION_NAME} staff who share everything in this app.${
              role ? ` You are ${role === 'owner' ? 'an Owner' : 'Staff'}.` : ''
            }`}
            onPress={() => navigation?.navigate('Team')}
            last
          />
        </FadeInView>

        {/* Security */}
        <Text style={s.section}>SECURITY</Text>
        <FadeInView index={2} style={s.card}>
          <Row
            icon="key"
            tint={colors.danger}
            title="Offline PINs"
            subtitle="Door PINs that work when a lock has no internet. Saved on this phone too."
            onPress={() => navigation?.navigate('OfflinePins')}
          />
          <Row
            icon="finger-print"
            tint={colors.info}
            title="App lock"
            subtitle={appLock ? 'Fingerprint / face required to open' : 'Ask for fingerprint or face when opening'}
            right={<Switch value={appLock} onValueChange={toggleAppLock} />}
          />
          <Row
            icon="key-outline"
            tint={colors.warning}
            title="Change password"
            subtitle="At least 8 characters"
            onPress={() => setPasswordModal(true)}
          />
          <Row
            icon="mail-unread-outline"
            tint={colors.success}
            title="Reset password"
            subtitle="Verify with a 6-digit code sent to your email"
            onPress={openReset}
            last
          />
        </FadeInView>

        {/* Notifications */}
        <Text style={s.section}>NOTIFICATIONS</Text>
        <FadeInView index={3} style={s.card}>
          <Row
            icon="notifications-outline"
            tint={colors.danger}
            title="Push notifications"
            subtitle={notifications ? 'This phone receives alerts, even when the app is closed' : 'Off on this phone'}
            right={<Switch value={notifications} onValueChange={toggleNotifications} />}
            last
          />
        </FadeInView>

        {/* TEMPORARY demo for a client screenshot (lib/demo.js). Remove after use. */}
        {DEMO_ENABLED ? (
          <>
            <Text style={s.section}>DEMO</Text>
            <FadeInView style={s.card}>
              <Row
                icon="battery-dead-outline"
                tint={colors.danger}
                title="Demo: low battery alert"
                subtitle="Shows a phone notification in 5 seconds and a Dashboard entry. Nothing is saved."
                onPress={async () => {
                  let lockName = 'Front door';
                  try {
                    const { data } = await api.from('smart_locks').select('lock_name').limit(1);
                    if (data?.[0]?.lock_name) lockName = data[0].lock_name;
                  } catch {
                    // keep the default name
                  }
                  try {
                    await triggerLowBatteryDemo({ lockName, level: 15, delaySeconds: 5 });
                    Alert.alert(
                      'Demo started',
                      'The "Battery low" notification appears in 5 seconds: go to the home screen or lock the phone now to capture it.\n\nThe Dashboard also shows it under Recent Activities until the app restarts.'
                    );
                  } catch (error) {
                    Alert.alert('Demo failed', error?.message || 'Could not show the notification.');
                  }
                }}
                last
              />
            </FadeInView>
          </>
        ) : null}

        {/* Guest data */}
        <Text style={s.section}>GUEST DATA</Text>
        <FadeInView index={4} style={s.card}>
          <Row
            icon="time-outline"
            tint={colors.info}
            title="Data retention"
            subtitle={`Past guest records are deleted after ${retentionLabel(retention)}${isOwner ? '' : ' (owners can change it)'}`}
            onPress={() =>
              isOwner
                ? setRetentionModal(true)
                : Alert.alert('Owners only', 'Only an owner can change how long guest records are kept.')
            }
            right={
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={s.rowValue}>{retentionLabel(retention)}</Text>
                <Ionicons name="chevron-forward" size={18} color={colors.muted} />
              </View>
            }
            last
          />
        </FadeInView>

        {/* Appearance */}
        <Text style={s.section}>APPEARANCE</Text>
        <View style={[s.card, s.segment]}>
          {THEMES.map((t) => {
            const active = themeMode === t.key;
            return (
              <TouchableOpacity
                key={t.key}
                style={[s.segmentItem, active && s.segmentActive]}
                onPress={() => setThemeMode(t.key)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Ionicons name={t.icon} size={18} color={active ? colors.onPrimary : colors.secondaryText} />
                <Text style={[s.segmentText, active && { color: colors.onPrimary }]}>{t.label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* About */}
        <Text style={s.section}>ABOUT</Text>
        <FadeInView index={5} style={s.card}>
          <Row
            icon="information-circle-outline"
            title={`About Us`}
            subtitle={`${APP_NAME} · Version ${APP_VERSION}`}
            onPress={() => navigation?.navigate('AboutUs')}
          />
          <Row
            icon="book-outline"
            tint={colors.info}
            title="User Manual"
            subtitle="How to use SecurTap, step by step"
            onPress={() => navigation?.navigate('UserManual')}
            last
          />
        </FadeInView>

        {/* Log out */}
        <TouchableOpacity
          style={s.logout}
          onPress={confirmLogout}
          accessibilityRole="button"
        >
          <Ionicons name="log-out-outline" size={21} color={colors.danger} />
          <Text style={s.logoutText}>Log Out</Text>
        </TouchableOpacity>
      </ScrollView>

      {/* Profile sheet */}
      <Sheet visible={profileModal} onClose={() => setProfileModal(false)} colors={colors} title="Your profile">
        <Text style={s.label}>Full name</Text>
        <TextInput
          style={s.input}
          value={profileName}
          onChangeText={setProfileName}
          placeholder="Full name"
          placeholderTextColor={colors.muted}
          autoCapitalize="words"
        />
        <Text style={s.sheetHint}>Signed in as {user?.email || '—'}</Text>
        <PrimaryButton colors={colors} busy={saving} label="Save" onPress={saveProfile} />
      </Sheet>

      {/* Data retention sheet */}
      <Sheet visible={retentionModal} onClose={() => setRetentionModal(false)} colors={colors} title="Data retention">
        <Text style={s.sheetHint}>
          How long checked-out and cancelled guest records are kept. After that they are deleted automatically.
          The new period applies to guests checked out from now on. You can still delete a single record any
          time from Guests &gt; Past Guests.
        </Text>
        {RETENTION_OPTIONS.map((o) => {
          const active = retention === o.months;
          return (
            <TouchableOpacity
              key={o.months}
              style={[s.option, active && s.optionActive]}
              onPress={() => saveRetention(o.months)}
              disabled={saving}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
            >
              <View style={{ flex: 1 }}>
                <Text style={s.optionTitle}>{o.label}</Text>
                {o.note ? <Text style={s.optionNote}>{o.note}</Text> : null}
              </View>
              {active ? <Ionicons name="checkmark-circle" size={22} color={colors.success} /> : null}
            </TouchableOpacity>
          );
        })}
      </Sheet>

      {/* Reset password (OTP) sheet */}
      <Sheet
        visible={resetModal}
        onClose={closeReset}
        colors={colors}
        title={{ send: 'Reset password', code: 'Enter code', password: 'New password' }[resetStep]}
      >
        <View style={s.steps}>
          {['send', 'code', 'password'].map((step, i) => {
            const index = ['send', 'code', 'password'].indexOf(resetStep);
            return <View key={step} style={[s.step, i <= index && { backgroundColor: colors.primary }]} />;
          })}
        </View>

        {resetStep === 'send' ? (
          <>
            <Text style={s.sheetHint}>
              We'll email a 6-digit code to the address below. Enter it on the next step to choose a new password.
            </Text>
            <View style={s.emailBox}>
              <Ionicons name="mail-outline" size={18} color={colors.secondaryText} />
              <Text style={s.emailText} numberOfLines={1}>{user?.email || '—'}</Text>
            </View>
            <PrimaryButton colors={colors} busy={saving} label="Send code" onPress={sendResetCode} />
          </>
        ) : null}

        {resetStep === 'code' ? (
          <>
            <Text style={s.sheetHint}>
              Enter the 6-digit code sent to {user?.email}. It expires in 15 minutes.
            </Text>
            <TextInput
              style={s.otpInput}
              value={resetCode}
              onChangeText={(v) => setResetCode(v.replace(/\D/g, '').slice(0, 6))}
              placeholder="••••••"
              placeholderTextColor={colors.muted}
              keyboardType="number-pad"
              maxLength={6}
              autoFocus
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              accessibilityLabel="Six-digit reset code"
            />
            <PrimaryButton colors={colors} busy={saving} label="Verify code" onPress={verifyResetCode} />
            <View style={s.resendRow}>
              <Text style={s.sheetHint}>Didn't get it?</Text>
              <TouchableOpacity onPress={resendResetCode} disabled={resending || saving} accessibilityRole="button">
                {resending
                  ? <ActivityIndicator size="small" color={colors.text} />
                  : <Text style={s.resendLink}>Resend code</Text>}
              </TouchableOpacity>
            </View>
          </>
        ) : null}

        {resetStep === 'password' ? (
          <>
            <Text style={s.sheetHint}>Code verified. Choose a new password.</Text>
            <Text style={s.label}>New password</Text>
            <TextInput
              style={s.input}
              placeholder="At least 8 characters"
              placeholderTextColor={colors.muted}
              secureTextEntry
              autoFocus
              value={resetPassword}
              onChangeText={setResetPassword}
              textContentType="newPassword"
            />
            <Text style={s.label}>Confirm new password</Text>
            <TextInput
              style={s.input}
              placeholder="Type it again"
              placeholderTextColor={colors.muted}
              secureTextEntry
              value={resetConfirm}
              onChangeText={setResetConfirm}
              textContentType="newPassword"
            />
            <PrimaryButton colors={colors} busy={saving} label="Reset password" onPress={saveResetPassword} />
          </>
        ) : null}
      </Sheet>

      {/* Password sheet */}
      <Sheet
        visible={passwordModal}
        onClose={() => {
          // Never keep typed passwords around after the sheet closes.
          setPasswordModal(false);
          setCurrentPassword('');
          setNewPassword('');
          setConfirmPassword('');
        }}
        colors={colors}
        title="Change password"
      >
        <Text style={s.label}>Current password</Text>
        <TextInput
          style={s.input}
          placeholder="Your password now"
          placeholderTextColor={colors.muted}
          secureTextEntry
          value={currentPassword}
          onChangeText={setCurrentPassword}
          textContentType="password"
        />
        <Text style={s.label}>New password</Text>
        <TextInput
          style={s.input}
          placeholder="At least 8 characters"
          placeholderTextColor={colors.muted}
          secureTextEntry
          value={newPassword}
          onChangeText={setNewPassword}
        />
        <Text style={s.label}>Confirm new password</Text>
        <TextInput
          style={s.input}
          placeholder="Type it again"
          placeholderTextColor={colors.muted}
          secureTextEntry
          value={confirmPassword}
          onChangeText={setConfirmPassword}
        />
        <PrimaryButton colors={colors} busy={saving} label="Update password" onPress={savePassword} />
      </Sheet>
    </SafeAreaView>
  );
}

function Sheet({ visible, onClose, colors, title, children }) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' }}
      >
        <Pressable style={{ flex: 1 }} onPress={onClose} />
        <View style={{ backgroundColor: colors.card, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 22, paddingBottom: 32 }}>
          <View style={{ alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: 16 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 16 }}>
            <Text style={{ flex: 1, fontSize: 20, fontWeight: '800', color: colors.text }}>{title}</Text>
            <TouchableOpacity onPress={onClose} accessibilityLabel="Close">
              <Ionicons name="close" size={24} color={colors.secondaryText} />
            </TouchableOpacity>
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function PrimaryButton({ colors, busy, label, onPress }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={busy}
      style={{
        height: 52, borderRadius: 14, backgroundColor: colors.primary, marginTop: 8,
        alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.7 : 1,
      }}
    >
      {busy ? <ActivityIndicator color={colors.onPrimary} /> : (
        <Text style={{ color: colors.onPrimary, fontSize: 16, fontWeight: '800' }}>{label}</Text>
      )}
    </TouchableOpacity>
  );
}

const styles = (c) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: 20, paddingBottom: 110 },
    titleWrap: { marginBottom: 18 },
    subtitle: { fontSize: 15, color: c.secondaryText, marginTop: 4 },

    profile: {
      flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 18,
      backgroundColor: c.card, borderWidth: 1, borderColor: c.border,
    },
    avatar: {
      width: 52, height: 52, borderRadius: 26, backgroundColor: c.primary,
      alignItems: 'center', justifyContent: 'center',
    },
    avatarText: { color: c.onPrimary, fontSize: 22, fontWeight: '800' },
    profileName: { fontSize: 18, fontWeight: '800', color: c.text },
    profileEmail: { fontSize: 14, color: c.secondaryText, marginTop: 2 },

    section: { fontSize: 12, fontWeight: '800', letterSpacing: 1, color: c.secondaryText, marginTop: 24, marginBottom: 8, marginLeft: 4 },
    hint: { fontSize: 13, color: c.secondaryText, marginTop: 8, marginHorizontal: 4, lineHeight: 19 },
    card: { backgroundColor: c.card, borderRadius: 18, borderWidth: 1, borderColor: c.border, overflow: 'hidden' },

    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 13, minHeight: 62 },
    rowBorder: { borderBottomWidth: 1, borderBottomColor: c.border },
    rowIcon: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
    rowTitle: { fontSize: 16, fontWeight: '700', color: c.text },
    rowSubtitle: { fontSize: 13, color: c.secondaryText, marginTop: 2 },
    dot: { width: 10, height: 10, borderRadius: 5 },
    rowValue: { fontSize: 14, fontWeight: '700', color: c.secondaryText },
    option: {
      flexDirection: 'row', alignItems: 'center', padding: 14, borderRadius: 14, marginTop: 8,
      borderWidth: 1.5, borderColor: c.border,
    },
    optionActive: { borderColor: c.success, backgroundColor: c.successSoft },
    optionTitle: { fontSize: 16, fontWeight: '700', color: c.text },
    optionNote: { fontSize: 13, color: c.secondaryText, marginTop: 2 },

    segment: { flexDirection: 'row', padding: 5, gap: 5 },
    segmentItem: {
      flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center',
      height: 44, borderRadius: 13,
    },
    segmentActive: { backgroundColor: c.primary },
    segmentText: { fontSize: 14, fontWeight: '700', color: c.secondaryText },

    logout: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 28,
      height: 52, borderRadius: 14, borderWidth: 1.5, borderColor: c.danger, backgroundColor: c.dangerSoft,
    },
    logoutText: { color: c.danger, fontSize: 16, fontWeight: '800' },

    label: { fontSize: 14, fontWeight: '700', color: c.text, marginBottom: 6 },
    input: {
      height: 50, borderWidth: 1, borderColor: c.border, borderRadius: 12, paddingHorizontal: 14,
      marginBottom: 14, color: c.text, backgroundColor: c.input, fontSize: 16,
    },
    sheetHint: { fontSize: 13, color: c.secondaryText, marginBottom: 8 },
    steps: { flexDirection: 'row', gap: 6, marginBottom: 16 },
    step: { flex: 1, height: 4, borderRadius: 2, backgroundColor: c.border },
    emailBox: {
      flexDirection: 'row', alignItems: 'center', gap: 8, height: 50, paddingHorizontal: 14,
      borderRadius: 12, backgroundColor: c.secondaryBackground, marginTop: 4, marginBottom: 8,
    },
    emailText: { flex: 1, fontSize: 15, fontWeight: '700', color: c.text },
    otpInput: {
      height: 62, borderRadius: 14, borderWidth: 1.5, borderColor: c.border, backgroundColor: c.input,
      fontSize: 28, fontWeight: '800', letterSpacing: 14, textAlign: 'center', color: c.text,
      marginTop: 4, marginBottom: 8,
    },
    resendRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 14 },
    resendLink: { fontSize: 13, fontWeight: '800', color: c.text, marginBottom: 8 },
  });
