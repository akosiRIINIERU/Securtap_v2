
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import {
  api,
  getErrorMessage,
} from '../lib/api';
import { invokeTuyaLock } from '../lib/tuya';
import { useLiveLockStatus } from '../lib/useLiveLockStatus';
import { useTheme } from '../context/ThemeContext';
import { useRole } from '../lib/useRole';
import { PageTitle } from '../components/PageTitle';
import { AnimatedLockIcon, FadeInView, PulseDot } from '../components/Motion';
import PinDigits from '../components/PinDigits';
import { APP_NAME, DEFAULT_PIN_HOURS, LOCK_POLL_INTERVAL_MS } from '../constants';

const LOCK_COLUMNS = [
  'id',
  'property_id',
  'unit_id',
  'lock_name',
  'provider',
  'device_id',
  'device_name',
  'lock_model',
  'status',
  'battery_level',
  'auto_lock_enabled',
  'auto_lock_seconds',
  'last_seen_at',
  'created_at',
  'updated_at',
  'tuya_device_id',
  'tuya_device_name',
  'tuya_product_id',
  'tuya_region',
  'last_synced_at',
  'offline_notified',
].join(', ');

// ---- display helpers ------------------------------------------------------

function formatDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    hour12: true,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function timeLeft(value) {
  if (!value) return 'No expiry';
  const ms = new Date(value).getTime() - Date.now();
  if (ms <= 0) return 'Expired';
  const hours = Math.floor(ms / 3600000);
  if (hours >= 48) return `${Math.floor(hours / 24)} days left`;
  if (hours >= 1) return `${hours}h ${Math.floor((ms % 3600000) / 60000)}m left`;
  return `${Math.max(1, Math.floor(ms / 60000))} min left`;
}

const STATUS_INFO = {
  locked: { label: 'Locked', icon: 'lock-closed', color: '#2e7d32' },
  unlocked: { label: 'Unlocked', icon: 'lock-open', color: '#b26a00' },
  offline: { label: 'Offline', icon: 'cloud-offline-outline', color: '#8a8a8a' },
  online: { label: 'Online', icon: 'wifi', color: '#1565c0' },
};

function lastOpenedText(unlock) {
  if (!unlock?.at) return null;
  const who = unlock.guest ? ` (${unlock.guest})` : '';
  return `Last opened ${formatDateTime(unlock.at)} · ${unlock.method || 'unlock'}${who}`;
}

// Locked / Unlocked. While the lock is offline its last state may be out of
// date, so it is shown as "Last: Locked" etc.
function statusInfo(lock) {
  // Offline or not reported: the last lock state may be out of date.
  const offline = ['offline', 'unknown'].includes(connectionInfo(lock).state);
  const info = STATUS_INFO[lock?.status];
  if (!info || lock?.status === 'offline' || lock?.status === 'online') {
    return { label: offline ? 'State unknown' : 'Unknown', icon: 'help-circle-outline', color: '#8a8a8a' };
  }
  return offline ? { ...info, label: `Last: ${info.label}`, color: '#8a8a8a' } : info;
}

// Device connection (Wi-Fi / gateway to Tuya Cloud).
// `online` comes from the live check that runs every few seconds on this tab;
// until the first check answers, use what the server saved last.
const CONNECTION = {
  online: { state: 'online', label: 'Online', icon: 'wifi', color: '#16A34A' },
  offline: { state: 'offline', label: 'Offline', icon: 'cloud-offline-outline', color: '#DC2626' },
  unknown: { state: 'unknown', label: 'Unknown', icon: 'help-circle-outline', color: '#8a8a8a' },
  checking: { state: 'checking', label: 'Checking…', icon: 'sync-outline', color: '#8a8a8a' },
  // Tuya still says online, but the lock has gone quiet (sleeping battery lock with no power / Wi-Fi).
  silent: { state: 'offline', label: 'Not responding', icon: 'cloud-offline-outline', color: '#DC2626' },
};

// Before the first live check: a lock seen online in the last few minutes.
const RECENTLY_SEEN_MS = 5 * 60 * 1000;

function connectionInfo(lock) {
  if (lock?.not_responding) return CONNECTION.silent;
  if (lock?.online === true) return CONNECTION.online;
  if (lock?.online === false) return CONNECTION.offline;
  if (lock?.status === 'offline' || lock?.offline_notified) return CONNECTION.offline;
  // The live check answered, but Tuya would not say: do not guess "online".
  if (lock?.online === null) return CONNECTION.unknown;
  const seen = lock?.last_seen_at ? new Date(lock.last_seen_at).getTime() : 0;
  if (seen && Date.now() - seen < RECENTLY_SEEN_MS) return CONNECTION.online;
  return CONNECTION.checking;
}

// "Online now" / "Offline · last online Nov 15, 2:05 PM".
function connectionDetail(lock) {
  const c = connectionInfo(lock);
  if (lock?.not_responding) {
    return lock?.reported_at
      ? `Tuya still lists this lock as online, but it has not reported since ${formatDateTime(lock.reported_at)}. It may have no power or Wi-Fi.`
      : 'Tuya still lists this lock as online, but it has stopped reporting. It may have no power or Wi-Fi.';
  }
  if (c.state === 'online') {
    return 'Connected to Wi-Fi and Tuya Cloud. Tuya can take a few minutes to notice a lock that just lost Wi-Fi or power.';
  }
  if (c.state === 'checking') return 'Checking connection…';
  if (c.state === 'unknown') {
    return lock?.last_seen_at
      ? `Tuya did not report the connection. Last online ${formatDateTime(lock.last_seen_at)}`
      : 'Tuya did not report the connection.';
  }
  return lock?.last_seen_at
    ? `Last online ${formatDateTime(lock.last_seen_at)}`
    : 'Not connected yet';
}

function batteryInfo(level) {
  if (level == null) return { label: '--', icon: 'battery-half-outline', color: '#8a8a8a' };
  const color = level <= 20 ? '#c62828' : level <= 40 ? '#b26a00' : '#2e7d32';
  const icon = level >= 60 ? 'battery-full' : level >= 25 ? 'battery-half' : 'battery-dead';
  return { label: `${level}%`, icon, color };
}

export default function LockManagementScreen() {
  const { colors } = useTheme();
  const { isOwner } = useRole(); // only owners may remove locks

  const [showTech, setShowTech] = useState(false);
  const [locks, setLocks] = useState([]);
  const [properties, setProperties] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyLockId, setBusyLockId] = useState('');
  const [showAddLock, setShowAddLock] = useState(false);
  const [selectedLock, setSelectedLock] = useState(null);
  const [passcodes, setPasscodes] = useState([]);
  const [newPin, setNewPin] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinLabel, setPinLabel] = useState('');
  const [pinHours, setPinHours] = useState(DEFAULT_PIN_HOURS);

  const [lockName, setLockName] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [propertyId, setPropertyId] = useState('');

  const loadLocks = useCallback(async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true);

      const {
        data: { user },
        error: authError,
      } = await api.auth.getUser();

      if (authError) throw authError;

      if (!user) {
        setLocks([]);
        return;
      }

      const { data, error } = await api
        .from('smart_locks')
        .select(LOCK_COLUMNS)
        .order('created_at', { ascending: false });

      if (error) throw error;

      setLocks(data || []);
    } catch (error) {
      console.error('Load locks error:', error);

      Alert.alert(
        'Unable to Load Locks',
        getErrorMessage(error)
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const loadProperties = useCallback(async () => {
    try {
      const {
        data: { user },
        error: authError,
      } = await api.auth.getUser();

      if (authError) throw authError;

      if (!user) {
        setProperties([]);
        return;
      }

      const { data, error } = await api
        .from('properties')
        .select('id, property_name, name')
        .order('property_name', { ascending: true });

      if (error) throw error;

      setProperties(data || []);
      return data || [];
    } catch (error) {
      console.error('Load lock properties error:', error);

      Alert.alert(
        'Unable to Load Properties',
        getErrorMessage(error)
      );
    }
  }, []);

  useEffect(() => {
    loadLocks();
    loadProperties();

    // Reload the list when a lock is added, removed or its saved status changes.
    const channel = api
      .channel('smart-locks-realtime')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'smart_locks',
        },
        () => {
          loadLocks({ silent: true });
        }
      )
      .subscribe();

    return () => {
      api.removeChannel(channel);
    };
  }, [loadLocks, loadProperties]);

  // Puts a status result from the server on screen. The server already saved
  // it (only when something changed), so the app does not write anything.
  const applyStatus = useCallback((lockId, result) => {
    const saved = result?.lock || {};
    if (saved.battery_level == null) {
      // Helps find the battery field name if this lock model uses an unusual one.
      console.log(
        'Lock reported no battery value. Status codes:',
        JSON.stringify((result?.status || []).map((s) => `${s?.code}=${JSON.stringify(s?.value)}`))
      );
    }
    const update = (item) =>
      item.id === lockId
        ? {
            ...item,
            status: saved.status ?? item.status,
            battery_level: saved.battery_level ?? item.battery_level,
            last_seen_at: saved.last_seen_at ?? item.last_seen_at,
            last_unlock: saved.last_unlock ?? item.last_unlock,
            // true / false from Tuya, or null when Tuya could not say (never "online" by default).
            online: typeof result?.online === 'boolean' ? result.online : null,
            checked_at: Date.now(),
            not_responding: result?.notResponding === true,
            reported_at: result?.reportedAt ?? item.reported_at,
            // What the lock itself reported (shown under "Technical details" to diagnose
            // locks whose battery / lock state codes are unusual).
            raw_status: Array.isArray(result?.status) ? result.status : item.raw_status,
          }
        : item;

    setLocks((current) => current.map(update));
    setSelectedLock((current) => (current ? update(current) : current));
  }, []);

  // Live lock status every few seconds while this tab is on screen.
  useLiveLockStatus(locks, applyStatus);

  // Refresh button in the lock details. `quiet` skips the error alert
  // (used when the details open).
  const refreshLock = async (lock, { quiet = false } = {}) => {
    const deviceId = lock?.device_id || lock?.tuya_device_id;
    if (!deviceId) return;

    setBusyLockId(lock.id);
    try {
      const result = await invokeTuyaLock({ action: 'status', deviceId, fresh: true });
      applyStatus(lock.id, result);
    } catch (error) {
      if (!quiet) {
        Alert.alert('Could not refresh', error?.message || getErrorMessage(error));
      }
    } finally {
      setBusyLockId('');
    }
  };

  const registerLock = async () => {
    const cleanName = lockName.trim();
    const cleanDeviceId = deviceId.trim();

    if (!cleanName) {
      Alert.alert(
        'Missing Lock Name',
        'Enter a name for the smart lock.'
      );
      return;
    }

    if (!cleanDeviceId) {
      Alert.alert(
        'Missing Device ID',
        'Enter the Tuya device ID.'
      );
      return;
    }

    if (!propertyId) {
      Alert.alert(
        'Property Required',
        'Select the property where this lock is installed.'
      );
      return;
    }

    try {
      setSaving(true);

      const {
        data: { user },
        error: authError,
      } = await api.auth.getUser();

      if (authError) throw authError;

      if (!user) {
        Alert.alert(
          'Session Expired',
          'Please log in again.'
        );
        return;
      }

      const now = new Date().toISOString();

      const { data, error } = await api
        .from('smart_locks')
        .insert({
          property_id: propertyId,
          lock_name: cleanName,
          device_id: cleanDeviceId,
          device_name: cleanName,
          provider: 'tuya',
          status: 'offline',
          auto_lock_enabled: false,
          created_at: now,
          updated_at: now,
        })
        .select(LOCK_COLUMNS)
        .single();

      if (error) throw error;

      setLockName('');
      setDeviceId('');
      setPropertyId('');
      setShowAddLock(false);

      await loadLocks();

      try {
        const result = await invokeTuyaLock({
          action: 'status',
          deviceId: cleanDeviceId,
        });

        applyStatus(data.id, result);

        Alert.alert(
          'Smart Lock Connected',
          `${cleanName} was saved and Tuya responded successfully.`
        );
      } catch (connectError) {
        console.error(
          'Initial Tuya status check failed:',
          connectError
        );

        Alert.alert(
          'Lock Saved — Connection Pending',
          `${cleanName} was saved, but its initial Tuya status check failed.\n\n${connectError?.message || 'Check the server settings on Render and the device ID.'}`
        );
      }
    } catch (error) {
      console.error('Register smart lock error:', error);

      Alert.alert(
        'Unable to Register Lock',
        getErrorMessage(error)
      );
    } finally {
      setSaving(false);
    }
  };

  const reloadPins = async (lock) => {
    const { data, error } = await api
      .from('lock_passcodes')
      .select('id, label, passcode, status, valid_from, valid_until, created_at, guest_id, tuya_password_id, kind, delete_requested_at')
      .eq('lock_id', lock.id)
      .order('created_at', { ascending: false });

    if (error) {
      Alert.alert('Unable to load PINs', getErrorMessage(error));
      setPasscodes([]);
    } else {
      setPasscodes(data || []);
    }
  };

  const openLockDetails = async (lock) => {
    setSelectedLock(lock);
    setNewPin('');
    setPinLabel('');
    setPinHours(DEFAULT_PIN_HOURS);
    refreshLock(lock, { quiet: true });
    await reloadPins(lock);
  };

  const sharePin = async (pin, validUntil) => {
    try {
      await Share.share({
        message: `Your ${APP_NAME} door PIN: ${pin}${
          validUntil ? `
Valid until ${formatDateTime(validUntil)}` : ''
        }
Enter it on the lock keypad.`,
      });
    } catch (error) {
      console.warn('Share failed:', error?.message);
    }
  };

  // Deleted, but the lock has not confirmed it yet (a sleeping lock applies it when it wakes),
  // so these can still open the door. The server keeps checking and re-sending.
  const removingPins = passcodes.filter(
    (p) => p.status === 'revoking' && (!p.valid_until || new Date(p.valid_until).getTime() > Date.now())
  );

  const activePins = passcodes.filter(
    (p) =>
      p.status === 'active' &&
      (!p.valid_until || new Date(p.valid_until).getTime() > Date.now())
  );

  // Runs a PIN action on the Tuya lock through the SecurTap server.
  const runPinAction = async (params, failTitle) => {
    const deviceId = selectedLock?.device_id || selectedLock?.tuya_device_id;

    if (!deviceId) {
      Alert.alert('Missing Device ID', 'This lock has no Tuya device ID.');
      return null;
    }

    setPinBusy(true);

    try {
      const result = await invokeTuyaLock({ deviceId, ...params });
      await reloadPins(selectedLock);
      return result;
    } catch (e) {
      Alert.alert(failTitle, e?.message || getErrorMessage(e));
      return null;
    } finally {
      setPinBusy(false);
    }
  };

  // Older PINs are deleted from the lock whenever a new one is made. If Tuya
  // could not delete one, say so clearly instead of hiding it.
  const warnIfOldPinsRemain = (result) => {
    if (result?.failed > 0 || result?.lookupFailed) {
      Alert.alert(
        'Older PIN may still work',
        'The new PIN is on the lock, but an older PIN could not be removed. Make sure the lock is awake and online, then use "Reset all PINs on this lock".'
      );
    } else if (result?.pending > 0) {
      Alert.alert(
        'Old PIN is being removed',
        'The lock has not confirmed the delete yet, so the OLD PIN may still open the door until it does.\n\n' +
          'Touch the keypad now so the lock wakes up and connects. SecurTap keeps checking and tells you if it is still there after an hour.'
      );
    }
  };

  const createPin = async () => {
    const now = Date.now();
    const result = await runPinAction(
      {
        action: 'pin_create',
        replaceOthers: true,
        label: pinLabel.trim() || 'Guest PIN',
        validFrom: new Date(now).toISOString(),
        validUntil: new Date(now + pinHours * 3600 * 1000).toISOString(),
      },
      'Unable to create PIN'
    );

    if (result?.pin) {
      setNewPin(result.pin);
      setPinLabel('');
      warnIfOldPinsRemain(result);
    }
  };

  const regeneratePin = (pinRow) => {
    Alert.alert(
      'Generate a new PIN?',
      `"${pinRow.label}" gets a new PIN with the same expiry. The old PIN is removed from the lock (other PINs stay).`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Generate',
          onPress: async () => {
            const result = await runPinAction(
              { action: 'pin_regenerate', passcodeId: pinRow.id },
              'Unable to regenerate PIN'
            );

            if (result?.pin) {
              setNewPin(result.pin);
              warnIfOldPinsRemain(result);
            }
          },
        },
      ]
    );
  };

  const revokePin = (pinRow) => {
    Alert.alert(
      'Revoke PIN?',
      'This deletes the PIN from the lock so it can no longer open the door. The lock must be online; touch the keypad first if it is asleep.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Revoke',
          style: 'destructive',
          onPress: async () => {
            const result = await runPinAction(
              { action: 'pin_revoke', passcodeId: pinRow.id },
              'Unable to revoke PIN'
            );
            if (!result) return;
            if (result.pending > 0) {
              warnIfOldPinsRemain(result);
            } else {
              Alert.alert('PIN removed', 'The lock confirmed it: this PIN no longer opens the door.');
            }
          },
        },
      ]
    );
  };

  const resetAllPins = () => {
    Alert.alert(
      'Reset all PINs?',
      'This clears every temporary PIN on this lock. Fingerprints, cards and the lock\'s own admin code are not affected.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset all',
          style: 'destructive',
          onPress: async () => {
            setNewPin('');
            const result = await runPinAction(
              { action: 'pin_reset_all' },
              'Unable to reset PINs'
            );

            if (!result) return;

            if (result.remaining > 0) {
              const phaseText = {
                1: 'waiting to be sent to the lock',
                2: 'active on the lock',
              };
              const details = (result.problems || [])
                .map((p) => {
                  const what = [p.name || `PIN ${p.id}`, phaseText[p.phase] || `phase ${p.phase}`]
                    .filter(Boolean)
                    .join(', ');
                  return `• ${what}${p.error ? `\n  Tuya: ${p.error}` : ''}`;
                })
                .join('\n');
              Alert.alert(
                'Some PINs are still on the lock',
                `${result.remaining} PIN(s) could not be deleted.${details ? `\n\n${details}` : ''}\n\n` +
                  'Touch the keypad so the lock wakes up, wait about 10 seconds, then press Reset all PINs again. ' +
                  'If it stays, delete it in the Smart Life / Tuya app (lock > Temporary passwords).'
              );
            } else if (result.pending > 0) {
              Alert.alert(
                'Deletion queued',
                `${result.pending} PIN(s) are waiting to be deleted by the lock. Touch the keypad so it wakes up and applies the change, then try an old PIN to confirm.`
              );
            } else if (result.verified === false) {
              Alert.alert(
                'Reset sent',
                'The reset was sent to the lock, but the app could not double-check the lock\'s PIN list. Try an old PIN on the keypad to confirm it no longer works.'
              );
            } else {
              Alert.alert(
                'All PINs deleted',
                'Tuya confirms no PINs remain on this lock.'
              );
            }
          },
        },
      ]
    );
  };

  const closeDetails = () => {
    setSelectedLock(null);
  };

  const removeLock = (lock) => Alert.alert('Remove lock from SECURTAP?', 'This removes the database record and associated PIN/NFC/fingerprint records according to your foreign-key rules. It does not unpair the lock from Tuya or erase credentials on the physical lock.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove record', style: 'destructive', onPress: async () => {
      const { error } = await api.from('smart_locks').delete().eq('id', lock.id);
      if (error) Alert.alert('Unable to remove lock', getErrorMessage(error));
      else { setSelectedLock(null); await loadLocks(); }
    } },
  ]);

  const getPropertyName = (property) =>
    property?.property_name ||
    property?.name ||
    'Unnamed Property';

  return (
    <SafeAreaView edges={['top']}
      style={[
        styles.container,
        { backgroundColor: colors.background },
      ]}
    >
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <PageTitle>LOCK</PageTitle>

        <Text
          style={[
            styles.subtitle,
            { color: colors.secondaryText },
          ]}
        >
          {APP_NAME} Lock Management
        </Text>

        <TouchableOpacity
          style={styles.addButton}
          onPress={async () => {
            const list = await loadProperties();
            // With a single property there is nothing to choose: pick it.
            if (!propertyId && list?.length === 1) {
              setPropertyId(list[0].id);
            }
            setShowAddLock(true);
          }}
        >
          <Ionicons
            name="add-circle-outline"
            size={21}
            color="#fff"
          />
          <Text style={styles.addButtonText}>
            Connect Tuya Smart Lock
          </Text>
        </TouchableOpacity>

        {loading ? (
          <ActivityIndicator
            size="large"
            color={colors.text}
            style={{ marginTop: 35 }}
          />
        ) : locks.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              { backgroundColor: colors.card },
            ]}
          >
            <Ionicons
              name="lock-closed-outline"
              size={48}
              color={colors.secondaryText}
            />

            <Text
              style={[
                styles.emptyTitle,
                { color: colors.text },
              ]}
            >
              No Connected Lock
            </Text>

            <Text
              style={[
                styles.emptyText,
                { color: colors.secondaryText },
              ]}
            >
              Add your Tuya smart lock using its device ID. Status updates automatically in the background.
            </Text>
          </View>
        ) : (
          locks.map((lock, lockIndex) => {
            const property = properties.find(
              (item) => item.id === lock.property_id
            );

            const displayedDeviceId =
              lock.device_id ||
              lock.tuya_device_id ||
              'No device ID';

            const st = statusInfo(lock);
            const bat = batteryInfo(lock.battery_level);
            const conn = connectionInfo(lock);

            return (
              <FadeInView key={lock.id} index={lockIndex}>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => openLockDetails(lock)}
                style={[
                  styles.lockCard,
                  { backgroundColor: colors.card },
                ]}
              >
                <View style={styles.lockTop}>
                  <View style={[styles.lockIcon, { backgroundColor: `${st.color}22` }]}>
                    <AnimatedLockIcon name={st.icon} size={26} color={st.color} state={lock.status} />
                  </View>

                  <View style={styles.lockInfo}>
                    <Text style={[styles.lockName, { color: colors.text }]}>
                      {lock.lock_name || 'Unnamed Lock'}
                    </Text>

                    <Text
                      style={[styles.lockDevice, { color: colors.secondaryText }]}
                      numberOfLines={1}
                    >
                      {property ? `${getPropertyName(property)} · ` : ''}
                      {displayedDeviceId}
                    </Text>

                    {lastOpenedText(lock.last_unlock) ? (
                      <Text style={[styles.lockDevice, { color: colors.secondaryText }]} numberOfLines={1}>
                        {lastOpenedText(lock.last_unlock)}
                      </Text>
                    ) : null}

                    <View style={styles.pillRow}>
                      <View style={[styles.pill, { backgroundColor: `${conn.color}1f` }]}>
                        <PulseDot color={conn.color} active={conn.state === 'online'} />
                        <Text style={[styles.pillText, { color: conn.color }]}>{conn.label}</Text>
                      </View>
                      <View style={[styles.pill, { backgroundColor: `${st.color}1f` }]}>
                        <Ionicons name={st.icon} size={14} color={st.color} />
                        <Text style={[styles.pillText, { color: st.color }]}>{st.label}</Text>
                      </View>
                      <View style={[styles.pill, { backgroundColor: `${bat.color}1f` }]}>
                        <Ionicons name={bat.icon} size={15} color={bat.color} />
                        <Text style={[styles.pillText, { color: bat.color }]}>{bat.label}</Text>
                      </View>
                    </View>
                    {conn.state === 'offline' ? (
                      <Text style={styles.offlineHint} numberOfLines={2}>
                        {connectionDetail(lock)}. PINs already on the lock still work; new PINs wait until it reconnects.
                      </Text>
                    ) : null}
                  </View>

                  <Ionicons name="chevron-forward" size={22} color={colors.secondaryText} />
                </View>

                <View style={styles.actionRow}>
                  <TouchableOpacity style={styles.primaryAction} onPress={() => openLockDetails(lock)}>
                    <Ionicons name="key-outline" size={17} color="#fff" />
                    <Text style={styles.primaryActionText}>Manage PINs</Text>
                  </TouchableOpacity>
                  {isOwner ? (
                    <TouchableOpacity style={[styles.secondaryAction, { borderColor: '#b42318' }]} onPress={() => removeLock(lock)}>
                      <Text style={[styles.secondaryActionText, { color: '#b42318' }]}>Remove</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </TouchableOpacity>
              </FadeInView>
            );
          })
        )}
      </ScrollView>

      <Modal visible={!!selectedLock} transparent animationType="slide" onRequestClose={closeDetails}>
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View style={[styles.modal, { backgroundColor: colors.background }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.modalTitle, { color: colors.text }]} numberOfLines={1}>
                  {selectedLock?.lock_name || 'Lock details'}
                </Text>
                <Text style={[styles.lockDevice, { color: colors.secondaryText }]} numberOfLines={1}>
                  {selectedLock?.device_id || selectedLock?.tuya_device_id || 'No device ID'}
                </Text>
              </View>
              <TouchableOpacity onPress={closeDetails} style={styles.closeButton}>
                <Ionicons name="close" size={26} color={colors.text} />
              </TouchableOpacity>
            </View>

            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              {/* Connection */}
              {selectedLock ? (() => {
                const conn = connectionInfo(selectedLock);
                return (
                  <View style={[styles.connBanner, { backgroundColor: `${conn.color}14`, borderColor: `${conn.color}55` }]}>
                    <Ionicons name={conn.icon} size={22} color={conn.color} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.connTitle, { color: conn.color }]}>Device {conn.label.toLowerCase()}</Text>
                      <Text style={[styles.connText, { color: colors.secondaryText }]}>{connectionDetail(selectedLock)}</Text>
                      {conn.state === 'offline' ? (
                        <Text style={[styles.connText, { color: colors.secondaryText, marginTop: 4 }]}>
                          Touch the keypad to wake it, and check the Wi-Fi router / gateway power. PINs already on the
                          lock keep working; new PINs and changes are sent when it reconnects.
                        </Text>
                      ) : null}
                    </View>
                  </View>
                );
              })() : null}

              {/* Status and battery */}
              {(() => {
                const st = statusInfo(selectedLock);
                const bat = batteryInfo(selectedLock?.battery_level);
                const refreshing = busyLockId === selectedLock?.id;
                return (
                  <View style={styles.tileRow}>
                    <View style={[styles.tile, { backgroundColor: colors.card }]}>
                      <AnimatedLockIcon name={st.icon} size={28} color={st.color} state={selectedLock?.status} />
                      <Text style={[styles.tileValue, { color: st.color }]}>{st.label}</Text>
                      <Text style={[styles.tileLabel, { color: colors.secondaryText }]}>Lock</Text>
                    </View>
                    <View style={[styles.tile, { backgroundColor: colors.card }]}>
                      <Ionicons name={bat.icon} size={28} color={bat.color} />
                      <Text style={[styles.tileValue, { color: bat.color }]}>{bat.label}</Text>
                      <Text style={[styles.tileLabel, { color: colors.secondaryText }]}>Battery</Text>
                    </View>
                    <TouchableOpacity
                      style={[styles.tile, { backgroundColor: colors.card }]}
                      onPress={() => refreshLock(selectedLock)}
                      disabled={refreshing}
                    >
                      {refreshing ? (
                        <ActivityIndicator color={colors.text} style={{ height: 28 }} />
                      ) : (
                        <Ionicons name="refresh" size={28} color={colors.text} />
                      )}
                      <Text style={[styles.tileValue, { color: colors.text }]}>Refresh</Text>
                      <Text style={[styles.tileLabel, { color: colors.secondaryText }]} numberOfLines={1}>
                        {selectedLock?.last_seen_at ? formatDateTime(selectedLock.last_seen_at) : 'Not checked'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
              })()}
              {lastOpenedText(selectedLock?.last_unlock) ? (
                <Text style={[styles.helpText, { color: colors.secondaryText, marginTop: 10, marginBottom: 0 }]}>
                  {lastOpenedText(selectedLock.last_unlock)}
                </Text>
              ) : null}
              {selectedLock?.battery_level != null && selectedLock.battery_level <= 20 ? (
                <Text style={styles.batteryWarning}>
                  Battery is low. Replace the lock batteries soon so guests are not locked out.
                </Text>
              ) : null}

              {/* What the lock reports, for troubleshooting (battery "--", wrong Locked/Unlocked) */}
              <TouchableOpacity
                onPress={() => setShowTech((v) => !v)}
                style={styles.techToggle}
                accessibilityRole="button"
              >
                <Ionicons name={showTech ? 'chevron-up' : 'code-slash-outline'} size={16} color={colors.secondaryText} />
                <Text style={[styles.techToggleText, { color: colors.secondaryText }]}>
                  {showTech ? 'Hide technical details' : 'Technical details (for troubleshooting)'}
                </Text>
              </TouchableOpacity>
              {showTech ? (
                <View style={[styles.techBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <Text selectable style={[styles.techText, { color: colors.text }]}>
                    {`Device ID: ${selectedLock?.device_id || selectedLock?.tuya_device_id || '-'}\n` +
                      `Online (Tuya): ${selectedLock?.online === true ? 'yes' : selectedLock?.online === false ? 'no' : 'not reported'}\n` +
                      `Shown state: ${selectedLock?.status || '-'}\n` +
                      `Battery: ${selectedLock?.battery_level ?? 'not reported'}\n\n` +
                      'Lock status codes:\n' +
                      ((selectedLock?.raw_status || []).length
                        ? selectedLock.raw_status.map((st) => `${st?.code} = ${JSON.stringify(st?.value)}`).join('\n')
                        : 'none yet. Tap Refresh above (touch the keypad first to wake the lock).')}
                  </Text>
                  <Text style={[styles.techHint, { color: colors.secondaryText }]}>
                    Take a screenshot of this to get help with the battery or Locked/Unlocked display.
                  </Text>
                </View>
              ) : null}

              {/* Current PIN, shown big */}
              {(() => {
                const current = activePins[0];
                const pin = newPin || current?.passcode;
                if (!pin) {
                  return (
                    <View style={[styles.pinHero, styles.pinHeroEmpty, { borderColor: colors.border }]}>
                      <Ionicons name="keypad-outline" size={34} color={colors.secondaryText} />
                      <Text style={[styles.pinEmptyText, { color: colors.secondaryText }]}>
                        No active PIN. Generate one below.
                      </Text>
                    </View>
                  );
                }
                const isCurrent = current?.passcode === pin;
                const until = isCurrent ? current?.valid_until : null;
                const offlinePin = isCurrent && current?.kind === 'offline';
                return (
                  <View style={styles.pinHero}>
                    <Text style={styles.pinHeroLabel}>
                      {newPin ? 'NEW PIN · SENT TO LOCK' : offlinePin ? 'OFFLINE PIN · WORKS WITHOUT INTERNET' : 'CURRENT PIN'}
                    </Text>
                    <PinDigits pin={pin} dark />
                    {isCurrent ? (
                      <Text style={styles.pinHeroMeta}>
                        {current.label} · {timeLeft(until)}
                        {until ? `\nUntil ${formatDateTime(until)}` : ''}
                        {offlinePin ? "\nMade while the lock had no internet. It works until the time above. To remove it early: Settings › Offline PINs." : ''}
                      </Text>
                    ) : null}
                    <View style={styles.pinHeroActions}>
                      <TouchableOpacity style={styles.pinHeroButton} onPress={() => sharePin(pin, until)}>
                        <Ionicons name="share-social-outline" size={18} color="#111" />
                        <Text style={styles.pinHeroButtonText}>Share</Text>
                      </TouchableOpacity>
                      {isCurrent && current?.tuya_password_id ? (
                        <TouchableOpacity style={styles.pinHeroButton} disabled={pinBusy} onPress={() => revokePin(current)}>
                          <Ionicons name="close-circle-outline" size={18} color="#b42318" />
                          <Text style={[styles.pinHeroButtonText, { color: '#b42318' }]}>Revoke</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  </View>
                );
              })()}

              {/* New PIN */}
              <Text style={[styles.sectionHeading, { color: colors.text }]}>Generate a new PIN</Text>
              <Text style={[styles.helpText, { color: colors.secondaryText }]}>
                A new PIN replaces the old one on the lock, so only the newest PIN works.
              </Text>
              <TextInput
                style={[styles.input, { backgroundColor: colors.input, color: colors.text, borderColor: colors.border }]}
                placeholder="Guest name or room (e.g. Maria - Room 2)"
                placeholderTextColor={colors.secondaryText}
                value={pinLabel}
                onChangeText={setPinLabel}
                editable={!pinBusy}
                maxLength={60}
              />
              <TouchableOpacity
                style={[styles.registerButton, pinBusy && styles.disabledButton]}
                onPress={() => {
                  Keyboard.dismiss();
                  createPin();
                }}
                disabled={pinBusy}
              >
                {pinBusy ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <View style={styles.buttonInner}>
                    <Ionicons name="key" size={19} color="#fff" />
                    <Text style={styles.registerButtonText}>Generate PIN and send to lock</Text>
                  </View>
                )}
              </TouchableOpacity>

              {/* Deleted PINs the lock has not dropped yet: they may still open the door */}
              {removingPins.length ? (
                <>
                  <Text style={[styles.sectionHeading, { color: '#b42318' }]}>Being removed from the lock</Text>
                  {removingPins.map((p) => (
                    <View key={p.id} style={[styles.pinRow, { backgroundColor: colors.card, borderColor: '#b4231855', borderWidth: 1 }]}>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.pinRowCode, { color: colors.secondaryText, textDecorationLine: 'line-through' }]}>
                          {p.passcode}
                        </Text>
                        <Text style={[styles.pinRowMeta, { color: '#b42318' }]}>
                          {p.label} · waiting for the lock to confirm. It may still open the door: touch the keypad to wake the lock.
                        </Text>
                      </View>
                      <Ionicons name="hourglass-outline" size={20} color="#b42318" />
                    </View>
                  ))}
                </>
              ) : null}

              {/* Other active PINs (normally none, since a new PIN replaces older ones) */}
              {activePins.length > 1 ? (
                <>
                  <Text style={[styles.sectionHeading, { color: colors.text }]}>Other active PINs</Text>
                  {activePins.slice(1).map((p) => (
                    <View key={p.id} style={[styles.pinRow, { backgroundColor: colors.card }]}>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.pinRowCode, { color: colors.text }]} numberOfLines={1} adjustsFontSizeToFit>{p.passcode}</Text>
                        <Text style={[styles.pinRowMeta, { color: colors.secondaryText }]}>
                          {p.label} · {timeLeft(p.valid_until)}
                          {p.kind === 'offline' ? " · offline PIN, can't be deleted early" : p.tuya_password_id ? '' : ' · not on lock'}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end', gap: 10 }}>
                        {p.tuya_password_id ? (
                          <TouchableOpacity disabled={pinBusy} onPress={() => regeneratePin(p)}>
                            <Text style={[styles.pinRowAction, { color: colors.text }]}>New PIN</Text>
                          </TouchableOpacity>
                        ) : null}
                        {p.kind !== 'offline' ? (
                          <TouchableOpacity disabled={pinBusy} onPress={() => revokePin(p)}>
                            <Text style={[styles.pinRowAction, { color: '#b42318' }]}>Revoke</Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                    </View>
                  ))}
                </>
              ) : null}

              <TouchableOpacity style={[styles.secondaryAction, { borderColor: '#b42318', marginTop: 20, flex: 0 }]} onPress={resetAllPins} disabled={pinBusy}>
                <Text style={[styles.secondaryActionText, { color: '#b42318' }]}>Reset all PINs on this lock</Text>
              </TouchableOpacity>

              <Text style={[styles.helpText, { color: colors.secondaryText, marginTop: 14 }]}>
                PINs expire on the lock automatically at their end time. Cards and fingerprints are added on the lock itself.
              </Text>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={showAddLock}
        transparent
        animationType="slide"
        onRequestClose={() => setShowAddLock(false)}
      >
        {/* Keeps the form above the keyboard (Android draws the keyboard over
            bottom sheets in edge-to-edge mode). */}
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View
            style={[
              styles.modal,
              { backgroundColor: colors.card },
            ]}
          >
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
            <View style={styles.modalHeader}>
              <Text
                style={[
                  styles.modalTitle,
                  { color: colors.text },
                ]}
              >
                Connect Tuya Lock
              </Text>

              <TouchableOpacity
                onPress={() => setShowAddLock(false)}
              >
                <Ionicons
                  name="close"
                  size={25}
                  color={colors.text}
                />
              </TouchableOpacity>
            </View>

            <Text style={[styles.label, { color: colors.text }]}>
              Lock Name
            </Text>

            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: colors.input,
                  color: colors.text,
                  borderColor: colors.border,
                },
              ]}
              placeholder="Front door lock"
              placeholderTextColor={colors.secondaryText}
              value={lockName}
              onChangeText={setLockName}
              editable={!saving}
            />

            <Text style={[styles.label, { color: colors.text }]}>
              Tuya Device ID
            </Text>

            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: colors.input,
                  color: colors.text,
                  borderColor: colors.border,
                },
              ]}
              placeholder="Device ID from Tuya IoT"
              placeholderTextColor={colors.secondaryText}
              value={deviceId}
              onChangeText={setDeviceId}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!saving}
            />

            <Text style={[styles.label, { color: colors.text }]}>
              Property
            </Text>

            {properties.length === 0 ? (
              <Text
                style={{
                  color: colors.secondaryText,
                  marginBottom: 15,
                }}
              >
                No properties yet. Add one in the Properties tab first,
                then come back to connect the lock.
              </Text>
            ) : (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.propertySelector}
              >
                {properties.map((property) => (
                  <TouchableOpacity
                    key={property.id}
                    style={[
                      styles.propertyChip,
                      propertyId === property.id &&
                        styles.selectedChip,
                    ]}
                    onPress={() => setPropertyId(property.id)}
                    disabled={saving}
                  >
                    <Text
                      style={[
                        styles.propertyChipText,
                        propertyId === property.id &&
                          styles.selectedChipText,
                      ]}
                    >
                      {getPropertyName(property)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}

            <TouchableOpacity
              style={[
                styles.registerButton,
                (saving || properties.length === 0) && styles.disabledButton,
              ]}
              onPress={() => {
                Keyboard.dismiss();
                registerLock();
              }}
              disabled={saving || properties.length === 0}
            >
              {saving ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.registerButtonText}>
                  Save and Connect
                </Text>
              )}
            </TouchableOpacity>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 20,
    paddingBottom: 110,
  },
  title: {
    fontSize: 30,
    fontWeight: '800',
  },
  subtitle: {
    fontSize: 15,
    marginTop: 4,
    marginBottom: 18,
  },
  addButton: {
    height: 50,
    borderRadius: 14,
    backgroundColor: '#111',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  addButtonText: {
    color: '#fff',
    fontWeight: '800',
    fontSize: 16,
    marginLeft: 7,
  },
  emptyCard: {
    borderRadius: 18,
    padding: 30,
    alignItems: 'center',
    marginTop: 15,
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: '800',
    marginTop: 12,
  },
  emptyText: {
    textAlign: 'center',
    fontSize: 15,
    lineHeight: 21,
    marginTop: 6,
  },
  lockCard: {
    borderRadius: 18,
    padding: 16,
    marginBottom: 12,
  },
  lockTop: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  lockIcon: {
    width: 54,
    height: 54,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockInfo: {
    flex: 1,
    marginLeft: 12,
  },
  lockName: {
    fontSize: 18,
    fontWeight: '800',
  },
  lockDevice: {
    fontSize: 13,
    marginTop: 4,
  },
  pillRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 8,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
  },
  pillText: {
    fontSize: 13,
    fontWeight: '700',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 14,
  },
  secondaryAction: {
    flex: 1,
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: '#111',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  secondaryActionText: {
    fontWeight: '700',
    fontSize: 15,
    color: '#111',
  },
  primaryAction: {
    flex: 1,
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: '#111',
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  primaryActionText: {
    fontWeight: '700',
    fontSize: 15,
    color: '#fff',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'flex-end',
  },
  modal: {
    borderTopLeftRadius: 25,
    borderTopRightRadius: 25,
    padding: 22,
    paddingBottom: 35,
    maxHeight: '90%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 18,
  },
  modalTitle: {
    fontSize: 23,
    fontWeight: '800',
  },
  closeButton: { padding: 4, marginLeft: 10 },
  sectionHeading: { fontSize: 18, fontWeight: '800', marginTop: 22, marginBottom: 6 },
  helpText: { fontSize: 14, lineHeight: 20, marginBottom: 10 },

  tileRow: { flexDirection: 'row', gap: 10 },
  techToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12, paddingVertical: 6 },
  techToggleText: { fontSize: 13, fontWeight: '600' },
  techBox: { borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 4 },
  techText: { fontSize: 12, lineHeight: 18, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  techHint: { fontSize: 12, marginTop: 8 },
  connDot: { width: 8, height: 8, borderRadius: 4 },
  offlineHint: { color: '#DC2626', fontSize: 12, lineHeight: 17, marginTop: 8, fontWeight: '600' },
  connBanner: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 14,
    borderRadius: 16, borderWidth: 1, marginBottom: 12,
  },
  connTitle: { fontSize: 16, fontWeight: '800' },
  connText: { fontSize: 13, lineHeight: 18, marginTop: 2 },
  tile: { flex: 1, borderRadius: 16, paddingVertical: 14, paddingHorizontal: 8, alignItems: 'center' },
  tileValue: { fontSize: 17, fontWeight: '800', marginTop: 6 },
  tileLabel: { fontSize: 12, marginTop: 2 },
  batteryWarning: { color: '#c62828', fontSize: 14, fontWeight: '600', marginTop: 10 },

  pinHero: {
    backgroundColor: '#111',
    borderRadius: 22,
    paddingVertical: 22,
    paddingHorizontal: 18,
    marginTop: 16,
    alignItems: 'center',
  },
  pinHeroEmpty: { backgroundColor: 'transparent', borderWidth: 1.5, borderStyle: 'dashed', paddingVertical: 26 },
  pinEmptyText: { fontSize: 15, marginTop: 8, textAlign: 'center' },
  pinHeroLabel: { color: '#9e9e9e', fontSize: 13, fontWeight: '800', letterSpacing: 1.5 },
  pinHeroValue: {
    color: '#fff',
    fontSize: 54,
    fontWeight: '900',
    letterSpacing: 2,
    marginTop: 8,
    fontVariant: ['tabular-nums'],
  },
  pinHeroMeta: { color: '#cfcfcf', fontSize: 14, textAlign: 'center', marginTop: 6, lineHeight: 20 },
  pinHeroActions: { flexDirection: 'row', gap: 8, marginTop: 16, flexWrap: 'wrap', justifyContent: 'center' },
  pinHeroButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#fff',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  pinHeroButtonText: { color: '#111', fontWeight: '800', fontSize: 14 },

  pinRow: { flexDirection: 'row', alignItems: 'center', padding: 14, borderRadius: 14, marginBottom: 8 },
  pinRowCode: { fontSize: 20, fontWeight: '800', letterSpacing: 2, fontVariant: ['tabular-nums'] },
  pinRowMeta: { fontSize: 13, marginTop: 2 },
  pinRowAction: { fontSize: 15, fontWeight: '800' },
  buttonInner: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  label: {
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 7,
  },
  input: {
    height: 52,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    marginBottom: 15,
    fontSize: 16,
  },
  propertySelector: {
    marginBottom: 15,
    maxHeight: 52,
  },
  propertyChip: {
    paddingHorizontal: 15,
    paddingVertical: 10,
    backgroundColor: '#e8e8e8',
    borderRadius: 20,
    marginRight: 8,
  },
  selectedChip: {
    backgroundColor: '#111',
  },
  propertyChipText: {
    color: '#333',
    fontWeight: '700',
    fontSize: 14,
  },
  selectedChipText: {
    color: '#fff',
  },
  registerButton: {
    height: 52,
    borderRadius: 13,
    backgroundColor: '#111',
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabledButton: {
    opacity: 0.6,
  },
  registerButtonText: {
    color: '#fff',
    fontWeight: '800',
    fontSize: 16,
  },
});
