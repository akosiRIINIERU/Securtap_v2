import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { getAccessToken } from '../lib/api';
import { API_BASE_URL } from '../constants';
import { useTheme } from '../context/ThemeContext';

// The guest's GCash receipt screenshot, loaded from the SecurTap server with the
// owner's sign-in token (the image is private; it is never a public link).
function useReceiptSource(guest) {
  const [source, setSource] = useState(null);
  const version = guest?.payment_submitted_at || '';

  useEffect(() => {
    let alive = true;
    (async () => {
      const token = await getAccessToken();
      if (!alive || !token || !guest?.id) return;
      setSource({
        // ?v= makes a replaced screenshot load fresh instead of from the image cache.
        uri: `${API_BASE_URL}/api/guests/${guest.id}/receipt/?v=${encodeURIComponent(version)}`,
        headers: { Authorization: `Bearer ${token}` },
      });
    })();
    return () => {
      alive = false;
    };
  }, [guest?.id, version]);

  return source;
}

// Thumbnail shown in the guest's payment box. Tap to open it full screen.
export default function ReceiptViewer({ guest }) {
  const { colors } = useTheme();
  const source = useReceiptSource(guest);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState('loading'); // loading | ready | error

  if (!guest?.payment_receipt_type) return null;

  return (
    <>
      <Pressable
        onPress={() => state !== 'error' && setOpen(true)}
        style={[styles.thumbWrap, { borderColor: colors.border, backgroundColor: colors.secondaryBackground }]}
        accessibilityRole="button"
        accessibilityLabel="Open the GCash receipt screenshot"
      >
        {source ? (
          <Image
            source={source}
            style={styles.thumb}
            resizeMode="cover"
            onLoad={() => setState('ready')}
            onError={() => setState('error')}
          />
        ) : null}
        {state !== 'ready' ? (
          <View style={styles.thumbOverlay}>
            {state === 'loading' ? (
              <ActivityIndicator color={colors.text} />
            ) : (
              <Text style={[styles.thumbError, { color: colors.secondaryText }]}>
                Could not load the screenshot. Pull down to refresh and try again.
              </Text>
            )}
          </View>
        ) : (
          <View style={styles.thumbBadge}>
            <Ionicons name="expand-outline" size={14} color="#fff" />
            <Text style={styles.thumbBadgeText}>Receipt · tap to enlarge</Text>
          </View>
        )}
      </Pressable>

      <Modal visible={open} animationType="fade" onRequestClose={() => setOpen(false)} statusBarTranslucent>
        <SafeAreaView style={styles.full} edges={['top', 'bottom']}>
          <View style={styles.fullHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.fullTitle}>GCash receipt</Text>
              <Text style={styles.fullSub} numberOfLines={1}>
                {[guest.first_name, guest.last_name].filter(Boolean).join(' ')}
                {guest.payment_reference ? ` · Ref ${guest.payment_reference}` : ''}
              </Text>
            </View>
            <TouchableOpacity onPress={() => setOpen(false)} hitSlop={12} accessibilityLabel="Close">
              <Ionicons name="close" size={28} color="#fff" />
            </TouchableOpacity>
          </View>
          {source ? <Image source={source} style={styles.fullImage} resizeMode="contain" /> : null}
          {guest.payment_proof_url ? (
            <TouchableOpacity style={styles.driveLink} onPress={() => Linking.openURL(guest.payment_proof_url)}>
              <Ionicons name="logo-google" size={16} color="#fff" />
              <Text style={styles.driveLinkText}>Open original in Google Drive</Text>
            </TouchableOpacity>
          ) : null}
        </SafeAreaView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  thumbWrap: {
    height: 180,
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
    marginTop: 10,
  },
  thumb: { width: '100%', height: '100%' },
  thumbOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', padding: 16 },
  thumbError: { fontSize: 13, textAlign: 'center' },
  thumbBadge: {
    position: 'absolute', left: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.6)',
  },
  thumbBadgeText: { color: '#fff', fontSize: 12, fontWeight: '700' },

  full: { flex: 1, backgroundColor: '#000' },
  fullHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12 },
  fullTitle: { color: '#fff', fontSize: 18, fontWeight: '800' },
  fullSub: { color: 'rgba(255,255,255,0.7)', fontSize: 13, marginTop: 2 },
  fullImage: { flex: 1, width: '100%' },
  driveLink: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    margin: 16, height: 46, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.15)',
  },
  driveLinkText: { color: '#fff', fontSize: 14, fontWeight: '700' },
});
