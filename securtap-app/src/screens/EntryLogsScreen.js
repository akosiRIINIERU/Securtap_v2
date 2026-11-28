import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  LayoutAnimation,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  UIManager,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api, getErrorMessage } from '../lib/api';
import { useTheme } from '../context/ThemeContext';
import { useRole } from '../lib/useRole';
import { BackButton, PageTitle } from '../components/PageTitle';
import { FadeInView } from '../components/Motion';
import { useLiveLockStatus } from '../lib/useLiveLockStatus';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const TYPES = [
  { key: 'all', label: 'All' },
  { key: 'unlock', label: 'Unlocks' },
  { key: 'denied', label: 'Denied' },
  { key: 'alert', label: 'Alerts' },
];

const PERIODS = [
  { key: 'today', label: 'Today', days: 0 },
  { key: '7d', label: '7 days', days: 7 },
  { key: '30d', label: '30 days', days: 30 },
  { key: 'all', label: 'All time', days: null },
];

// How the door was opened (Tuya unlock codes).
const METHODS = [
  [/password|pin|temporary|dynamic|offline_pwd/, 'PIN', 'keypad-outline'],
  [/finger/, 'fingerprint', 'finger-print-outline'],
  [/card|nfc|rfid|ic\b/, 'NFC card', 'card-outline'],
  [/face/, 'face', 'happy-outline'],
  [/app|remote|ble|bluetooth|phone/, 'the app / remote', 'phone-portrait-outline'],
  [/key|mechanical/, 'mechanical key', 'key-outline'],
  [/hand|palm|vein/, 'palm / vein', 'hand-left-outline'],
];

// What an alarm means (same names the server uses for notifications).
const ALARMS = [
  [/wrong_password|wrong_pass|wrong_pwd|pwd_error|password_error|wrong_code|wrong_pin/, 'Wrong PIN alarm', 'keypad-outline', 'denied'],
  [/wrong_finger|finger_error|wrong_fp/, 'Wrong fingerprint alarm', 'finger-print-outline', 'denied'],
  [/wrong_card|card_error|wrong_nfc|nfc_error|wrong_rfid|wrong_ic|wrong_tag/, 'Wrong NFC / card alarm', 'card-outline', 'denied'],
  [/wrong_face|face_error/, 'Wrong face alarm', 'happy-outline', 'denied'],
  [/hijack|duress/, 'Duress code used', 'alert-circle-outline', 'alert'],
  [/tamper|pry|shock|destroy/, 'Tamper alert', 'hand-left-outline', 'alert'],
  [/doorbell/, 'Doorbell pressed', 'notifications-outline', 'info'],
  [/unclosed|not_closed|door_open/, 'Door left open', 'exit-outline', 'alert'],
  [/low_battery|battery|power_off/, 'Low battery', 'battery-dead-outline', 'alert'],
  [/key_in|mechanical/, 'Mechanical key used', 'key-outline', 'alert'],
  [/wrong|fail/, 'Failed unlock attempt', 'close-circle-outline', 'denied'],
];

function rawText(raw) {
  try {
    return JSON.stringify(raw || {}).toLowerCase();
  } catch {
    return '';
  }
}

// Turns an entry_logs row into what the screen shows.
function describe(item) {
  const method = String(item.access_method || '').toLowerCase();
  const result = String(item.result || '').toLowerCase();
  const isUnlock = item.event_type === 'unlock' && !['failed', 'denied'].includes(result);

  if (isUnlock) {
    const m = METHODS.find(([re]) => re.test(method));
    return {
      kind: 'unlock',
      title: m ? `Unlocked with ${m[1]}` : 'Door unlocked',
      icon: m ? m[2] : 'lock-open-outline',
    };
  }
  const text = `${method} ${rawText(item.raw_event)}`;
  const a = ALARMS.find(([re]) => re.test(text));
  const kind = result === 'failed' || result === 'denied' ? 'denied' : a ? a[3] : 'alert';
  return {
    kind: kind === 'info' ? 'alert' : kind,
    tone: kind,
    title: a ? a[1] : 'Lock alert',
    icon: a ? a[2] : 'warning-outline',
  };
}

function dayKey(date) {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayTitle(date) {
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(date) === dayKey(today)) return 'Today';
  if (dayKey(date) === dayKey(yesterday)) return 'Yesterday';
  return date.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
}

function timeText(date) {
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

export default function EntryLogsScreen({ navigation }) {
  const { colors } = useTheme();
  const { isOwner } = useRole(); // only owners may delete entry logs
  const s = useMemo(() => styles(colors), [colors]);

  const [logs, setLogs] = useState([]);
  const [locks, setLocks] = useState({});
  const [lockRows, setLockRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [type, setType] = useState('all');
  const [period, setPeriod] = useState('7d');
  const [lockFilter, setLockFilter] = useState('all');
  const [openId, setOpenId] = useState(null);

  const load = useCallback(async () => {
    try {
      const [logRes, lockRes] = await Promise.all([
        api
          .from('entry_logs')
          .select('id, guest_name, event_type, access_method, result, event_time, lock_device_id, raw_event')
          .order('event_time', { ascending: false })
          .limit(400),
        api.from('smart_locks').select('id, lock_name, device_id, tuya_device_id'),
      ]);
      if (logRes.error) throw logRes.error;
      setLogs(logRes.data || []);
      setLocks(Object.fromEntries((lockRes.data || []).map((l) => [l.id, l.lock_name || 'Lock'])));
      setLockRows(lockRes.data || []);
      setError('');
    } catch (err) {
      setError(getErrorMessage(err) || 'Unable to load entry logs.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
    const channel = api
      .channel('entry-logs-screen')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'entry_logs' }, () => load())
      .subscribe();
    return () => api.removeChannel(channel);
  }, [load]);

  // While this screen is open, ask the server to check the locks every few seconds
  // (like Home does), so a door you just opened shows up here within seconds. New
  // rows then arrive through the entry_logs change check above.
  useLiveLockStatus(lockRows, () => {});

  // Rows with their display info, inside the chosen period.
  const rows = useMemo(() => {
    const p = PERIODS.find((x) => x.key === period);
    let from = null;
    if (p.days === 0) {
      from = new Date();
      from.setHours(0, 0, 0, 0);
    } else if (p.days) {
      from = new Date(Date.now() - p.days * 86400000);
    }
    return logs
      .map((item) => ({ ...item, date: new Date(item.event_time), info: describe(item) }))
      .filter((r) => !Number.isNaN(r.date.getTime()) && (!from || r.date >= from));
  }, [logs, period]);

  const counts = useMemo(() => {
    const c = { unlock: 0, denied: 0, alert: 0 };
    rows.forEach((r) => {
      c[r.info.kind] = (c[r.info.kind] || 0) + 1;
    });
    return c;
  }, [rows]);

  const sections = useMemo(() => {
    const term = search.trim().toLowerCase();
    const shown = rows.filter((r) => {
      if (type !== 'all' && r.info.kind !== type) return false;
      if (lockFilter !== 'all' && r.lock_device_id !== lockFilter) return false;
      if (!term) return true;
      return [r.info.title, r.guest_name, locks[r.lock_device_id], r.access_method]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(term));
    });
    const groups = [];
    let current = null;
    shown.forEach((r) => {
      const key = dayKey(r.date);
      if (!current || current.key !== key) {
        current = { key, title: dayTitle(r.date), data: [] };
        groups.push(current);
      }
      current.data.push(r);
    });
    return groups;
  }, [rows, type, lockFilter, search, locks]);

  const lockList = Object.entries(locks);
  const tone = (kind) =>
    kind === 'unlock'
      ? { fg: colors.success, bg: colors.successSoft }
      : kind === 'denied'
        ? { fg: colors.danger, bg: colors.dangerSoft }
        : kind === 'info'
          ? { fg: colors.info, bg: colors.infoSoft }
          : { fg: colors.warning, bg: colors.warningSoft };

  // Delete: hidden at once, removed from the server for good a day later.
  const removeEntries = async (ids, all = false) => {
    const { data, error } = await api.post('/api/entry-logs/delete/', all ? { all: true } : { ids });
    if (error) {
      Alert.alert('Could not delete', getErrorMessage(error));
      return;
    }
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    const gone = new Set(ids);
    setLogs((current) => (all ? [] : current.filter((l) => !gone.has(l.id))));
    setOpenId(null);
    return data?.deleted;
  };

  const deleteOne = (item) =>
    Alert.alert('Delete this entry?', `${item.info.title} · ${timeText(item.date)}`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => removeEntries([item.id]) },
    ]);

  const shownIds = sections.flatMap((sec) => sec.data.map((r) => r.id));
  const filtered = search.trim() || type !== 'all' || lockFilter !== 'all' || period !== 'all';

  const clearShown = () => {
    if (!shownIds.length) return;
    Alert.alert(
      filtered ? `Delete ${shownIds.length} shown entr${shownIds.length === 1 ? 'y' : 'ies'}?` : 'Delete all entry logs?',
      filtered
        ? 'Only the entries matching the current filters are deleted.'
        : 'Every entry log is deleted. New door events will still be recorded.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => removeEntries(shownIds, !filtered) },
      ]
    );
  };

  const toggle = (id) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setOpenId((cur) => (cur === id ? null : id));
  };

  const renderItem = ({ item, index, section }) => {
    const t = tone(item.info.tone || item.info.kind);
    const lockName = locks[item.lock_device_id] || 'Lock';
    const open = openId === item.id;
    const last = index === section.data.length - 1;
    return (
      <FadeInView index={index} distance={8}>
      <Pressable
        onPress={() => toggle(item.id)}
        style={[s.item, index === 0 && s.itemFirst, last && s.itemLast, !last && s.itemBorder]}
        accessibilityRole="button"
        accessibilityLabel={`${item.info.title}, ${lockName}, ${timeText(item.date)}`}
      >
        <View style={s.itemRow}>
          <View style={[s.icon, { backgroundColor: t.bg }]}>
            <Ionicons name={item.info.icon} size={20} color={t.fg} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.itemTitle} numberOfLines={1}>{item.info.title}</Text>
            <Text style={s.itemSub} numberOfLines={1}>
              {lockName}
              {item.guest_name ? ` · ${item.guest_name}` : ''}
            </Text>
          </View>
          <Text style={s.time}>{timeText(item.date)}</Text>
        </View>
        {open ? (
          <View style={s.details}>
            <Detail s={s} label="Date" value={item.date.toLocaleString('en-US', {
              weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
              hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true,
            })} />
            <Detail s={s} label="Door" value={lockName} />
            {item.guest_name ? <Detail s={s} label="User" value={item.guest_name} /> : null}
            <Detail s={s} label="Result" value={
              item.info.kind === 'unlock' ? 'Access granted' : item.info.kind === 'denied' ? 'Access denied' : 'Alert'
            } valueColor={t.fg} />
            {item.access_method ? (
              <Detail s={s} label="Lock code" value={String(item.access_method).replace(/_/g, ' ')} />
            ) : null}
            {isOwner ? (
              <TouchableOpacity style={s.deleteRow} onPress={() => deleteOne(item)} accessibilityRole="button">
                <Ionicons name="trash-outline" size={16} color={colors.danger} />
                <Text style={s.deleteRowText}>Delete entry</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
      </Pressable>
      </FadeInView>
    );
  };

  return (
    <SafeAreaView edges={['top']} style={s.screen}>
      <SectionList
        sections={loading || error ? [] : sections}
        keyExtractor={(item) => String(item.id)}
        renderItem={renderItem}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={s.list}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={colors.text} />
        }
        renderSectionHeader={({ section }) => (
          <View style={s.sectionHeader}>
            <Text style={s.sectionTitle}>{section.title}</Text>
            <Text style={s.sectionCount}>{section.data.length}</Text>
          </View>
        )}
        ListHeaderComponent={
          <View>
            <View style={s.titleRow}>
              {navigation?.canGoBack?.() ? <BackButton onPress={() => navigation.goBack()} /> : null}
              <PageTitle style={{ flex: 1 }}>ENTRY LOGS</PageTitle>
              {shownIds.length && isOwner ? (
                <TouchableOpacity style={s.clearBtn} onPress={clearShown} accessibilityLabel="Delete shown entries">
                  <Ionicons name="trash-outline" size={16} color={colors.danger} />
                  <Text style={s.clearText}>{filtered ? 'Delete shown' : 'Clear all'}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
            <Text style={s.subtitle}>Every door event from your locks</Text>

            <View style={s.stats}>
              {[
                { key: 'unlock', label: 'Unlocks', icon: 'lock-open-outline' },
                { key: 'denied', label: 'Denied', icon: 'close-circle-outline' },
                { key: 'alert', label: 'Alerts', icon: 'warning-outline' },
              ].map((st) => {
                const t = tone(st.key);
                const active = type === st.key;
                return (
                  <TouchableOpacity
                    key={st.key}
                    style={[s.stat, active && { borderColor: t.fg }]}
                    onPress={() => setType(active ? 'all' : st.key)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <View style={[s.statIcon, { backgroundColor: t.bg }]}>
                      <Ionicons name={st.icon} size={18} color={t.fg} />
                    </View>
                    <Text style={s.statValue}>{counts[st.key] || 0}</Text>
                    <Text style={s.statLabel}>{st.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={s.search}>
              <Ionicons name="search" size={18} color={colors.muted} />
              <TextInput
                style={s.searchInput}
                placeholder="Search door, person or event"
                placeholderTextColor={colors.muted}
                value={search}
                onChangeText={setSearch}
                autoCapitalize="none"
                returnKeyType="search"
              />
              {search ? (
                <TouchableOpacity onPress={() => setSearch('')} accessibilityLabel="Clear search">
                  <Ionicons name="close-circle" size={18} color={colors.muted} />
                </TouchableOpacity>
              ) : null}
            </View>

            <Chips s={s} items={PERIODS} value={period} onChange={setPeriod} />
            <Chips s={s} items={TYPES} value={type} onChange={setType} />
            {lockList.length > 1 ? (
              <Chips
                s={s}
                items={[{ key: 'all', label: 'All doors' }, ...lockList.map(([id, name]) => ({ key: id, label: name }))]}
                value={lockFilter}
                onChange={setLockFilter}
              />
            ) : null}
          </View>
        }
        ListEmptyComponent={
          loading ? (
            <View style={s.state}>
              <ActivityIndicator size="large" color={colors.text} />
              <Text style={s.stateText}>Loading entry logs…</Text>
            </View>
          ) : error ? (
            <View style={s.state}>
              <Ionicons name="cloud-offline-outline" size={44} color={colors.danger} />
              <Text style={s.stateTitle}>Could not load logs</Text>
              <Text style={s.stateText}>{error}</Text>
              <TouchableOpacity style={s.retry} onPress={() => { setLoading(true); load(); }}>
                <Text style={s.retryText}>Try again</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={s.state}>
              <Ionicons name="document-text-outline" size={44} color={colors.muted} />
              <Text style={s.stateTitle}>No entries</Text>
              <Text style={s.stateText}>
                {search || type !== 'all' || lockFilter !== 'all'
                  ? 'Nothing matches these filters.'
                  : period === 'all'
                    ? 'Door events appear here as soon as your locks report them.'
                    : 'No door events in this period. Try a longer period.'}
              </Text>
            </View>
          )
        }
      />
    </SafeAreaView>
  );
}

function Chips({ s, items, value, onChange }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips}>
      {items.map((it) => {
        const active = value === it.key;
        return (
          <TouchableOpacity
            key={it.key}
            style={[s.chip, active && s.chipActive]}
            onPress={() => onChange(it.key)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Text style={[s.chipText, active && s.chipTextActive]} numberOfLines={1}>{it.label}</Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

function Detail({ s, label, value, valueColor }) {
  return (
    <View style={s.detailRow}>
      <Text style={s.detailLabel}>{label}</Text>
      <Text style={[s.detailValue, valueColor && { color: valueColor }]}>{value}</Text>
    </View>
  );
}

const styles = (c) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    list: { padding: 16, paddingTop: 20, paddingBottom: 110 },
    title: { fontSize: 30, fontWeight: '800', color: c.text, marginTop: 4 },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    clearBtn: {
      flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, height: 36,
      borderRadius: 18, borderWidth: 1, borderColor: c.danger, backgroundColor: c.dangerSoft, marginTop: 4,
    },
    clearText: { fontSize: 14, fontWeight: '700', color: c.danger },
    deleteRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6, alignSelf: 'flex-start', paddingVertical: 6 },
    deleteRowText: { fontSize: 14, fontWeight: '700', color: c.danger },
    subtitle: { fontSize: 15, color: c.secondaryText, marginTop: 4, marginBottom: 16 },

    stats: { flexDirection: 'row', gap: 10, marginBottom: 14 },
    stat: {
      flex: 1, backgroundColor: c.card, borderRadius: 16, padding: 12,
      borderWidth: 1.5, borderColor: c.border,
    },
    statIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
    statValue: { fontSize: 24, fontWeight: '800', color: c.text },
    statLabel: { fontSize: 13, color: c.secondaryText, marginTop: 1 },

    search: {
      flexDirection: 'row', alignItems: 'center', gap: 8, height: 48, borderRadius: 14,
      paddingHorizontal: 14, backgroundColor: c.card, borderWidth: 1, borderColor: c.border, marginBottom: 10,
    },
    searchInput: { flex: 1, fontSize: 16, color: c.text, paddingVertical: 0 },

    chips: { gap: 8, paddingBottom: 8 },
    chip: {
      paddingHorizontal: 14, height: 36, borderRadius: 18, justifyContent: 'center',
      backgroundColor: c.card, borderWidth: 1, borderColor: c.border, maxWidth: 180,
    },
    chipActive: { backgroundColor: c.primary, borderColor: c.primary },
    chipText: { fontSize: 14, fontWeight: '700', color: c.secondaryText },
    chipTextActive: { color: c.onPrimary },

    sectionHeader: { flexDirection: 'row', alignItems: 'center', marginTop: 18, marginBottom: 8, paddingHorizontal: 4 },
    sectionTitle: { flex: 1, fontSize: 15, fontWeight: '800', color: c.text },
    sectionCount: { fontSize: 13, color: c.secondaryText, fontWeight: '700' },

    item: { backgroundColor: c.card, paddingHorizontal: 14, paddingVertical: 12, borderLeftWidth: 1, borderRightWidth: 1, borderColor: c.border },
    itemFirst: { borderTopWidth: 1, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
    itemLast: { borderBottomWidth: 1, borderBottomLeftRadius: 16, borderBottomRightRadius: 16 },
    itemBorder: { borderBottomWidth: 1, borderBottomColor: c.border },
    itemRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
    itemTitle: { fontSize: 16, fontWeight: '700', color: c.text },
    itemSub: { fontSize: 14, color: c.secondaryText, marginTop: 2 },
    time: { fontSize: 14, fontWeight: '600', color: c.secondaryText },

    details: { marginTop: 12, marginLeft: 52, paddingTop: 10, borderTopWidth: 1, borderTopColor: c.border, gap: 6 },
    detailRow: { flexDirection: 'row', gap: 10 },
    detailLabel: { width: 72, fontSize: 13, color: c.secondaryText },
    detailValue: { flex: 1, fontSize: 13, fontWeight: '600', color: c.text, textTransform: 'none' },

    state: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24 },
    stateTitle: { fontSize: 17, fontWeight: '800', color: c.text, marginTop: 12 },
    stateText: { fontSize: 14, color: c.secondaryText, textAlign: 'center', marginTop: 6, lineHeight: 20 },
    retry: { marginTop: 16, backgroundColor: c.primary, paddingHorizontal: 22, height: 44, borderRadius: 12, justifyContent: 'center' },
    retryText: { color: c.onPrimary, fontWeight: '800' },
  });
