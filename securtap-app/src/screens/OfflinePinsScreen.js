import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as SecureStore from 'expo-secure-store';

import { api, getErrorMessage } from '../lib/api';
import { invokeTuyaLock } from '../lib/tuya';
import { useTheme } from '../context/ThemeContext';
import { PageTitleRow } from '../components/PageTitle';
import { FadeInView } from '../components/Motion';
import PinDigits from '../components/PinDigits';

// Settings > Offline PINs.
// An offline PIN is a Tuya PIN the lock checks by itself, so it opens the door even when
// the LOCK has no internet (brownout, router down). This page:
//   - lists every offline PIN that still works, on every lock;
//   - makes a new one on demand (only this phone needs internet, not the lock);
//   - keeps an encrypted copy on this phone, so the list still opens with no signal.
const CACHE_KEY = 'securtap_offline_pins';
const DURATIONS = [
  { hours: 1, label: '1 hour' },
  { hours: 3, label: '3 hours' },
  { hours: 12, label: '12 hours' },
  { hours: 24, label: '1 day' },
  { hours: 72, label: '3 days' },
  { hours: 168, label: '7 days' },
];

function formatWhen(value) {
  if (!value) return '';
  return new Date(value).toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
  });
}

function timeLeft(value) {
  const ms = new Date(value).getTime() - Date.now();
  if (ms <= 0) return 'ended';
  const h = Math.floor(ms / 3600000);
  if (h >= 48) return `${Math.floor(h / 24)} days left`;
  if (h >= 1) return `${h} h ${Math.floor((ms % 3600000) / 60000)} min left`;
  return `${Math.max(1, Math.floor(ms / 60000))} min left`;
}

async function readCache() {
  try {
    const raw = await SecureStore.getItemAsync(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function writeCache(pins) {
  try {
    await SecureStore.setItemAsync(CACHE_KEY, JSON.stringify({ savedAt: new Date().toISOString(), pins }));
  } catch (error) {
    console.warn('Saving offline PINs on the phone failed:', error?.message);
  }
}

export default function OfflinePinsScreen({ navigation }) {
  const { colors } = useTheme();
  const s = useMemo(() => styles(colors), [colors]);

  const [locks, setLocks] = useState([]);
  const [pins, setPins] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [offlineCopy, setOfflineCopy] = useState(null); // savedAt when showing the phone's copy

  const [lockId, setLockId] = useState(null);
  const [hours, setHours] = useState(24);
  const [label, setLabel] = useState('');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(null);
  // { lockId, lockName, deviceId, code, validUntil } while a clear code is shown.
  const [clearing, setClearing] = useState(null);
  const [clearBusy, setClearBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const now = new Date().toISOString();
      const [lockRes, pinRes] = await Promise.all([
        api.from('smart_locks').select('id, lock_name, device_id, tuya_device_id, status, offline_notified').order('lock_name'),
        api
          .from('lock_passcodes')
          .select('id, lock_id, label, passcode, valid_from, valid_until, created_at')
          .eq('kind', 'offline')
          .eq('status', 'active')
          .gt('valid_until', now)
          .order('valid_until', { ascending: true }),
      ]);
      if (lockRes.error) throw lockRes.error;
      if (pinRes.error) throw pinRes.error;
      const lockList = lockRes.data || [];
      const names = Object.fromEntries(lockList.map((l) => [l.id, l.lock_name || 'Door']));
      const list = (pinRes.data || []).map((p) => ({ ...p, lockName: names[p.lock_id] || 'Door' }));
      setLocks(lockList);
      setPins(list);
      setOfflineCopy(null);
      setLockId((current) => current || lockList[0]?.id || null);
      writeCache(list);
    } catch (error) {
      // No signal (or the server is down): show the copy saved on this phone.
      const cache = await readCache();
      if (cache) {
        setPins((cache.pins || []).filter((p) => new Date(p.valid_until).getTime() > Date.now()));
        setOfflineCopy(cache.savedAt);
      } else {
        Alert.alert('Could not load offline PINs', getErrorMessage(error));
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const selectedLock = locks.find((l) => l.id === lockId);

  const create = () => {
    if (!selectedLock) {
      Alert.alert('Choose a lock', 'Pick the door this offline PIN is for.');
      return;
    }
    const duration = DURATIONS.find((d) => d.hours === hours)?.label || `${hours} hours`;
    Alert.alert(
      'Create an offline PIN?',
      `For ${selectedLock.lock_name || 'this door'}, working for ${duration}.\n\n` +
        'It works even when the lock has no internet, but it CANNOT be deleted early: it keeps working ' +
        'until its end time. Only give it to someone you trust.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Create', onPress: doCreate },
      ]
    );
  };

  const doCreate = async () => {
    setCreating(true);
    try {
      const result = await invokeTuyaLock({
        action: 'pin_offline_create',
        deviceId: selectedLock.device_id || selectedLock.tuya_device_id,
        hours,
        label: label.trim() || 'Offline PIN',
      });
      setCreated({ ...result, lockName: selectedLock.lock_name || 'Door' });
      setLabel('');
      load();
    } catch (error) {
      Alert.alert(
        'Could not create the offline PIN',
        `${error?.message || getErrorMessage(error)}\n\nSome lock models do not support offline PINs.`
      );
    } finally {
      setCreating(false);
    }
  };

  // Offline PINs live only inside the lock, so they cannot be deleted over the internet.
  // Tuya gives a one-time clear code instead; typed on the keypad, it erases every offline
  // PIN on that lock.
  const removePin = (p) => {
    const lock = locks.find((l) => l.id === p.lock_id);
    if (!lock) {
      Alert.alert('Needs internet', 'Connect this phone to the internet to remove an offline PIN.');
      return;
    }
    const others = pins.filter((x) => x.lock_id === p.lock_id).length - 1;
    Alert.alert(
      'Remove offline PIN?',
      `An offline PIN is stored inside the lock, so it can only be removed AT THE DOOR.\n\n` +
        `SecurTap gets a one-time clear code. Type it on ${lock.lock_name || 'the lock'}'s keypad and ` +
        `${others > 0 ? `all ${others + 1} offline PINs on this lock stop` : 'this offline PIN stops'} working.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Get clear code', onPress: () => getClearCode(lock) },
      ]
    );
  };

  const getClearCode = async (lock) => {
    setClearBusy(true);
    try {
      const deviceId = lock.device_id || lock.tuya_device_id;
      const result = await invokeTuyaLock({ action: 'pin_offline_clear', deviceId });
      setClearing({ lockId: lock.id, lockName: lock.lock_name || 'Door', deviceId, code: result.clearCode, validUntil: result.validUntil });
    } catch (error) {
      Alert.alert(
        'Could not get a clear code',
        `${error?.message || getErrorMessage(error)}\n\nSome lock models do not support clearing offline PINs. ` +
          'The PIN then stops working by itself at its end time.'
      );
    } finally {
      setClearBusy(false);
    }
  };

  const confirmCleared = () => {
    Alert.alert('Did you type the clear code at the door?', 'Only confirm after entering it on the keypad.', [
      { text: 'Not yet', style: 'cancel' },
      {
        text: 'Yes, cleared',
        onPress: async () => {
          setClearBusy(true);
          try {
            const result = await invokeTuyaLock({ action: 'pin_offline_cleared', deviceId: clearing.deviceId });
            setClearing(null);
            await load();
            Alert.alert('Offline PINs removed', `${result.cleared || 0} offline PIN(s) on this lock are marked as removed.`);
          } catch (error) {
            Alert.alert('Could not update', error?.message || getErrorMessage(error));
          } finally {
            setClearBusy(false);
          }
        },
      },
    ]);
  };

  const share = (pin) => {
    Share.share({
      message:
        `Your door PIN for ${pin.lockName}: ${pin.passcode || pin.pin}\n` +
        `Works until ${formatWhen(pin.valid_until || pin.validUntil)} (even without internet).\n` +
        'Enter it on the keypad, then press # or the lock button.',
    }).catch(() => {});
  };

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <ScrollView
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
      >
        <PageTitleRow
          title="OFFLINE PINS"
          onBack={navigation?.canGoBack?.() ? () => navigation.goBack() : undefined}
        />
        <Text style={s.subtitle}>
          Door PINs that work even when the lock has no internet. They cannot be deleted early.
        </Text>

        {offlineCopy ? (
          <View style={[s.banner, { backgroundColor: colors.warningSoft }]}>
            <Ionicons name="cloud-offline-outline" size={18} color={colors.warning} />
            <Text style={[s.bannerText, { color: colors.warning }]}>
              No connection. Showing the copy saved on this phone ({formatWhen(offlineCopy)}). Creating a new PIN
              needs internet on this phone.
            </Text>
          </View>
        ) : null}

        {/* Just created */}
        {created ? (
          <FadeInView style={[s.newCard, { borderColor: colors.success }]}>
            <Text style={[s.newTitle, { color: colors.success }]}>NEW OFFLINE PIN · {created.lockName}</Text>
            <PinDigits pin={created.pin} maxSize={40} />
            <Text style={s.meta}>Works until {formatWhen(created.validUntil)} · {created.label}</Text>
            <Pressable style={s.shareBtn} onPress={() => share({ ...created, passcode: created.pin, valid_until: created.validUntil })}>
              <Ionicons name="share-outline" size={18} color={colors.onPrimary} />
              <Text style={s.shareText}>Share PIN</Text>
            </Pressable>
          </FadeInView>
        ) : null}

        {/* Clear code to type at the door */}
        {clearing ? (
          <FadeInView style={[s.newCard, { borderColor: colors.danger }]}>
            <Text style={[s.newTitle, { color: colors.danger }]}>CLEAR CODE · {clearing.lockName}</Text>
            <PinDigits pin={clearing.code} maxSize={40} />
            <Text style={[s.meta, { textAlign: 'center', marginTop: 10 }]}>
              1. Go to the door.{'\n'}2. Type this code on the keypad, then # (or the lock button).{'\n'}
              3. Every offline PIN on this lock stops working.{'\n'}
              Works until {formatWhen(clearing.validUntil)}.
            </Text>
            <Pressable style={[s.createBtn, { alignSelf: 'stretch' }, clearBusy && { opacity: 0.5 }]} onPress={confirmCleared} disabled={clearBusy}>
              <Ionicons name="checkmark-done-outline" size={19} color={colors.onPrimary} />
              <Text style={s.shareText}>I entered it at the door</Text>
            </Pressable>
            <Pressable onPress={() => setClearing(null)} style={{ marginTop: 12 }} hitSlop={8}>
              <Text style={[s.meta, { fontWeight: '700' }]}>Cancel</Text>
            </Pressable>
          </FadeInView>
        ) : null}

        {/* Current offline PINs */}
        <Text style={s.section}>WORKING NOW</Text>
        {loading ? (
          <ActivityIndicator color={colors.text} style={{ marginVertical: 20 }} />
        ) : pins.length === 0 ? (
          <View style={s.card}>
            <Text style={s.empty}>
              No offline PINs right now. SecurTap makes one automatically when a guest's lock is offline at
              check-in, or you can create one below.
            </Text>
          </View>
        ) : (
          pins.map((p, i) => (
            <FadeInView key={p.id} index={i} style={s.card}>
              <View style={s.pinTop}>
                <View style={{ flex: 1 }}>
                  <Text style={s.pinCode} selectable>{p.passcode}</Text>
                  <Text style={s.meta}>{p.lockName} · {p.label}</Text>
                  <Text style={s.meta}>Until {formatWhen(p.valid_until)} · {timeLeft(p.valid_until)}</Text>
                </View>
                <View style={{ gap: 18, alignItems: 'center' }}>
                  <Pressable onPress={() => share(p)} hitSlop={10} accessibilityLabel={`Share PIN for ${p.lockName}`}>
                    <Ionicons name="share-outline" size={22} color={colors.text} />
                  </Pressable>
                  {!offlineCopy ? (
                    <Pressable
                      onPress={() => removePin(p)}
                      hitSlop={10}
                      disabled={clearBusy}
                      accessibilityLabel={`Remove offline PIN for ${p.lockName}`}
                    >
                      <Ionicons name="trash-outline" size={21} color={colors.danger} />
                    </Pressable>
                  ) : null}
                </View>
              </View>
            </FadeInView>
          ))
        )}

        {/* Create */}
        <Text style={s.section}>CREATE AN OFFLINE PIN</Text>
        <View style={s.card}>
          <Text style={s.label}>Door</Text>
          <View style={s.chips}>
            {locks.length === 0 ? (
              <Text style={s.empty}>{offlineCopy ? 'Needs internet on this phone.' : 'No locks yet. Add one in the LOCK tab.'}</Text>
            ) : (
              locks.map((l) => {
                const on = l.id === lockId;
                return (
                  <Pressable key={l.id} onPress={() => setLockId(l.id)} style={[s.chip, on && s.chipOn]}>
                    <Ionicons
                      name={l.offline_notified || l.status === 'offline' ? 'cloud-offline-outline' : 'lock-closed-outline'}
                      size={14}
                      color={on ? colors.onPrimary : colors.text}
                    />
                    <Text style={[s.chipText, on && { color: colors.onPrimary }]}>{l.lock_name || 'Door'}</Text>
                  </Pressable>
                );
              })
            )}
          </View>

          <Text style={s.label}>Works for</Text>
          <View style={s.chips}>
            {DURATIONS.map((d) => {
              const on = d.hours === hours;
              return (
                <Pressable key={d.hours} onPress={() => setHours(d.hours)} style={[s.chip, on && s.chipOn]}>
                  <Text style={[s.chipText, on && { color: colors.onPrimary }]}>{d.label}</Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={s.label}>Who it is for (optional)</Text>
          <TextInput
            style={s.input}
            value={label}
            onChangeText={setLabel}
            placeholder="e.g. Maria - Room 2, Cleaner"
            placeholderTextColor={colors.muted}
            maxLength={60}
          />

          <Text style={s.hint}>
            Tuya works in whole hours: the PIN starts at the beginning of this hour and ends at the end of the
            last hour. Most Tuya Wi-Fi keypad locks support offline PINs.
          </Text>

          <Pressable
            style={[s.createBtn, (creating || !selectedLock || offlineCopy) && { opacity: 0.5 }]}
            onPress={create}
            disabled={creating || !selectedLock || !!offlineCopy}
          >
            {creating ? (
              <ActivityIndicator color={colors.onPrimary} />
            ) : (
              <>
                <Ionicons name="key-outline" size={19} color={colors.onPrimary} />
                <Text style={s.shareText}>Create offline PIN</Text>
              </>
            )}
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = (c) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: 20, paddingBottom: 110 },
    subtitle: { fontSize: 14, color: c.secondaryText, marginTop: 6 },
    banner: { flexDirection: 'row', gap: 8, padding: 12, borderRadius: 12, marginTop: 16, alignItems: 'flex-start' },
    bannerText: { flex: 1, fontSize: 13, fontWeight: '600' },
    section: { fontSize: 12, fontWeight: '800', letterSpacing: 1, color: c.secondaryText, marginTop: 24, marginBottom: 8, marginLeft: 4 },
    card: { backgroundColor: c.card, borderRadius: 16, padding: 16, marginBottom: 10, borderWidth: 1, borderColor: c.border },
    newCard: { backgroundColor: c.card, borderRadius: 16, padding: 18, marginTop: 16, borderWidth: 2, alignItems: 'center' },
    newTitle: { fontSize: 12, fontWeight: '800', letterSpacing: 1 },
    bigPin: { fontSize: 34, fontWeight: '800', letterSpacing: 4, color: c.text, marginVertical: 10 },
    pinTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    pinCode: { fontSize: 24, fontWeight: '800', letterSpacing: 2, color: c.text },
    meta: { fontSize: 13, color: c.secondaryText, marginTop: 3 },
    empty: { fontSize: 14, color: c.secondaryText },
    label: { fontSize: 13, fontWeight: '700', color: c.text, marginBottom: 8, marginTop: 6 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, backgroundColor: c.secondaryBackground },
    chipOn: { backgroundColor: c.primary },
    chipText: { fontSize: 13, fontWeight: '600', color: c.text },
    input: { borderWidth: 1, borderColor: c.border, borderRadius: 12, paddingHorizontal: 14, height: 46, color: c.text, backgroundColor: c.inputBackground || c.card },
    hint: { fontSize: 12, color: c.secondaryText, marginTop: 10, lineHeight: 17 },
    createBtn: { marginTop: 14, height: 50, borderRadius: 14, backgroundColor: c.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
    shareBtn: { marginTop: 12, height: 44, paddingHorizontal: 18, borderRadius: 12, backgroundColor: c.primary, flexDirection: 'row', alignItems: 'center', gap: 8 },
    shareText: { color: c.onPrimary, fontSize: 15, fontWeight: '700' },
  });
