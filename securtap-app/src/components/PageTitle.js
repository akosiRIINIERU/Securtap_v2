import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';

// One heading style for every page (DASHBOARD, PROPERTY, GUESTS, ...), so all
// screens share the same font, size and spacing.
export function PageTitle({ children, style, ...props }) {
  const { colors } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      numberOfLines={1}
      adjustsFontSizeToFit
      style={[styles.title, { color: colors.text }, style]}
      {...props}
    >
      {children}
    </Text>
  );
}

// Round back arrow shown before the title on pushed pages.
export function BackButton({ onPress }) {
  const { colors } = useTheme();
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.back, { backgroundColor: colors.secondaryBackground }]}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      accessibilityRole="button"
      accessibilityLabel="Go back"
    >
      <Ionicons name="arrow-back" size={22} color={colors.text} />
    </TouchableOpacity>
  );
}

// Back arrow + title in one row.
export function PageTitleRow({ title, onBack, right }) {
  return (
    <View style={styles.row}>
      {onBack ? <BackButton onPress={onBack} /> : null}
      <PageTitle style={{ flex: 1 }}>{title}</PageTitle>
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  title: {
    fontSize: 28,
    fontWeight: '800',
    letterSpacing: 1.5,
    lineHeight: 40, // same height as the back button, so titles line up with or without one
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
