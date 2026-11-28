import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Ionicons } from '@expo/vector-icons';

import {
  api,
  getErrorMessage,
} from '../lib/api';
import { PageTitle } from '../components/PageTitle';
import { FadeInView } from '../components/Motion';
import { propertyStatus, statusCounts } from '../lib/propertyStatus';
import { useTheme } from '../context/ThemeContext';
import { useLiveLockStatus } from '../lib/useLiveLockStatus';
import { demoActivity, onDemoChange } from '../lib/demo'; // TEMPORARY demo (client screenshot)

const RECENT_COUNT = 10;
const ALL_COUNT = 200;

// Icon and color for each kind of activity.
const ACTIVITY_LOOKS = {
  door_unlocked: { icon: 'lock-open', color: '#b26a00' },
  failed_attempt: { icon: 'alert-circle', color: '#c62828' },
  tamper_alert: { icon: 'hand-left', color: '#c62828' },
  duress_alarm: { icon: 'alert', color: '#c62828' },
  door_left_open: { icon: 'exit', color: '#b26a00' },
  key_used: { icon: 'key-outline', color: '#b26a00' },
  doorbell: { icon: 'notifications', color: '#1565c0' },
  low_battery: { icon: 'battery-dead', color: '#c62828' },
  lock_offline: { icon: 'cloud-offline', color: '#8a8a8a' },
  lock_online: { icon: 'cloud-done', color: '#2e7d32' },
  lock_offline_checkin: { icon: 'cloud-offline', color: '#c62828' },
  pin_offline: { icon: 'key', color: '#b26a00' },
  lock_alert: { icon: 'warning', color: '#c62828' },
  guest_registered: { icon: 'person-add', color: '#1565c0' },
  booking_conflict: { icon: 'calendar', color: '#c62828' },
  booking_time_changed: { icon: 'calendar', color: '#1565c0' },
  complaint_received: { icon: 'chatbox-ellipses', color: '#c62828' },
  booking_cancelled: { icon: 'close-circle', color: '#b42318' },
  guest_checked_in: { icon: 'log-in', color: '#2e7d32' },
  guest_checked_out: { icon: 'log-out', color: '#8a8a8a' },
  pin_created: { icon: 'key', color: '#2e7d32' },
  pin_regenerated: { icon: 'key', color: '#2e7d32' },
  pin_updated: { icon: 'time', color: '#1565c0' },
  pin_revoked: { icon: 'close-circle', color: '#c62828' },
  pin_reset: { icon: 'refresh-circle', color: '#c62828' },
  pin_delete_pending: { icon: 'hourglass', color: '#c62828' },
};

function activityLook(type) {
  return ACTIVITY_LOOKS[type] || { icon: 'time-outline', color: '#6B7280' };
}

// "Nov 12, 2026 · 6:55 PM (5 min ago)"
function formatWhen(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const date = d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  let ago = '';
  if (mins < 1) ago = 'just now';
  else if (mins < 60) ago = `${mins} min ago`;
  else if (mins < 1440) ago = `${Math.floor(mins / 60)}h ago`;
  else if (mins < 10080) ago = `${Math.floor(mins / 1440)}d ago`;
  return `${date} · ${time}${ago ? ` (${ago})` : ''}`;
}

export default function DashboardScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [properties, setProperties] = useState([]);
  const [units, setUnits] = useState([]);
  const [locks, setLocks] = useState([]);
  const [activities, setActivities] = useState([]);
  const [guests, setGuests] = useState([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Recent Activities: "Clear" hides everything older than clearedAt.
  const [clearedAt, setClearedAt] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [allActivities, setAllActivities] = useState([]);
  // TEMPORARY demo: a "Battery low" entry on top of Recent Activities (lib/demo.js).
  const [demoItem, setDemoItem] = useState(demoActivity());
  useEffect(() => onDemoChange(() => setDemoItem(demoActivity())), []);
  const shownActivities = demoItem ? [demoItem, ...activities] : activities;
  const [loadingAll, setLoadingAll] = useState(false);
  const clearedAtRef = useRef(null);

  const activitiesQuery = (count) => {
    let query = api
      .from('activity_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(count);
    if (clearedAtRef.current) {
      query = query.gt('created_at', clearedAtRef.current);
    }
    return query;
  };

  const loadClearedAt = useCallback(async () => {
    const {
      data: { user },
    } = await api.auth.getUser();
    if (!user) return;
    const { data } = await api
      .from('admin_settings')
      .select('activities_cleared_at')
      .eq('admin_id', user.id)
      .maybeSingle();
    clearedAtRef.current = data?.activities_cleared_at || null;
    setClearedAt(clearedAtRef.current);
  }, []);

  // `silent`: background refreshes (every few seconds) never show error popups.
  const loadDashboardData = useCallback(async ({ silent = false } = {}) => {
    try {
      // Same guest check-in/out refresh as the Guests screen (the server allows it every 30 s).
      await api.post('/api/guests/refresh/');

      const [
        propertiesResult,
        unitsResult,
        locksResult,
        activitiesResult,
        guestsResult,
      ] = await Promise.all([
        api
          .from('properties')
          .select('*'),

        api
          .from('property_units')
          .select('*'),

        api
          .from('smart_locks')
          .select('*'),

        activitiesQuery(RECENT_COUNT),

        api
          .from('guests')
          .select('*'),
      ]);

      if (propertiesResult.error) {
        throw propertiesResult.error;
      }

      if (unitsResult.error) {
        throw unitsResult.error;
      }

      if (locksResult.error) {
        throw locksResult.error;
      }

      if (activitiesResult.error) {
        throw activitiesResult.error;
      }

      if (guestsResult.error) {
        throw guestsResult.error;
      }

      setProperties(propertiesResult.data || []);
      setUnits(unitsResult.data || []);
      setLocks(locksResult.data || []);
      setActivities(activitiesResult.data || []);
      setGuests(guestsResult.data || []);

    } catch (error) {
      console.error('Dashboard loading error:', error?.message);

      if (!silent) {
        Alert.alert(
          'Dashboard Error',
          getErrorMessage(error)
        );
      }
    }
  }, []);

  const reloadSilently = useCallback(() => loadDashboardData({ silent: true }), [loadDashboardData]);

  // Live lock state and battery every few seconds while the Dashboard is open.
  const applyStatus = useCallback((lockId, result) => {
    const saved = result?.lock;
    if (!saved) return;
    setLocks((current) =>
      current.map((lock) =>
        lock.id === lockId
          ? {
              ...lock,
              status: saved.status ?? lock.status,
              battery_level: saved.battery_level ?? lock.battery_level,
              last_unlock: saved.last_unlock ?? lock.last_unlock,
              online: typeof result?.online === 'boolean' ? result.online : null,
            }
          : lock
      )
    );
  }, []);
  useLiveLockStatus(locks, applyStatus);

  const clearActivities = () => {
    Alert.alert(
      'Clear recent activities?',
      'They are hidden from the Dashboard. Entry Logs keep the full door history.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: async () => {
            const {
              data: { user },
            } = await api.auth.getUser();
            if (!user) return;
            const now = new Date().toISOString();
            const { error } = await api
              .from('admin_settings')
              .upsert({ admin_id: user.id, activities_cleared_at: now }, { onConflict: 'admin_id' });
            if (error) {
              Alert.alert('Could not clear', getErrorMessage(error));
              return;
            }
            clearedAtRef.current = now;
            setClearedAt(now);
            setActivities([]);
            setAllActivities([]);
          },
        },
      ]
    );
  };

  const openAllActivities = async () => {
    setShowAll(true);
    setLoadingAll(true);
    const { data, error } = await activitiesQuery(ALL_COUNT);
    setLoadingAll(false);
    if (error) {
      Alert.alert('Could not load activities', getErrorMessage(error));
      return;
    }
    setAllActivities(data || []);
  };

  useEffect(() => {
    const initialize = async () => {
      setLoading(true);

      try {
        await loadClearedAt();
        await loadDashboardData();
      } finally {
        setLoading(false);
      }
    };

    initialize();

    const channel = api
      .channel('dashboard-realtime')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'properties',
        },
        reloadSilently
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'property_units',
        },
        reloadSilently
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'smart_locks',
        },
        reloadSilently
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'activity_logs',
        },
        reloadSilently
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'guests',
        },
        reloadSilently
      )
      .subscribe((status, error) => {
        if (
          status === 'CHANNEL_ERROR' ||
          status === 'TIMED_OUT'
        ) {
          console.error(
            'Dashboard realtime error:',
            error
          );
        }
      });

    return () => {
      api.removeChannel(channel);
    };
  }, [loadDashboardData, loadClearedAt, reloadSilently]);

  const handleRefresh = async () => {
    setRefreshing(true);

    try {
      await loadDashboardData();
    } finally {
      setRefreshing(false);
    }
  };

  if (loading) {
    return (
      <SafeAreaView edges={['top']} style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={colors.text} />
        <Text style={styles.loadingText}>
          Loading dashboard...
        </Text>
      </SafeAreaView>
    );
  }

  const renderBigActivity = ({ item }) => {
    const look = activityLook(item.activity_type);
    return (
      <View style={styles.bigCard}>
        <View style={[styles.bigIcon, { backgroundColor: `${look.color}1f` }]}>
          <Ionicons name={look.icon} size={26} color={look.color} />
        </View>
        <View style={styles.activityInfo}>
          <Text style={styles.bigTitle}>{item.title || item.activity_type || 'Activity'}</Text>
          {item.description ? <Text style={styles.bigDescription}>{item.description}</Text> : null}
          {item.actor_name ? <Text style={styles.byLine}>by {item.actor_name}</Text> : null}
          {item.created_at ? <Text style={styles.bigTime}>{formatWhen(item.created_at)}</Text> : null}
        </View>
      </View>
    );
  };

  const allActivitiesModal = (
    <Modal visible={showAll} animationType="slide" onRequestClose={() => setShowAll(false)}>
      <SafeAreaView edges={['top']} style={styles.container}>
        <View style={styles.bigHeader}>
          <TouchableOpacity onPress={() => setShowAll(false)} style={styles.bigClose}>
            <Ionicons name="arrow-back" size={26} color={colors.text} />
          </TouchableOpacity>
          <Text style={styles.bigHeaderTitle}>Recent Activities</Text>
          {allActivities.length > 0 ? (
            <TouchableOpacity onPress={clearActivities} style={styles.headerButton}>
              <Ionicons name="trash-outline" size={18} color={colors.danger} />
              <Text style={[styles.headerButtonText, { color: colors.danger, fontSize: 15 }]}>Clear</Text>
            </TouchableOpacity>
          ) : null}
        </View>
        {loadingAll ? (
          <ActivityIndicator size="large" color={colors.text} style={{ marginTop: 40 }} />
        ) : (
          <FlatList
            data={allActivities}
            keyExtractor={(item) => item.id}
            renderItem={renderBigActivity}
            contentContainerStyle={{ padding: 18, paddingBottom: 40 }}
            ListEmptyComponent={
              <Text style={[styles.emptyText, { textAlign: 'center', marginTop: 40, fontSize: 16 }]}>
                No activities to show.
              </Text>
            }
          />
        )}
      </SafeAreaView>
    </Modal>
  );

  return (
    <SafeAreaView edges={['top']} style={styles.container}>
      {allActivitiesModal}
      <ScrollView
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
          />
        }
        contentContainerStyle={styles.scrollContent}
      >

        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <PageTitle>DASHBOARD</PageTitle>
            <Text style={styles.welcomeSub}>
              Overview
            </Text>
          </View>
        </View>

        <Text style={styles.dateText}>
          {new Date().toLocaleDateString()}
        </Text>

        <FadeInView index={0} style={styles.metricsRow}>

          <View style={styles.metricCard}>
            <View style={styles.iconCircle}>
              <Ionicons
                name="business-outline"
                size={21}
                color={colors.text}
              />
            </View>

            <Text style={styles.metricNumber}>
              {properties.length}
            </Text>

            <Text style={styles.metricLabel}>
              Properties
            </Text>
          </View>

          <View style={styles.metricCard}>
            <View style={styles.iconCircle}>
              <Ionicons
                name="home-outline"
                size={21}
                color={colors.text}
              />
            </View>

            <Text style={styles.metricNumber}>
              {guests.filter((guest) => guest.status === 'reserved').length}
            </Text>

            <Text style={styles.metricLabel}>
              Pending Guests
            </Text>
          </View>

          <View style={styles.metricCard}>
            <View style={styles.iconCircle}>
              <Ionicons
                name="people-outline"
                size={21}
                color={colors.text}
              />
            </View>

            <Text style={styles.metricNumber}>
              {guests.length}
            </Text>

            <Text style={styles.metricLabel}>
              Total Guests
            </Text>
          </View>

        </FadeInView>

        <FadeInView index={1} style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Property Status</Text>
          </View>

          {properties.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>No properties yet.</Text>
            </View>
          ) : (
            <>
              {(() => {
                const counts = statusCounts(properties, guests);
                return (
                  <View style={styles.statusSummary}>
                    <Text style={[styles.statusSummaryText, { color: '#2e7d32' }]}>{counts.available} available</Text>
                    <Text style={styles.statusSummaryDot}>·</Text>
                    <Text style={[styles.statusSummaryText, { color: '#b26a00' }]}>{counts.reserved} reserved</Text>
                    <Text style={styles.statusSummaryDot}>·</Text>
                    <Text style={[styles.statusSummaryText, { color: '#b42318' }]}>{counts.occupied} occupied</Text>
                  </View>
                );
              })()}
              {properties.map((property) => {
                const { status, detail } = propertyStatus(property.id, guests);
                return (
                  <View key={property.id} style={styles.activityCard}>
                    <View style={[styles.activityIcon, { backgroundColor: status.bg }]}>
                      <Ionicons name="business-outline" size={20} color={status.color} />
                    </View>
                    <View style={styles.activityInfo}>
                      <Text style={styles.activityTitle} numberOfLines={1}>
                        {property.name || property.property_name || 'Property'}
                      </Text>
                      <Text style={styles.activityDescription} numberOfLines={1}>{detail}</Text>
                    </View>
                    <View style={[styles.statusPill, { backgroundColor: status.bg }]}>
                      <Text style={[styles.statusPillText, { color: status.color }]}>{status.label}</Text>
                    </View>
                  </View>
                );
              })}
              {(() => {
                const waiting = guests.filter((g) => !g.property_id && ['reserved', 'checked_in'].includes(g.status));
                return waiting.length ? (
                  <Text style={styles.unassignedNote}>
                    {waiting.length} guest{waiting.length === 1 ? '' : 's'} from the form need{waiting.length === 1 ? 's' : ''} a
                    property. Open Guests to assign.
                  </Text>
                ) : null;
              })()}
            </>
          )}
        </FadeInView>

        <FadeInView index={2} style={styles.section}>

          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>
              Devices
            </Text>
          </View>

          {locks.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>
                No smart locks yet.
              </Text>
            </View>
          ) : (
            locks.map((lock) => {
              const level = lock.battery_level;
              const color =
                level == null
                  ? colors.muted
                  : level <= 10
                    ? colors.danger
                    : level <= 20
                      ? colors.warning
                      : colors.success;
              const batteryIcon =
                level == null
                  ? 'battery-dead-outline'
                  : level <= 20
                    ? 'battery-dead'
                    : level <= 60
                      ? 'battery-half'
                      : 'battery-full';

              return (
                <View key={lock.id} style={styles.activityCard}>
                  <View style={[styles.activityIcon, lock.status === 'unlocked' && lock.online !== false ? { backgroundColor: '#b26a001f' } : null]}>
                    <Ionicons
                      name={lock.status === 'unlocked' && lock.online !== false ? 'lock-open' : 'lock-closed-outline'}
                      size={20}
                      color={lock.status === 'unlocked' && lock.online !== false ? '#b26a00' : colors.text}
                    />
                  </View>

                  <View style={styles.activityInfo}>
                    <Text style={styles.activityTitle}>
                      {lock.lock_name || lock.device_name || 'Smart lock'}
                    </Text>

                    <Text style={styles.activityDescription}>
                      {properties.find((item) => item.id === lock.property_id)
                        ?.name || 'Property'}
                      {lock.status ? ` · ${lock.online === false ? 'Offline' : lock.status === 'unlocked' ? 'Unlocked' : lock.status === 'locked' ? 'Locked' : 'Online'}` : ''}
                    </Text>

                    {lock.last_unlock?.at ? (
                      <Text style={styles.activityTime}>
                        Last opened {formatWhen(lock.last_unlock.at)} · {lock.last_unlock.method || 'unlock'}
                        {lock.last_unlock.guest ? ` (${lock.last_unlock.guest})` : ''}
                      </Text>
                    ) : null}
                  </View>

                  <View style={styles.batteryBox}>
                    <View style={styles.batteryRow}>
                      <Ionicons
                        name={batteryIcon}
                        size={20}
                        color={color}
                      />

                      <Text style={[styles.batteryText, { color }]}>
                        {level == null ? '--' : `${level}%`}
                      </Text>
                    </View>

                    {level != null ? (
                      <View style={styles.batteryTrack}>
                        <View
                          style={[
                            styles.batteryFill,
                            { width: `${level}%`, backgroundColor: color },
                          ]}
                        />
                      </View>
                    ) : null}
                  </View>
                </View>
              );
            })
          )}

        </FadeInView>

        <FadeInView index={3} style={styles.section}>

          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>
              Recent Activities
            </Text>
            <View style={styles.headerActions}>
              {activities.length > 0 ? (
                <TouchableOpacity onPress={clearActivities} style={styles.headerButton}>
                  <Ionicons name="trash-outline" size={16} color={colors.danger} />
                  <Text style={[styles.headerButtonText, { color: colors.danger }]}>Clear</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity onPress={openAllActivities} style={styles.headerButton}>
                <Ionicons name="expand-outline" size={16} color={colors.text} />
                <Text style={styles.headerButtonText}>View all</Text>
              </TouchableOpacity>
            </View>
          </View>

          {shownActivities.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>
                {clearedAt ? 'No new activities since you cleared them.' : 'No recent activities.'}
              </Text>
            </View>
          ) : (
            shownActivities.map((activity) => {
              const look = activityLook(activity.activity_type);
              return (
                <View
                  key={activity.id}
                  style={styles.activityCard}
                >
                  <View style={[styles.activityIcon, { backgroundColor: `${look.color}1f` }]}>
                    <Ionicons
                      name={look.icon}
                      size={20}
                      color={look.color}
                    />
                  </View>

                  <View style={styles.activityInfo}>
                    <Text style={styles.activityTitle}>
                      {activity.title || activity.activity_type ||
                        'Activity'}
                    </Text>

                    <Text style={styles.activityDescription}>
                      {activity.description ||
                        'Recent system activity'}
                    </Text>

                    {activity.actor_name ? (
                      <Text style={styles.byLine}>by {activity.actor_name}</Text>
                    ) : null}

                    {activity.created_at ? (
                      <Text style={styles.activityTime}>
                        {formatWhen(activity.created_at)}
                      </Text>
                    ) : null}
                  </View>
                </View>
              );
            })
          )}

        </FadeInView>

        <FadeInView index={4} style={styles.section}>

          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>
              Upcoming Check-ins
            </Text>
          </View>

          {guests.filter((guest) => guest.status === 'reserved').length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>
                No upcoming guests.
              </Text>
            </View>
          ) : (
            guests.filter((guest) => guest.status === 'reserved').slice(0, 5).map((guest) => (
              <View
                key={guest.id}
                style={styles.checkInCard}
              >
                <View style={styles.guestAvatar}>
                  <Ionicons
                    name="person-outline"
                    size={22}
                    color={colors.text}
                  />
                </View>

                <View style={styles.guestInfo}>
                  <Text style={styles.guestName}>
                    {[guest.first_name, guest.last_name]
                      .filter(Boolean)
                      .join(' ') || guest.name || 'Guest'}
                  </Text>

                  <Text style={styles.guestProperty}>
                    {properties.find((item) => item.id === guest.property_id)
                      ?.name || 'Property'}
                  </Text>

                  <Text style={styles.guestDate}>
                    Check-in:{' '}
                    {guest.check_in
                      ? new Date(guest.check_in).toLocaleDateString()
                      : 'Not set'}
                  </Text>
                </View>

                <Ionicons
                  name="chevron-forward"
                  size={20}
                  color={colors.secondaryText}
                />
              </View>
            ))
          )}

        </FadeInView>

      </ScrollView>
    </SafeAreaView>
  );
}

const makeStyles = (c) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: c.background,
  },

  loadingContainer: {
    flex: 1,
    backgroundColor: c.background,
    justifyContent: 'center',
    alignItems: 'center',
  },

  loadingText: {
    marginTop: 12,
    color: c.secondaryText,
  },

  scrollContent: {
    padding: 20,
    paddingBottom: 100,
  },

  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },


  welcomeSub: {
    fontSize: 14,
    color: c.secondaryText,
    marginTop: 4,
  },

  notificationButton: {
    width: 45,
    height: 45,
    borderRadius: 14,
    backgroundColor: c.secondaryBackground,
    justifyContent: 'center',
    alignItems: 'center',
  },

  notificationDot: {
    position: 'absolute',
    right: 10,
    top: 9,
    width: 7,
    height: 7,
    borderRadius: 5,
    backgroundColor: c.text,
  },

  dateText: {
    color: c.secondaryText,
    marginTop: 15,
  },

  metricsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 20,
  },

  metricCard: {
    borderWidth: 1,
    borderColor: c.border,
    flex: 1,
    backgroundColor: c.card,
    borderRadius: 18,
    padding: 15,
  },

  iconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: c.secondaryBackground,
    justifyContent: 'center',
    alignItems: 'center',
  },

  metricNumber: {
    fontSize: 25,
    fontWeight: '800',
    color: c.text,
    marginTop: 12,
  },

  metricLabel: {
    fontSize: 12,
    color: c.secondaryText,
    marginTop: 3,
  },

  section: {
    marginTop: 28,
  },

  byLine: { fontSize: 12.5, fontWeight: '700', color: c.text, marginTop: 3 },
  statusSummary: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10 },
  statusSummaryText: { fontSize: 13, fontWeight: '800' },
  statusSummaryDot: { color: c.secondaryText },
  statusPill: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, marginLeft: 8, alignSelf: 'center' },
  statusPillText: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.6 },
  unassignedNote: { color: '#b26a00', fontSize: 13, fontWeight: '600', marginTop: 2 },

  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },

  sectionTitle: {
    fontSize: 19,
    fontWeight: '800',
    color: c.text,
  },

  headerActions: {
    flexDirection: 'row',
    gap: 8,
  },

  headerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: c.secondaryBackground,
  },

  headerButtonText: {
    fontSize: 13,
    fontWeight: '700',
    color: c.text,
  },

  bigHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },

  bigClose: {
    padding: 4,
    marginRight: 8,
  },

  bigHeaderTitle: {
    flex: 1,
    fontSize: 22,
    fontWeight: '800',
    color: c.text,
  },

  bigCard: {
    borderWidth: 1,
    borderColor: c.border,
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: c.card,
    borderRadius: 18,
    padding: 16,
    marginBottom: 12,
  },

  bigIcon: {
    width: 50,
    height: 50,
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },

  bigTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: c.text,
  },

  bigDescription: {
    fontSize: 15,
    color: c.secondaryText,
    marginTop: 4,
    lineHeight: 21,
  },

  bigTime: {
    fontSize: 14,
    color: c.muted,
    marginTop: 6,
    fontWeight: '600',
  },

  viewAll: {
    fontSize: 13,
    fontWeight: '600',
    color: c.secondaryText,
  },

  activityCard: {
    borderWidth: 1,
    borderColor: c.border,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.card,
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
  },

  activityIcon: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: c.secondaryBackground,
    justifyContent: 'center',
    alignItems: 'center',
  },

  activityInfo: {
    flex: 1,
    marginLeft: 12,
  },

  activityTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: c.text,
  },

  activityDescription: {
    fontSize: 12,
    color: c.secondaryText,
    marginTop: 3,
  },

  activityTime: {
    fontSize: 12,
    color: c.muted,
    marginTop: 4,
    fontWeight: '600',
  },

  checkInCard: {
    borderWidth: 1,
    borderColor: c.border,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.card,
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
  },

  guestAvatar: {
    width: 45,
    height: 45,
    borderRadius: 15,
    backgroundColor: c.secondaryBackground,
    justifyContent: 'center',
    alignItems: 'center',
  },

  guestInfo: {
    flex: 1,
    marginLeft: 12,
  },

  guestName: {
    fontSize: 15,
    fontWeight: '700',
    color: c.text,
  },

  guestProperty: {
    fontSize: 11,
    fontWeight: '700',
    marginTop: 3,
    color: c.secondaryText,
  },

  guestDate: {
    fontSize: 12,
    color: c.secondaryText,
    marginTop: 3,
  },

  batteryBox: {
    alignItems: 'flex-end',
    minWidth: 62,
  },

  batteryRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },

  batteryText: {
    fontSize: 13,
    fontWeight: '700',
    marginLeft: 4,
  },

  batteryTrack: {
    width: 54,
    height: 5,
    borderRadius: 3,
    backgroundColor: c.border,
    marginTop: 6,
    overflow: 'hidden',
  },

  batteryFill: {
    height: 5,
    borderRadius: 3,
  },

  emptyCard: {
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.card,
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
  },

  emptyText: {
    color: c.secondaryText,
  },
});