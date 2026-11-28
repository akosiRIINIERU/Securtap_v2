import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { FadeInView } from './Motion';

// A PIN shown as one tile per digit, sized to the available width so every digit is
// always visible (a long line of big text gets clipped on Android). PINs longer than
// 8 digits (Tuya offline PINs are often 10) split into two even rows. A new PIN's
// digits pop in one after another.
export default function PinDigits({ pin, dark = false, maxSize = 50 }) {
  const [width, setWidth] = useState(0);
  const digits = String(pin || '').split('');
  const gap = 6;
  const perRow = digits.length > 8 ? Math.ceil(digits.length / 2) : Math.max(1, digits.length);
  const size = width ? Math.max(22, Math.min(maxSize, Math.floor((width - gap * (perRow - 1)) / perRow))) : 0;
  const rows = [];
  for (let i = 0; i < digits.length; i += perRow) rows.push(digits.slice(i, i + perRow));

  return (
    <View
      style={styles.wrap}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessible
      accessibilityRole="text"
      accessibilityLabel={`PIN ${digits.join(' ')}`}
    >
      {size
        ? rows.map((row, r) => (
            <View key={r} style={[styles.row, { gap, marginTop: r ? gap : 0 }]}>
              {row.map((d, i) => (
                <FadeInView
                  key={`${pin}-${r}-${i}`}
                  index={r * perRow + i}
                  delay={40}
                  distance={8}
                  duration={240}
                  style={[
                    styles.tile,
                    {
                      width: size,
                      height: Math.round(size * 1.22),
                      borderRadius: Math.round(size * 0.24),
                      backgroundColor: dark ? 'rgba(255,255,255,0.10)' : 'rgba(17,17,17,0.06)',
                      borderColor: dark ? 'rgba(255,255,255,0.16)' : 'rgba(17,17,17,0.10)',
                    },
                  ]}
                >
                  <Text
                    allowFontScaling={false}
                    style={[styles.digit, { fontSize: Math.round(size * 0.62), color: dark ? '#fff' : '#111' }]}
                  >
                    {d}
                  </Text>
                </FadeInView>
              ))}
            </View>
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch', alignItems: 'center', marginTop: 12 },
  row: { flexDirection: 'row', justifyContent: 'center' },
  tile: { alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  digit: { fontWeight: '900', fontVariant: ['tabular-nums'] },
});
