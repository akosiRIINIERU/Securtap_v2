import React from 'react';
import { Image } from 'react-native';
import { useOptionalTheme } from '../context/ThemeContext';

// Transparent, tightly-cropped versions of assets/Logo.png and
// assets/Title_logo.png. They are black-on-transparent, so `tintColor`
// recolours them (white in dark mode, etc.).
const MARK = require('../../assets/logo-mark.png');
const TITLE = require('../../assets/title-logo.png');

const MARK_RATIO = 440 / 748; // width / height
const TITLE_RATIO = 872 / 198; // the new wordmark (from "logo (1).png")

// Works outside ThemeProvider too (e.g. the app's first loading screen).
function useLogoColor(color) {
  const theme = useOptionalTheme();
  return color || theme?.colors.text || '#111111';
}

// The smart-lock icon. `size` is its height.
export function LogoMark({ size = 64, color, style }) {
  const tint = useLogoColor(color);
  return (
    <Image
      source={MARK}
      resizeMode="contain"
      accessibilityRole="image"
      accessibilityLabel="SecurTap logo"
      style={[{ height: size, width: size * MARK_RATIO, tintColor: tint }, style]}
    />
  );
}

// The "SecureTap" wordmark. `width` sets its size.
export function TitleLogo({ width = 220, color, style }) {
  const tint = useLogoColor(color);
  return (
    <Image
      source={TITLE}
      resizeMode="contain"
      accessibilityRole="image"
      accessibilityLabel="SecurTap"
      style={[{ width, height: width / TITLE_RATIO, tintColor: tint }, style]}
    />
  );
}
