import React, { useCallback, useEffect, useState } from 'react';

import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { Ionicons } from '@expo/vector-icons';

import {
  api,
  getErrorMessage,
} from '../lib/api';
import { APP_NAME } from '../constants';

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
  lock_alert: { icon: 'warning', color: '#c62828' },
  guest_registered: { icon: 'person-add', color: '#1565c0' },
  pin_created: { icon: 'key', color: '#2e7d32' },
  pin_regenerated: { icon: 'key', color: '#2e7d32' },
  pin_updated: { icon: 'time', color: '#1565c0' },
  pin_revoked: { icon: 'close-circle', color: '#c62828' },
  pin_reset: { icon: 'refresh-circle', color: '#c62828' },
};

function activityLook(type) {
  return ACTIVITY_LOOKS[type] || { icon: 'time-outline', color: '#111111' };
}

// "Nov 12, 2026 · 6:55 PM (5 min ago)"
function formatWhen(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const date = d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  let ago = '';
  if (mins < 1) ago = 'just now';
  else if (mins < 60) ago = `${mins} min ago`;
  else if (mins < 1440) ago = `${Math.floor(mins / 60)}h ago`;
  else if (mins < 10080) ago = `${Math.floor(mins / 1440)}d ago`;
  return `${date} · ${time}${ago ? ` (${ago})` : ''}`;
}

export default function DashboardScreen() {
  const [properties, setProperties] = useState([]);
  const [units, setUnits] = useState([]);
  const [locks, setLocks] = useState([]);
  const [activities, setActivities] = useState([]);
  const [guests, setGuests] = useState([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadDashboardData = useCallback(async () => {
    try {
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

        api
          .from('activity_logs')
          .select('*')
          .order('created_at', {
            ascending: false,
          })
          .limit(10),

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
      console.error('Dashboard loading error:', error);

      Alert.alert(
        'Dashboard Error',
        getErrorMessage(error)
      );
    }
  }, []);

  useEffect(() => {
    const initialize = async () => {
      setLoading(true);

      try {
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
        loadDashboardData
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'property_units',
        },
        loadDashboardData
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'smart_locks',
        },
        loadDashboardData
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'activity_logs',
        },
        loadDashboardData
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
  }, [loadDashboardData]);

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
      <SafeAreaView style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#111" />
        <Text style={styles.loadingText}>
          Loading dashboard...
        </Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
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
          <View>
            <Text style={styles.brandTitle}>
              {APP_NAME.toUpperCase()}
            </Text>

            <Text style={styles.welcomeSub}>
              Property lock overview
            </Text>
          </View>
        </View>

        <Text style={styles.dateText}>
          {new Date().toLocaleDateString()}
        </Text>

        <View style={styles.metricsRow}>

          <View style={styles.metricCard}>
            <View style={styles.iconCircle}>
              <Ionicons
                name="business-outline"
                size={21}
                color="#111"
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
                color="#111"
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
                color="#111"
              />
            </View>

            <Text style={styles.metricNumber}>
              {guests.length}
            </Text>

            <Text style={styles.metricLabel}>
              Total Guests
            </Text>
          </View>

        </View>

        <View style={styles.section}>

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
                  ? '#999'
                  : level <= 10
                    ? '#b42318'
                    : level <= 20
                      ? '#d97706'
                      : '#1a7f37';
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
                  <View style={styles.activityIcon}>
                    <Ionicons
                      name="lock-closed-outline"
                      size={20}
                      color="#111"
                    />
                  </View>

                  <View style={styles.activityInfo}>
                    <Text style={styles.activityTitle}>
                      {lock.lock_name || lock.device_name || 'Smart lock'}
                    </Text>

                    <Text style={styles.activityDescription}>
                      {properties.find((item) => item.id === lock.property_id)
                        ?.name || 'Property'}
                    </Text>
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

        </View>

        <View style={styles.section}>

          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>
              Recent Activities
            </Text>
          </View>

          {activities.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>
                No recent activities.
              </Text>
            </View>
          ) : (
            activities.map((activity) => {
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

        </View>

        <View style={styles.section}>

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
                    color="#111"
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
                  color="#777"
                />
              </View>
            ))
          )}

        </View>

      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#fff',
  },

  loadingContainer: {
    flex: 1,
    backgroundColor: '#fff',
    justifyContent: 'center',
    alignItems: 'center',
  },

  loadingText: {
    marginTop: 12,
    color: '#666',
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

  brandTitle: {
    fontSize: 25,
    fontWeight: '800',
    color: '#111',
  },

  welcomeSub: {
    fontSize: 14,
    color: '#777',
    marginTop: 3,
  },

  notificationButton: {
    width: 45,
    height: 45,
    borderRadius: 14,
    backgroundColor: '#f3f3f3',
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
    backgroundColor: '#111',
  },

  dateText: {
    color: '#777',
    marginTop: 15,
  },

  metricsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 20,
  },

  metricCard: {
    flex: 1,
    backgroundColor: '#f4f4f4',
    borderRadius: 18,
    padding: 15,
  },

  iconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#fff',
    justifyContent: 'center',
    alignItems: 'center',
  },

  metricNumber: {
    fontSize: 25,
    fontWeight: '800',
    color: '#111',
    marginTop: 12,
  },

  metricLabel: {
    fontSize: 12,
    color: '#777',
    marginTop: 3,
  },

  section: {
    marginTop: 28,
  },

  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },

  sectionTitle: {
    fontSize: 19,
    fontWeight: '800',
    color: '#111',
  },

  viewAll: {
    fontSize: 13,
    fontWeight: '600',
    color: '#555',
  },

  activityCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f4f4f4',
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
  },

  activityIcon: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: '#fff',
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
    color: '#111',
  },

  activityDescription: {
    fontSize: 12,
    color: '#777',
    marginTop: 3,
  },

  activityTime: {
    fontSize: 12,
    color: '#999',
    marginTop: 4,
    fontWeight: '600',
  },

  checkInCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f4f4f4',
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
  },

  guestAvatar: {
    width: 45,
    height: 45,
    borderRadius: 15,
    backgroundColor: '#fff',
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
    color: '#111',
  },

  guestProperty: {
    fontSize: 11,
    fontWeight: '700',
    marginTop: 3,
    color: '#555',
  },

  guestDate: {
    fontSize: 12,
    color: '#777',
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
    backgroundColor: '#ddd',
    marginTop: 6,
    overflow: 'hidden',
  },

  batteryFill: {
    height: 5,
    borderRadius: 3,
  },

  emptyCard: {
    backgroundColor: '#f4f4f4',
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
  },

  emptyText: {
    color: '#777',
  },
});