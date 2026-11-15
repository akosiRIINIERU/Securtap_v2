import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';

import { useTheme } from '../context/ThemeContext';
import { APP_NAME, API_BASE_URL, ORGANIZATION_NAME, SUPPORT_EMAIL, SUPPORT_PHONE } from '../constants';
import { LogoMark, TitleLogo } from '../components/BrandLogo';
import { PageTitleRow } from '../components/PageTitle';

const APP_VERSION = Constants?.expoConfig?.version || '1.0.0';

const FEATURES = [
  { icon: 'lock-open-outline', title: 'Remote lock control', text: 'Check status and unlock your Tuya smart locks from anywhere.' },
  { icon: 'keypad-outline', title: 'Guest PIN codes', text: 'Create time-limited door PINs for every booking.' },
  { icon: 'document-text-outline', title: 'Entry logs', text: 'See every unlock, denied attempt and alarm as it happens.' },
  { icon: 'notifications-outline', title: 'Instant alerts', text: 'Tamper, low battery, wrong PIN and new guest notifications.' },
];

// Opens the phone / SMS / email app; shows the details if none is available.
export function openContact(url, value) {
  Linking.openURL(url).catch(() => Alert.alert('Contact us', value));
}

// Settings > About Us.
export default function AboutUsScreen({ navigation }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [server, setServer] = useState({ state: 'checking' });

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

  const serverText = {
    checking: 'Checking…',
    online: `Online${server.ms ? ` · ${server.ms} ms` : ''}`,
    offline: 'Not reachable · check your internet',
    error: `Error ${server.code || ''}`,
  }[server.state];
  const serverColor = { online: colors.success, checking: colors.muted }[server.state] || colors.danger;

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
        <PageTitleRow
          title="ABOUT US"
          onBack={navigation?.canGoBack?.() ? () => navigation.goBack() : undefined}
        />

        {/* Brand */}
        <View style={s.hero}>
          <View style={s.markHalo}>
            <LogoMark size={64} />
          </View>
          <TitleLogo width={240} style={{ marginTop: 22 }} />
          <Text style={s.tagline}>Smart lock & guest access</Text>
          <View style={s.exclusivePill} accessibilityLabel={`Exclusive to ${ORGANIZATION_NAME}`}>
            <Ionicons name="ribbon-outline" size={15} color={colors.onPrimary} />
            <Text style={s.exclusiveText}>Exclusive to {ORGANIZATION_NAME}</Text>
          </View>
          <View style={s.versionPill}>
            <Text style={s.versionText}>Version {APP_VERSION}</Text>
          </View>
        </View>

        {/* Who we are */}
        <Text style={s.section}>WHO WE ARE</Text>
        <View style={[s.card, s.cardPad]}>
          <Text style={[s.body, { fontWeight: '700', marginBottom: 8 }]}>
            This app is made exclusively for {ORGANIZATION_NAME}. Every {ORGANIZATION_NAME} admin account shares the
            same properties, locks and guests, and new admins join by invitation only.
          </Text>
          <Text style={s.body}>
            {APP_NAME} helps property owners manage smart door locks, guests and access from one app.
            Hand out temporary PINs, see who entered and when, and get alerted the moment something
            needs your attention — without handing over physical keys.
          </Text>
        </View>

        {/* What it does */}
        <Text style={s.section}>WHAT {APP_NAME.toUpperCase()} DOES</Text>
        <View style={s.card}>
          {FEATURES.map((f, i) => (
            <View key={f.title} style={[s.row, i < FEATURES.length - 1 && s.rowBorder]}>
              <View style={s.rowIcon}>
                <Ionicons name={f.icon} size={19} color={colors.text} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.rowTitle}>{f.title}</Text>
                <Text style={s.rowText}>{f.text}</Text>
              </View>
            </View>
          ))}
        </View>

        {/* Privacy */}
        <Text style={s.section}>PRIVACY & DATA</Text>
        <View style={[s.card, s.cardPad]}>
          <Text style={s.body}>
            Accounts, properties, locks, guests, payments and door activity are stored on the private{' '}
            {APP_NAME} server. API keys stay on the server, never in the app. Checked-out guest records
            are deleted automatically after the period set in Settings › Data retention, and door PINs
            never appear in notifications or the activity history.
          </Text>
        </View>

        {/* Contact */}
        <Text style={s.section}>CONTACT US</Text>
        <View style={s.card}>
          {[
            { icon: 'call-outline', title: 'Call us', value: SUPPORT_PHONE, url: `tel:${SUPPORT_PHONE}` },
            { icon: 'chatbubble-outline', title: 'Text us', value: SUPPORT_PHONE, url: `sms:${SUPPORT_PHONE}` },
            {
              icon: 'mail-outline', title: 'Email us', value: SUPPORT_EMAIL,
              url: `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`${APP_NAME} support`)}`,
            },
          ].map((c, i, all) => (
            <Pressable
              key={c.title}
              onPress={() => openContact(c.url, c.value)}
              style={({ pressed }) => [s.row, i < all.length - 1 && s.rowBorder, pressed && { opacity: 0.6 }]}
              accessibilityRole="button"
              accessibilityLabel={`${c.title}: ${c.value}`}
            >
              <View style={s.rowIcon}>
                <Ionicons name={c.icon} size={19} color={colors.text} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.rowTitle}>{c.title}</Text>
                <Text style={s.rowText} selectable>{c.value}</Text>
              </View>
              <Ionicons name="open-outline" size={18} color={colors.muted} />
            </Pressable>
          ))}
        </View>

        {/* System */}
        <Text style={s.section}>SYSTEM</Text>
        <View style={s.card}>
          <Pressable
            onPress={checkServer}
            style={({ pressed }) => [s.row, s.rowBorder, pressed && { opacity: 0.6 }]}
            accessibilityRole="button"
            accessibilityLabel="Check server status"
          >
            <View style={s.rowIcon}>
              <Ionicons name="cloud-outline" size={19} color={serverColor} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={s.rowTitle}>Server</Text>
              <Text style={s.rowText}>{serverText}</Text>
            </View>
            {server.state === 'checking'
              ? <ActivityIndicator size="small" color={colors.muted} />
              : <View style={[s.dot, { backgroundColor: serverColor }]} />}
          </Pressable>
          <View style={s.row}>
            <View style={s.rowIcon}>
              <Ionicons name="phone-portrait-outline" size={19} color={colors.text} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={s.rowTitle}>App version</Text>
              <Text style={s.rowText}>{APP_VERSION}</Text>
            </View>
          </View>
        </View>

        <Text style={s.footer}>© {new Date().getFullYear()} {APP_NAME}. All rights reserved.</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const makeStyles = (c) =>
  StyleSheet.create({
    exclusivePill: {
      flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12,
      paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: c.primary,
    },
    exclusiveText: { color: c.onPrimary, fontSize: 13, fontWeight: '800', letterSpacing: 0.3 },
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: 20, paddingBottom: 110 },

    hero: {
      alignItems: 'center',
      marginTop: 18,
      paddingVertical: 28,
      paddingHorizontal: 16,
      borderRadius: 24,
      backgroundColor: c.card,
      borderWidth: 1,
      borderColor: c.border,
    },
    markHalo: {
      width: 104,
      height: 104,
      borderRadius: 32,
      backgroundColor: c.secondaryBackground,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tagline: {
      marginTop: 10,
      fontSize: 12,
      fontWeight: '700',
      letterSpacing: 1.2,
      textTransform: 'uppercase',
      color: c.secondaryText,
    },
    versionPill: {
      marginTop: 14,
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: c.secondaryBackground,
    },
    versionText: { fontSize: 12, fontWeight: '700', color: c.text },

    section: {
      fontSize: 12, fontWeight: '800', letterSpacing: 1, color: c.secondaryText,
      marginTop: 24, marginBottom: 8, marginLeft: 4,
    },
    card: { backgroundColor: c.card, borderRadius: 18, borderWidth: 1, borderColor: c.border, overflow: 'hidden' },
    cardPad: { padding: 16 },
    body: { fontSize: 15, lineHeight: 23, color: c.text },

    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 13, minHeight: 62 },
    rowBorder: { borderBottomWidth: 1, borderBottomColor: c.border },
    rowIcon: {
      width: 36, height: 36, borderRadius: 11, backgroundColor: c.secondaryBackground,
      alignItems: 'center', justifyContent: 'center',
    },
    rowTitle: { fontSize: 16, fontWeight: '700', color: c.text },
    rowText: { fontSize: 13, lineHeight: 18, color: c.secondaryText, marginTop: 2 },
    dot: { width: 10, height: 10, borderRadius: 5 },

    footer: { textAlign: 'center', fontSize: 12, color: c.muted, marginTop: 28 },
  });
