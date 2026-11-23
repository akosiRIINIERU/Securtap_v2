// Small, subtle animations used across the app. Built on React Native's Animated
// (native driver), so they run smoothly without extra libraries. Every animation is
// skipped when the phone's "Remove animations" accessibility setting is on.
import React, { useEffect, useRef } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

let reduceMotion = false;
try {
  Promise.resolve(AccessibilityInfo.isReduceMotionEnabled?.())
    .then((on) => {
      reduceMotion = !!on;
    })
    .catch(() => {});
  AccessibilityInfo.addEventListener?.('reduceMotionChanged', (on) => {
    reduceMotion = !!on;
  });
} catch {
  // Older systems without the setting: keep animations on.
}

export function motionEnabled() {
  return !reduceMotion;
}

// Fades and slides its children in when it first appears. `index` staggers a list
// (only the first few items wait, so scrolling never feels slow).
export function FadeInView({ index = 0, delay = 0, distance = 14, duration = 320, style, children, ...rest }) {
  const enabled = motionEnabled();
  const progress = useRef(new Animated.Value(enabled ? 0 : 1)).current;

  useEffect(() => {
    if (!enabled) return undefined;
    const wait = delay + (index < 8 ? index * 45 : 0);
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration,
      delay: wait,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] });
  return (
    <Animated.View style={[style, { opacity: progress, transform: [{ translateY }] }]} {...rest}>
      {children}
    </Animated.View>
  );
}

// A Pressable that shrinks slightly while pressed, like a physical button.
export function PressableScale({ style, children, scaleTo = 0.97, onPressIn, onPressOut, ...rest }) {
  const scale = useRef(new Animated.Value(1)).current;
  const to = (value) =>
    motionEnabled() &&
    Animated.spring(scale, { toValue: value, useNativeDriver: true, speed: 40, bounciness: 6 }).start();

  return (
    <Pressable
      {...rest}
      onPressIn={(e) => {
        to(scaleTo);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        to(1);
        onPressOut?.(e);
      }}
    >
      {(state) => (
        <Animated.View style={[typeof style === 'function' ? style(state) : style, { transform: [{ scale }] }]}>
          {typeof children === 'function' ? children(state) : children}
        </Animated.View>
      )}
    </Pressable>
  );
}

// The lock icon: pops with a small twist when the lock state changes, and breathes
// gently while the lock is unlocked, so it catches the eye.
export function AnimatedLockIcon({ name, size, color, state }) {
  const pop = useRef(new Animated.Value(1)).current;
  const twist = useRef(new Animated.Value(0)).current;
  const breathe = useRef(new Animated.Value(1)).current;
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!motionEnabled()) return;
    pop.setValue(0.6);
    twist.setValue(state === 'unlocked' ? -1 : 1);
    Animated.parallel([
      Animated.spring(pop, { toValue: 1, useNativeDriver: true, speed: 14, bounciness: 14 }),
      Animated.timing(twist, { toValue: 0, duration: 420, easing: Easing.out(Easing.back(3)), useNativeDriver: true }),
    ]).start();
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (state !== 'unlocked' || !motionEnabled()) {
      breathe.setValue(1);
      return undefined;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breathe, { toValue: 1.12, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(breathe, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  const rotate = twist.interpolate({ inputRange: [-1, 1], outputRange: ['-18deg', '18deg'] });
  return (
    <Animated.View style={{ transform: [{ scale: Animated.multiply(pop, breathe) }, { rotate }] }}>
      <Ionicons name={name} size={size} color={color} />
    </Animated.View>
  );
}

// A status dot with a soft ripple, for "Online".
export function PulseDot({ color, size = 8, active = true, style }) {
  const ripple = useRef(new Animated.Value(0)).current;
  // Worked out on every render, so a lock that comes online later starts pulsing.
  const on = active && motionEnabled();

  useEffect(() => {
    if (!on) return undefined;
    ripple.setValue(0);
    const loop = Animated.loop(
      Animated.timing(ripple, { toValue: 1, duration: 1600, easing: Easing.out(Easing.quad), useNativeDriver: true })
    );
    loop.start();
    return () => loop.stop();
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps

  const dot = { width: size, height: size, borderRadius: size / 2, backgroundColor: color };
  return (
    <Animated.View style={[{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style]}>
      {on ? (
        <Animated.View
          style={[
            dot,
            {
              position: 'absolute',
              opacity: ripple.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0] }),
              transform: [{ scale: ripple.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }],
            },
          ]}
        />
      ) : null}
      <Animated.View style={dot} />
    </Animated.View>
  );
}
