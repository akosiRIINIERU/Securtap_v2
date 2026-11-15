import React, { createContext, useContext, useEffect, useState } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const ThemeContext = createContext(null);

// Shared status colors (same in both themes so meanings never change).
const STATUS = {
  success: '#16A34A',
  successSoft: 'rgba(22,163,74,0.12)',
  warning: '#D97706',
  warningSoft: 'rgba(217,119,6,0.12)',
  danger: '#DC2626',
  dangerSoft: 'rgba(220,38,38,0.12)',
  info: '#2563EB',
  infoSoft: 'rgba(37,99,235,0.12)',
};

const LIGHT = {
  ...STATUS,
  background: '#F5F6F8',
  card: '#FFFFFF',
  input: '#FFFFFF',
  inputBackground: '#FFFFFF',
  text: '#111827',
  secondaryText: '#6B7280',
  secondaryBackground: '#EEF0F3',
  border: '#E5E7EB',
  tabBar: '#FFFFFF',
  primary: '#111111',
  onPrimary: '#FFFFFF',
  muted: '#9CA3AF',
};

const DARK = {
  ...STATUS,
  danger: '#EF4444',
  background: '#0E0F11',
  card: '#1A1C20',
  input: '#22252A',
  inputBackground: '#22252A',
  text: '#F3F4F6',
  secondaryText: '#9CA3AF',
  secondaryBackground: '#24272D',
  border: '#2C3036',
  tabBar: '#15171A',
  primary: '#FFFFFF',
  onPrimary: '#111111',
  muted: '#6B7280',
};

const MODE_KEY = '@securtap_theme_mode'; // 'light' | 'dark' | 'system'
const OLD_DARK_KEY = '@securtap_dark_mode';

export function ThemeProvider({ children }) {
  const system = useColorScheme();
  const [themeMode, setThemeModeState] = useState('light');
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const saved = await AsyncStorage.getItem(MODE_KEY);
        if (saved === 'light' || saved === 'dark' || saved === 'system') {
          setThemeModeState(saved);
        } else if ((await AsyncStorage.getItem(OLD_DARK_KEY)) === 'true') {
          setThemeModeState('dark'); // keep the choice made with the old Dark Mode switch
        }
      } catch (error) {
        console.error('Unable to load theme:', error);
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  const setThemeMode = async (mode) => {
    setThemeModeState(mode);
    try {
      await AsyncStorage.setItem(MODE_KEY, mode);
    } catch (error) {
      console.error('Unable to save theme:', error);
    }
  };

  const darkMode = themeMode === 'dark' || (themeMode === 'system' && system === 'dark');
  const colors = darkMode ? DARK : LIGHT;

  if (!loaded) return null;

  return (
    <ThemeContext.Provider
      value={{
        colors,
        darkMode,
        themeMode,
        setThemeMode,
        // Older screens call setDarkMode(true/false).
        setDarkMode: (value) => setThemeMode(value ? 'dark' : 'light'),
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

// Same as useTheme(), but returns null instead of throwing outside ThemeProvider.
export function useOptionalTheme() {
  return useContext(ThemeContext);
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used inside ThemeProvider');
  return context;
}
