import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as LocalAuthentication from 'expo-local-authentication';
import Constants from 'expo-constants';

import { registerForPush, unregisterPush } from '../lib/notifications';
import { api, getErrorMessage } from '../lib/api';
import { useTheme } from '../context/ThemeContext';
import { APP_NAME, API_BASE_URL } from '../constants';
import { APP_LOCK_KEY } from '../components/AppLock';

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

export default function SettingsScreen({ onLogout }) {
  const { colors, themeMode, setThemeMode } = useTheme();
  const s = styles(colors);

  const [user, setUser] = useState(null);
  const [fullName, setFullName] = useState('');
  const [notifications, setNotifications] = useState(true);
  const [appLock, setAppLock] = useState(false);
  const [server, setServer] = useState({ state: 'checking' });
  const [retention, setRetention] = useState(36);
  const [retentionModal, setRetentionModal] = useState(false);

  const [profileModal, setProfileModal] = useState(false);
  const [passwordModal, setPasswordModal] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);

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

  const checkServer = useCallback(async () => {
    setServer({ state: 'checking' });
    const started = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60000);
      const res = await fetch(`${API_BASE_URL}/api/health/`, { signal: controller.signal });
      clearTimeout(timer);
      setServer(res.ok ? { state: 'online', ms: Date.now() - started } : { state: 'error', code: res.status });
    } catch {
      setServer({ state: 'offline' });
    }
  }, []);

  useEffect(() => {
    checkServer();
  }, [checkServer]);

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
      const { error } = await api.auth.updateUser({ password: newPassword });
      if (error) throw error;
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

  const showPrivacy = () =>
    Alert.alert(
      'Privacy & data',
      `${APP_NAME} stores accounts, properties, locks, guests, payments and door activity on the private ${APP_NAME} ` +
        'server. API keys stay on the server, never in the app.\n\n' +
        `Checked-out guest records are deleted automatically after ${retentionLabel(retention)} (Settings > Data retention). ` +
        'Door PINs never appear in notifications or the activity history.'
    );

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

  const serverText = {
    checking: 'Checking…',
    online: `Online${server.ms ? ` · ${server.ms} ms` : ''}`,
    offline: 'Not reachable · check your internet',
    error: `Error ${server.code || ''}`,
  }[server.state];
  const serverColor = { online: colors.success, checking: colors.muted }[server.state] || colors.danger;

  const initial = (fullName || user?.email || '?').trim().charAt(0).toUpperCase();

  return (
    <SafeAreaView style={s.screen}>
      <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
        <Text style={s.title}>Settings</Text>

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

        {/* Security */}
        <Text style={s.section}>SECURITY</Text>
        <View style={s.card}>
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
            last
          />
        </View>

        {/* Notifications */}
        <Text style={s.section}>NOTIFICATIONS</Text>
        <View style={s.card}>
          <Row
            icon="notifications-outline"
            tint={colors.danger}
            title="Push notifications"
            subtitle={notifications ? 'This phone receives alerts, even when the app is closed' : 'Off on this phone'}
            right={<Switch value={notifications} onValueChange={toggleNotifications} />}
            last
          />
        </View>
        <Text style={s.hint}>
          Door unlocks, wrong PIN / fingerprint / NFC alarms, tamper, low battery, lock offline, new guests,
          payments and complaints.
        </Text>

        {/* Guest data */}
        <Text style={s.section}>GUEST DATA</Text>
        <View style={s.card}>
          <Row
            icon="time-outline"
            tint={colors.info}
            title="Data retention"
            subtitle={`Past guest records are deleted after ${retentionLabel(retention)}`}
            onPress={() => setRetentionModal(true)}
            right={
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={s.rowValue}>{retentionLabel(retention)}</Text>
                <Ionicons name="chevron-forward" size={18} color={colors.muted} />
              </View>
            }
            last
          />
        </View>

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
        <View style={s.card}>
          <Row
            icon="cloud-outline"
            tint={serverColor}
            title="Server"
            subtitle={serverText}
            onPress={checkServer}
            right={
              server.state === 'checking'
                ? <ActivityIndicator size="small" color={colors.muted} />
                : <View style={[s.dot, { backgroundColor: serverColor }]} />
            }
          />
          <Row icon="shield-checkmark-outline" tint={colors.success} title="Privacy & data" onPress={showPrivacy} />
          <Row
            icon="information-circle-outline"
            title={APP_NAME}
            subtitle={`Version ${APP_VERSION} · Android`}
            right={null}
            last
          />
        </View>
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

      {/* Password sheet */}
      <Sheet visible={passwordModal} onClose={() => setPasswordModal(false)} colors={colors} title="Change password">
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
    title: { fontSize: 30, fontWeight: '800', color: c.text, marginBottom: 16 },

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
  });
