import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { api, getErrorMessage } from '../lib/api';
import { useTheme } from '../context/ThemeContext';
import { useRole } from '../lib/useRole';
import { PageTitleRow } from '../components/PageTitle';
import { FadeInView } from '../components/Motion';

// Matches the categories in the complaints Google Form (server keys).
const CATEGORY = {
  noise: { label: 'Noise', icon: 'volume-high' },
  cleanliness: { label: 'Cleanliness', icon: 'sparkles' },
  maintenance: { label: 'Maintenance or repair', icon: 'construct' },
  access: { label: 'Door lock or access', icon: 'lock-closed' },
  utilities: { label: 'Wi-Fi or utilities', icon: 'wifi' },
  safety: { label: 'Safety or security', icon: 'shield-checkmark' },
  staff: { label: 'Staff or service', icon: 'people' },
  other: { label: 'Other', icon: 'chatbubble-ellipses' },
};

const URGENCY = {
  high: { label: 'High', color: '#c62828' },
  medium: { label: 'Medium', color: '#b26a00' },
  low: { label: 'Low', color: '#5f6b7a' },
};

const STATUS = {
  open: { label: 'Open', color: '#c62828' },
  in_progress: { label: 'In progress', color: '#1565c0' },
  resolved: { label: 'Resolved', color: '#2e7d32' },
};

const FILTERS = [
  { key: 'active', label: 'Open' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'all', label: 'All' },
];

function formatWhen(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const date = d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${date} · ${time}`;
}

// Full-page screen (Settings > Complaints).
export default function ComplaintsScreen({ navigation }) {
  const { colors } = useTheme();

  return (
    <SafeAreaView edges={['top']} style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <PageTitleRow
            title="COMPLAINTS"
            onBack={navigation?.canGoBack?.() ? () => navigation.goBack() : undefined}
          />
        </View>
      </View>
      <ComplaintsList />
    </SafeAreaView>
  );
}

// Filters, complaint cards and the details sheet. Also used as a tab in the Guests screen.
export function ComplaintsList({ horizontalPadding = 18 }) {
  const { colors } = useTheme();
  // Used here (also as the Complaints tab on the Guests screen): only owners may delete complaints.
  const { isOwner } = useRole();
  const [complaints, setComplaints] = useState([]);
  const [properties, setProperties] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState('active');
  const [selected, setSelected] = useState(null);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async ({ silent = false } = {}) => {
    const [complaintsResult, propertiesResult] = await Promise.all([
      api.from('complaints').select('*').order('created_at', { ascending: false }).limit(500),
      api.from('properties').select('id, name, property_name'),
    ]);
    if (complaintsResult.error) {
      if (!silent) Alert.alert('Could not load complaints', getErrorMessage(complaintsResult.error));
    } else {
      setComplaints(complaintsResult.data || []);
    }
    if (!propertiesResult.error) setProperties(propertiesResult.data || []);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    load();
    const channel = api
      .channel('complaints-screen')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'complaints' }, () => load({ silent: true }))
      .subscribe();
    return () => api.removeChannel(channel);
  }, [load]);

  const counts = useMemo(() => {
    const active = complaints.filter((c) => c.status !== 'resolved').length;
    return { active, resolved: complaints.length - active, all: complaints.length };
  }, [complaints]);

  const shown = useMemo(() => {
    if (filter === 'active') return complaints.filter((c) => c.status !== 'resolved');
    if (filter === 'resolved') return complaints.filter((c) => c.status === 'resolved');
    return complaints;
  }, [complaints, filter]);

  const propertyName = (id) => {
    const p = properties.find((item) => item.id === id);
    return p?.name || p?.property_name || 'Property';
  };

  const open = (complaint) => {
    setSelected(complaint);
    setNotes(complaint.admin_notes || '');
  };

  const update = async (changes, doneMessage) => {
    if (!selected) return;
    setSaving(true);
    const { data, error } = await api
      .from('complaints')
      .update(changes)
      .eq('id', selected.id)
      .select()
      .single();
    setSaving(false);
    if (error) {
      Alert.alert('Could not update', getErrorMessage(error));
      return;
    }
    setComplaints((current) => current.map((c) => (c.id === data.id ? data : c)));
    setSelected(data);
    if (doneMessage) Alert.alert(doneMessage);
  };

  const setStatus = (status) =>
    update(
      {
        status,
        admin_notes: notes.trim() || null,
        resolved_at: status === 'resolved' ? new Date().toISOString() : null,
      },
      status === 'resolved' ? 'Marked as resolved' : null
    );

  // Deletes complaints only (never guests), 50 at a time.
  const deleteComplaints = async (ids) => {
    for (let i = 0; i < ids.length; i += 50) {
      const { error } = await api.from('complaints').delete().in('id', ids.slice(i, i + 50));
      if (error) return error;
    }
    setComplaints((current) => current.filter((c) => !ids.includes(c.id)));
    return null;
  };

  const deleteOne = () => {
    if (!selected) return;
    Alert.alert('Delete this complaint?', 'It is removed permanently. The guest record is not affected.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setSaving(true);
          const error = await deleteComplaints([selected.id]);
          setSaving(false);
          if (error) {
            Alert.alert('Could not delete', getErrorMessage(error));
            return;
          }
          setSelected(null);
        },
      },
    ]);
  };

  const clearList = () => {
    const ids = shown.map((c) => c.id);
    if (!ids.length) return;
    const which = filter === 'active' ? 'open' : filter === 'resolved' ? 'resolved' : '';
    Alert.alert(
      `Clear ${ids.length} ${which} complaint${ids.length === 1 ? '' : 's'}?`.replace('  ', ' '),
      'They are deleted permanently. Guests and their records are not affected.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: async () => {
            const error = await deleteComplaints(ids);
            if (error) Alert.alert('Could not clear', getErrorMessage(error));
          },
        },
      ]
    );
  };

  const contact = (url) =>
    Linking.openURL(url).catch(() => Alert.alert('Could not open', 'No app on this phone can open that link.'));

  const renderItem = ({ item, index }) => {
    const cat = CATEGORY[item.category] || CATEGORY.other;
    const urg = URGENCY[item.urgency] || URGENCY.medium;
    const st = STATUS[item.status] || STATUS.open;
    return (
      <FadeInView index={index}>
      <TouchableOpacity
        activeOpacity={0.85}
        onPress={() => open(item)}
        style={[styles.card, { backgroundColor: colors.card }]}
      >
        <View style={styles.cardTop}>
          <View style={[styles.catIcon, { backgroundColor: `${urg.color}1f` }]}>
            <Ionicons name={cat.icon} size={22} color={urg.color} />
          </View>
          <View style={{ flex: 1, marginLeft: 12 }}>
            <Text style={[styles.cardTitle, { color: colors.text }]} numberOfLines={1}>
              {cat.label}
            </Text>
            <Text style={[styles.cardMeta, { color: colors.secondaryText }]} numberOfLines={1}>
              {item.full_name}
              {item.room ? ` · Room ${item.room}` : ''} · {propertyName(item.property_id)}
            </Text>
          </View>
          <View style={[styles.pill, { backgroundColor: `${st.color}1f` }]}>
            <Text style={[styles.pillText, { color: st.color }]}>{st.label}</Text>
          </View>
        </View>

        <Text style={[styles.cardBody, { color: colors.text }]} numberOfLines={2}>
          {item.description}
        </Text>

        <View style={styles.cardBottom}>
          <View style={[styles.pill, { backgroundColor: `${urg.color}1f` }]}>
            <Ionicons name="flag" size={12} color={urg.color} />
            <Text style={[styles.pillText, { color: urg.color }]}>{urg.label}</Text>
          </View>
          <Text style={[styles.cardTime, { color: colors.secondaryText }]}>{formatWhen(item.created_at)}</Text>
        </View>
      </TouchableOpacity>
      </FadeInView>
    );
  };

  const detail = selected
    ? {
        cat: CATEGORY[selected.category] || CATEGORY.other,
        urg: URGENCY[selected.urgency] || URGENCY.medium,
        st: STATUS[selected.status] || STATUS.open,
      }
    : null;

  return (
    <View style={{ flex: 1 }}>
      <View style={[styles.filters, { paddingHorizontal: horizontalPadding }]}>
        {FILTERS.map((f) => (
          <TouchableOpacity
            key={f.key}
            onPress={() => setFilter(f.key)}
            style={[styles.filterChip, filter === f.key && styles.filterChipActive]}
          >
            <Text style={[styles.filterText, filter === f.key && styles.filterTextActive]}>
              {f.label} ({counts[f.key]})
            </Text>
          </TouchableOpacity>
        ))}
        {shown.length > 0 && isOwner ? (
          <TouchableOpacity onPress={clearList} style={styles.clearChip} accessibilityLabel="Clear complaints list">
            <Ionicons name="trash-outline" size={15} color="#b42318" />
            <Text style={styles.clearText}>Clear</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {loading ? (
        <ActivityIndicator size="large" color={colors.text} style={{ marginTop: 40 }} />
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={{ padding: horizontalPadding, paddingTop: 6, paddingBottom: 110 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                load();
              }}
            />
          }
          ListEmptyComponent={
            <View style={[styles.empty, { backgroundColor: colors.card }]}>
              <Ionicons name="happy-outline" size={44} color={colors.secondaryText} />
              <Text style={[styles.emptyText, { color: colors.secondaryText }]}>
                {filter === 'active' ? 'No open complaints.' : 'No complaints here.'}
              </Text>
            </View>
          }
        />
      )}

      <Modal visible={!!selected} transparent animationType="slide" onRequestClose={() => setSelected(null)}>
        <KeyboardAvoidingView
          style={styles.overlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View style={[styles.sheet, { backgroundColor: colors.background }]}>
            {selected && detail ? (
              <>
                <View style={styles.sheetHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.sheetTitle, { color: colors.text }]}>{detail.cat.label}</Text>
                    <Text style={[styles.cardMeta, { color: colors.secondaryText }]}>{selected.reference}</Text>
                  </View>
                  <TouchableOpacity onPress={() => setSelected(null)} style={{ padding: 4 }}>
                    <Ionicons name="close" size={26} color={colors.text} />
                  </TouchableOpacity>
                </View>

                <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                  <View style={styles.pillRow}>
                    <View style={[styles.pill, { backgroundColor: `${detail.st.color}1f` }]}>
                      <Text style={[styles.pillText, { color: detail.st.color }]}>{detail.st.label}</Text>
                    </View>
                    <View style={[styles.pill, { backgroundColor: `${detail.urg.color}1f` }]}>
                      <Ionicons name="flag" size={12} color={detail.urg.color} />
                      <Text style={[styles.pillText, { color: detail.urg.color }]}>{detail.urg.label} urgency</Text>
                    </View>
                  </View>

                  <View style={[styles.box, { backgroundColor: colors.card }]}>
                    <Text style={[styles.description, { color: colors.text }]}>{selected.description}</Text>
                  </View>

                  <View style={[styles.box, { backgroundColor: colors.card }]}>
                    <Row label="Guest" value={selected.full_name} colors={colors} />
                    <Row label="Room" value={selected.room} colors={colors} />
                    <Row label="Property" value={propertyName(selected.property_id)} colors={colors} />
                    <Row label="Booking ref." value={selected.booking_reference} colors={colors} />
                    <Row
                      label="Happened"
                      value={selected.incident_date ? new Date(selected.incident_date).toLocaleDateString() : null}
                      colors={colors}
                    />
                    <Row label="Received" value={formatWhen(selected.created_at)} colors={colors} />
                    {selected.resolved_at ? (
                      <Row label="Resolved" value={formatWhen(selected.resolved_at)} colors={colors} />
                    ) : null}
                  </View>

                  <View style={styles.contactRow}>
                    {selected.phone ? (
                      <TouchableOpacity style={styles.contactButton} onPress={() => contact(`tel:${selected.phone}`)}>
                        <Ionicons name="call" size={18} color="#fff" />
                        <Text style={styles.contactText}>Call</Text>
                      </TouchableOpacity>
                    ) : null}
                    {selected.phone ? (
                      <TouchableOpacity style={styles.contactButton} onPress={() => contact(`sms:${selected.phone}`)}>
                        <Ionicons name="chatbubble" size={18} color="#fff" />
                        <Text style={styles.contactText}>Text</Text>
                      </TouchableOpacity>
                    ) : null}
                    {selected.email ? (
                      <TouchableOpacity
                        style={styles.contactButton}
                        onPress={() =>
                          contact(
                            `mailto:${selected.email}?subject=${encodeURIComponent(`Re: your concern ${selected.reference}`)}`
                          )
                        }
                      >
                        <Ionicons name="mail" size={18} color="#fff" />
                        <Text style={styles.contactText}>Email</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>

                  <Text style={[styles.label, { color: colors.text }]}>Notes (only admins see these)</Text>
                  <TextInput
                    style={[styles.notes, { backgroundColor: colors.input, color: colors.text, borderColor: colors.border }]}
                    placeholder="What was done, who is handling it..."
                    placeholderTextColor={colors.secondaryText}
                    value={notes}
                    onChangeText={setNotes}
                    multiline
                    editable={!saving}
                  />
                  {notes.trim() !== (selected.admin_notes || '') ? (
                    <TouchableOpacity
                      style={[styles.secondaryButton, { borderColor: colors.text }]}
                      disabled={saving}
                      onPress={() => update({ admin_notes: notes.trim() || null }, 'Notes saved')}
                    >
                      <Text style={[styles.secondaryText, { color: colors.text }]}>Save notes</Text>
                    </TouchableOpacity>
                  ) : null}

                  <View style={styles.actions}>
                    {selected.status === 'open' ? (
                      <TouchableOpacity
                        style={[styles.actionButton, { backgroundColor: STATUS.in_progress.color }]}
                        disabled={saving}
                        onPress={() => setStatus('in_progress')}
                      >
                        <Text style={styles.actionText}>Mark in progress</Text>
                      </TouchableOpacity>
                    ) : null}
                    {selected.status !== 'resolved' ? (
                      <TouchableOpacity
                        style={[styles.actionButton, { backgroundColor: STATUS.resolved.color }]}
                        disabled={saving}
                        onPress={() => setStatus('resolved')}
                      >
                        {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.actionText}>Mark resolved</Text>}
                      </TouchableOpacity>
                    ) : (
                      <TouchableOpacity
                        style={[styles.actionButton, { backgroundColor: '#5f6b7a' }]}
                        disabled={saving}
                        onPress={() => setStatus('open')}
                      >
                        <Text style={styles.actionText}>Reopen</Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {isOwner ? (
                    <TouchableOpacity style={styles.deleteButton} onPress={deleteOne} disabled={saving}>
                      <Ionicons name="trash-outline" size={17} color="#b42318" />
                      <Text style={styles.deleteText}>Delete complaint</Text>
                    </TouchableOpacity>
                  ) : null}
                </ScrollView>
              </>
            ) : null}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

function Row({ label, value, colors }) {
  if (!value) return null;
  return (
    <View style={styles.row}>
      <Text style={[styles.rowLabel, { color: colors.secondaryText }]}>{label}</Text>
      <Text style={[styles.rowValue, { color: colors.text }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingTop: 20 },
  back: { padding: 4, marginRight: 8 },
  title: { fontSize: 28, fontWeight: '800' },
  subtitle: { fontSize: 14, marginTop: 2 },
  filters: { flexDirection: 'row', gap: 8, paddingHorizontal: 18, paddingVertical: 14 },
  filterChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: '#ececec' },
  filterChipActive: { backgroundColor: '#111' },
  filterText: { fontSize: 14, fontWeight: '700', color: '#333' },
  filterTextActive: { color: '#fff' },
  clearChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 'auto',
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: '#b42318',
  },
  clearText: { fontSize: 14, fontWeight: '700', color: '#b42318' },
  deleteButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    marginTop: 14, paddingVertical: 13, borderRadius: 13, borderWidth: 1, borderColor: '#b42318',
  },
  deleteText: { fontSize: 15, fontWeight: '800', color: '#b42318' },

  card: { borderRadius: 18, padding: 16, marginBottom: 12 },
  cardTop: { flexDirection: 'row', alignItems: 'center' },
  catIcon: { width: 46, height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  cardTitle: { fontSize: 17, fontWeight: '800' },
  cardMeta: { fontSize: 13, marginTop: 2 },
  cardBody: { fontSize: 15, lineHeight: 21, marginTop: 12 },
  cardBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 },
  cardTime: { fontSize: 13, fontWeight: '600' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  pillText: { fontSize: 12, fontWeight: '800' },
  pillRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },

  empty: { borderRadius: 18, padding: 30, alignItems: 'center' },
  emptyText: { fontSize: 15, marginTop: 10 },

  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 25, borderTopRightRadius: 25, padding: 20, paddingBottom: 30, maxHeight: '92%' },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  sheetTitle: { fontSize: 22, fontWeight: '800' },
  box: { borderRadius: 16, padding: 14, marginBottom: 12 },
  description: { fontSize: 16, lineHeight: 23 },
  row: { flexDirection: 'row', paddingVertical: 5 },
  rowLabel: { width: 100, fontSize: 14 },
  rowValue: { flex: 1, fontSize: 14, fontWeight: '600' },
  contactRow: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  contactButton: {
    flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#111', borderRadius: 12, paddingVertical: 12,
  },
  contactText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  label: { fontSize: 15, fontWeight: '700', marginBottom: 6 },
  notes: { minHeight: 90, borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 15, textAlignVertical: 'top' },
  secondaryButton: { borderWidth: 1, borderRadius: 12, paddingVertical: 11, alignItems: 'center', marginTop: 8 },
  secondaryText: { fontWeight: '800', fontSize: 15 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 16 },
  actionButton: { flex: 1, borderRadius: 13, paddingVertical: 15, alignItems: 'center' },
  actionText: { color: '#fff', fontWeight: '800', fontSize: 15 },
});
