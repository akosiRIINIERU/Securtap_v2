import React, { useMemo, useState } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { useTheme } from '../context/ThemeContext';
import { PageTitleRow } from '../components/PageTitle';
import { MANUAL, MANUAL_META } from '../content/userManual';

// Settings > User Manual. The content comes from USER_MANUAL.txt
// (generated into src/content/userManual.js by `npm run manual`).

const blockText = (b) => [b.text, b.term, b.desc].filter(Boolean).join(' ');
const chapterText = (c) => `${c.title} ${c.blocks.map(blockText).join(' ')}`.toLowerCase();

// "CONNECTING A TUYA SMART LOCK (STEP BY STEP)" -> "Connecting a Tuya smart lock (step by step)"
const KEEP_CAPS = /^(PIN|PINS|ID|GCASH|TUYA|APK|FAQ|SMS|NFC|QR)$/;
function sentenceCase(title) {
  const lower = title.toLowerCase().replace(/\b(\w+)\b/g, (w) => (KEEP_CAPS.test(w.toUpperCase()) ? w.toUpperCase() : w));
  return lower
    .replace(/^\w/, (c) => c.toUpperCase())
    .replace(/\bsecurtap\b/g, 'SecurTap')
    .replace(/\bgcash\b/gi, 'GCash')
    .replace(/\btuya\b/gi, 'Tuya');
}

const ICONS = {
  1: 'sparkles-outline', 2: 'checkbox-outline', 3: 'download-outline', 4: 'person-add-outline',
  5: 'apps-outline', 6: 'business-outline', 7: 'lock-closed-outline', 8: 'keypad-outline',
  9: 'people-outline', 10: 'card-outline', 11: 'chatbox-ellipses-outline', 12: 'home-outline',
  13: 'document-text-outline', 14: 'settings-outline', 15: 'eye-outline', 16: 'construct-outline',
  17: 'wifi-outline', 18: 'refresh-circle-outline', 19: 'medkit-outline', 20: 'shield-checkmark-outline',
  21: 'flash-outline',
};

export default function UserManualScreen({ navigation }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(() => new Set());

  const q = query.trim().toLowerCase();
  const searchIndex = useMemo(() => MANUAL.map(chapterText), []);
  const chapters = useMemo(
    () => (q ? MANUAL.filter((_, i) => searchIndex[i].includes(q)) : MANUAL),
    [q, searchIndex]
  );

  const toggle = (n) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });

  const header = (
    <View>
      <PageTitleRow
        title="USER MANUAL"
        onBack={navigation?.canGoBack?.() ? () => navigation.goBack() : undefined}
      />
      <Text style={s.subtitle}>
        {MANUAL_META.subtitle}
        {MANUAL_META.version ? ` · ${MANUAL_META.version}` : ''}
      </Text>

      <View style={s.search}>
        <Ionicons name="search" size={18} color={colors.muted} />
        <TextInput
          style={s.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Search the manual (e.g. PIN, GCash, offline)"
          placeholderTextColor={colors.muted}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          clearButtonMode="while-editing"
          accessibilityLabel="Search the user manual"
        />
        {query ? (
          <TouchableOpacity onPress={() => setQuery('')} accessibilityLabel="Clear search" hitSlop={10}>
            <Ionicons name="close-circle" size={18} color={colors.muted} />
          </TouchableOpacity>
        ) : null}
      </View>

      <Text style={s.count}>
        {q ? `${chapters.length} chapter${chapters.length === 1 ? '' : 's'} mention "${query.trim()}"` : `${MANUAL.length} chapters · tap one to read it`}
      </Text>
    </View>
  );

  const renderChapter = ({ item: c }) => {
    const expanded = !!q || open.has(c.number);
    return (
      <View style={s.card}>
        <Pressable
          onPress={() => toggle(c.number)}
          style={({ pressed }) => [s.chapterHead, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
        >
          <View style={s.chapterIcon}>
            <Ionicons name={ICONS[c.number] || 'book-outline'} size={19} color={colors.text} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.chapterNumber}>CHAPTER {c.number}</Text>
            <Text style={s.chapterTitle}>{sentenceCase(c.title)}</Text>
          </View>
          <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={20} color={colors.muted} />
        </Pressable>
        {expanded ? (
          <View style={s.chapterBody}>
            {c.blocks.map((b, i) => (
              <Block key={i} block={b} s={s} colors={colors} q={q} />
            ))}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <FlatList
        data={chapters}
        keyExtractor={(c) => String(c.number)}
        renderItem={renderChapter}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <View style={s.empty}>
            <Ionicons name="search-outline" size={34} color={colors.muted} />
            <Text style={s.emptyText}>Nothing found. Try another word.</Text>
          </View>
        }
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      />
    </SafeAreaView>
  );
}

// Text with the search word highlighted.
function Hl({ text, q, style, s }) {
  if (!q || !text) return <Text style={style}>{text}</Text>;
  const parts = [];
  const lower = text.toLowerCase();
  let at = 0;
  let idx = lower.indexOf(q);
  while (idx !== -1) {
    if (idx > at) parts.push(text.slice(at, idx));
    parts.push(<Text key={idx} style={s.mark}>{text.slice(idx, idx + q.length)}</Text>);
    at = idx + q.length;
    idx = lower.indexOf(q, at);
  }
  parts.push(text.slice(at));
  return <Text style={style}>{parts}</Text>;
}

function Block({ block: b, s, q }) {
  switch (b.type) {
    case 'heading':
      return <Hl text={b.text} q={q} s={s} style={s.heading} />;
    case 'item':
      return (
        <View style={[s.item, b.level ? { marginLeft: 22 } : null]}>
          <Text style={[s.marker, b.marker !== '•' && s.markerNum]}>{b.marker}</Text>
          <Hl text={b.text} q={q} s={s} style={s.itemText} />
        </View>
      );
    case 'row':
      return (
        <View style={s.row}>
          <Hl text={b.term} q={q} s={s} style={s.term} />
          {b.desc ? <Hl text={b.desc} q={q} s={s} style={s.desc} /> : null}
        </View>
      );
    case 'pre':
      return (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.preBox}>
          <Text style={s.pre}>{b.text}</Text>
        </ScrollView>
      );
    default:
      return <Hl text={b.text} q={q} s={s} style={s.text} />;
  }
}

const makeStyles = (c) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: 20, paddingBottom: 110 },
    subtitle: { fontSize: 14, color: c.secondaryText, marginTop: 6 },

    search: {
      flexDirection: 'row', alignItems: 'center', gap: 8, height: 48, marginTop: 16,
      paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: c.border, backgroundColor: c.card,
    },
    searchInput: { flex: 1, height: '100%', fontSize: 15, color: c.text, paddingVertical: 0 },
    count: { fontSize: 12, fontWeight: '700', letterSpacing: 0.5, color: c.secondaryText, marginTop: 14, marginBottom: 10, marginLeft: 4 },

    card: {
      backgroundColor: c.card, borderRadius: 18, borderWidth: 1, borderColor: c.border,
      marginBottom: 10, overflow: 'hidden',
    },
    chapterHead: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
    chapterIcon: {
      width: 38, height: 38, borderRadius: 12, backgroundColor: c.secondaryBackground,
      alignItems: 'center', justifyContent: 'center',
    },
    chapterNumber: { fontSize: 11, fontWeight: '800', letterSpacing: 1, color: c.secondaryText },
    chapterTitle: { fontSize: 16, fontWeight: '700', color: c.text, marginTop: 2 },
    chapterBody: { paddingHorizontal: 16, paddingBottom: 16, paddingTop: 4, gap: 8, borderTopWidth: 1, borderTopColor: c.border },

    heading: { fontSize: 13, fontWeight: '800', letterSpacing: 0.6, color: c.text, marginTop: 12 },
    text: { fontSize: 14, lineHeight: 21, color: c.text },
    item: { flexDirection: 'row', gap: 8 },
    marker: { width: 14, fontSize: 14, lineHeight: 21, color: c.secondaryText, textAlign: 'center' },
    markerNum: { width: 22, fontWeight: '700', textAlign: 'right' },
    itemText: { flex: 1, fontSize: 14, lineHeight: 21, color: c.text },
    row: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 12, backgroundColor: c.secondaryBackground },
    term: { fontSize: 14, fontWeight: '800', color: c.text },
    desc: { fontSize: 14, lineHeight: 20, color: c.secondaryText, marginTop: 2 },
    preBox: { borderRadius: 12, backgroundColor: c.secondaryBackground, padding: 12 },
    pre: {
      fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
      fontSize: 11, lineHeight: 17, color: c.text,
    },
    mark: { backgroundColor: c.warningSoft, color: c.text, fontWeight: '800' },

    empty: { alignItems: 'center', paddingVertical: 40, gap: 10 },
    emptyText: { fontSize: 15, color: c.secondaryText },
  });
