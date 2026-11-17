// Shared building blocks for the signed-out screens (Login, Sign Up, code
// entry, Reset Password) so they look the same and follow light/dark theme.
import React, { forwardRef, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { LogoMark, TitleLogo } from './BrandLogo';

export function useAuthStyles() {
  const { colors } = useTheme();
  return useMemo(() => makeStyles(colors), [colors]);
}

// Page shell: logo + wordmark on top, then a card holding the form.
export function AuthScreen({ title, subtitle, children, footer, compactHero = false }) {
  const { colors, darkMode } = useTheme();
  const styles = useAuthStyles();

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <StatusBar style={darkMode ? 'light' : 'dark'} />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.hero}>
            <View style={styles.markHalo}>
              <LogoMark size={compactHero ? 54 : 70} color={colors.text} />
            </View>
            <TitleLogo width={compactHero ? 190 : 230} color={colors.text} style={styles.wordmark} />
            <Text style={styles.tagline}>Smart lock & guest access</Text>
          </View>

          <View style={styles.card}>
            {title ? <Text style={styles.title}>{title}</Text> : null}
            {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
            {children}
          </View>

          {footer ? <View style={styles.footer}>{footer}</View> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// Labelled input with a leading icon and optional show/hide for passwords.
export const AuthField = forwardRef(function AuthField(
  { label, icon, secure = false, editable = true, style, inputStyle, ...inputProps },
  ref
) {
  const { colors } = useTheme();
  const styles = useAuthStyles();
  const [focused, setFocused] = useState(false);
  const [hidden, setHidden] = useState(true);

  return (
    <View style={style}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <View
        style={[
          styles.field,
          focused && { borderColor: colors.text },
          !editable && { opacity: 0.6 },
        ]}
      >
        {icon ? <Ionicons name={icon} size={19} color={focused ? colors.text : colors.muted} /> : null}
        <TextInput
          ref={ref}
          style={[styles.input, inputStyle]}
          placeholderTextColor={colors.muted}
          secureTextEntry={secure && hidden}
          editable={editable}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          {...inputProps}
        />
        {secure ? (
          <TouchableOpacity
            onPress={() => setHidden((h) => !h)}
            disabled={!editable}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel={hidden ? 'Show password' : 'Hide password'}
          >
            <Ionicons name={hidden ? 'eye-outline' : 'eye-off-outline'} size={21} color={colors.muted} />
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  );
});

export function PrimaryButton({ label, onPress, loading = false, disabled = false, icon }) {
  const { colors } = useTheme();
  const styles = useAuthStyles();
  const off = loading || disabled;

  return (
    <TouchableOpacity
      style={[styles.primary, off && { opacity: 0.6 }]}
      onPress={onPress}
      disabled={off}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy: loading }}
    >
      {loading ? (
        <ActivityIndicator color={colors.onPrimary} />
      ) : (
        <>
          <Text style={styles.primaryText}>{label}</Text>
          {icon ? <Ionicons name={icon} size={19} color={colors.onPrimary} /> : null}
        </>
      )}
    </TouchableOpacity>
  );
}

export function TextLink({ label, onPress, disabled = false, loading = false, icon, style }) {
  const { colors } = useTheme();
  const styles = useAuthStyles();

  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled || loading}
      style={[styles.link, style]}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      accessibilityRole="button"
    >
      {loading ? (
        <ActivityIndicator size="small" color={colors.text} />
      ) : (
        <>
          {icon ? <Ionicons name={icon} size={16} color={colors.text} /> : null}
          <Text style={styles.linkText}>{label}</Text>
        </>
      )}
    </TouchableOpacity>
  );
}

export function InfoNote({ icon = 'information-circle-outline', children }) {
  const { colors } = useTheme();
  const styles = useAuthStyles();

  return (
    <View style={styles.note}>
      <Ionicons name={icon} size={18} color={colors.secondaryText} />
      <Text style={styles.noteText}>{children}</Text>
    </View>
  );
}

// "Label  Link" row, e.g. "Don't have an account?  Sign Up".
export function SwitchRow({ label, linkLabel, onPress, disabled }) {
  const styles = useAuthStyles();
  return (
    <View style={styles.switchRow}>
      <Text style={styles.switchLabel}>{label}</Text>
      <TextLink label={linkLabel} onPress={onPress} disabled={disabled} style={styles.switchLink} />
    </View>
  );
}

const makeStyles = (c) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: c.background },
    flex: { flex: 1 },
    scroll: {
      flexGrow: 1,
      justifyContent: 'center',
      paddingHorizontal: 20,
      paddingVertical: 28,
    },

    hero: { alignItems: 'center', marginBottom: 24 },
    markHalo: {
      width: 112,
      height: 112,
      borderRadius: 34,
      backgroundColor: c.card,
      borderWidth: 1,
      borderColor: c.border,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: '#000',
      shadowOpacity: 0.08,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
      elevation: 3,
    },
    wordmark: { marginTop: 20 },
    tagline: {
      marginTop: 8,
      fontSize: 13,
      letterSpacing: 1.2,
      textTransform: 'uppercase',
      color: c.secondaryText,
      fontWeight: '600',
    },

    card: {
      width: '100%',
      maxWidth: 440,
      alignSelf: 'center',
      backgroundColor: c.card,
      borderRadius: 24,
      borderWidth: 1,
      borderColor: c.border,
      padding: 22,
      gap: 14,
    },
    title: { fontSize: 24, fontWeight: '800', color: c.text },
    subtitle: { fontSize: 14, lineHeight: 20, color: c.secondaryText, marginTop: -8 },

    label: { fontSize: 13, fontWeight: '700', color: c.text, marginBottom: 7 },
    field: {
      height: 52,
      borderRadius: 14,
      borderWidth: 1.5,
      borderColor: c.border,
      backgroundColor: c.secondaryBackground,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      gap: 10,
    },
    input: { flex: 1, height: '100%', paddingVertical: 0, fontSize: 15, color: c.text },

    primary: {
      height: 54,
      borderRadius: 14,
      backgroundColor: c.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      marginTop: 4,
    },
    primaryText: { color: c.onPrimary, fontSize: 16, fontWeight: '800', letterSpacing: 0.3 },

    link: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: 32,
    },
    linkText: { color: c.text, fontSize: 14, fontWeight: '700' },

    note: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      padding: 12,
      borderRadius: 14,
      backgroundColor: c.secondaryBackground,
    },
    noteText: { flex: 1, fontSize: 12, lineHeight: 18, color: c.secondaryText },

    footer: { marginTop: 20, alignItems: 'center' },
    switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap' },
    switchLabel: { color: c.secondaryText, fontSize: 14 },
    switchLink: { marginLeft: 6 },
  });
