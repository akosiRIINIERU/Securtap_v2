import { Alert, StyleSheet, View, ActivityIndicator, Text, TouchableOpacity } from 'react-native';
import React, { useEffect, useState } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import LoginScreen from './src/screens/LoginScreen';
import ResetPasswordScreen from './src/screens/ResetPasswordScreen';
import DashboardScreen from './src/screens/DashboardScreen';
import PropertiesScreen from './src/screens/PropertiesScreen';
import GuestsScreen from './src/screens/GuestsScreen';
import LockManagementScreen from './src/screens/LockManagementScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import NetworkStatus from './src/components/NetworkStatus';
import SignUpScreen from './src/screens/SignUpScreen';
import EntryLogsScreen from './src/screens/EntryLogsScreen';
import ComplaintsScreen from './src/screens/ComplaintsScreen';
import { ThemeProvider, useTheme } from './src/context/ThemeContext';
import AppLock from './src/components/AppLock';
import { api } from './src/lib/api';
import { registerForPush, unregisterPush } from './src/lib/notifications';
import { APP_NAME } from './src/constants';
import { LogoMark, TitleLogo } from './src/components/BrandLogo';

const Tab = createBottomTabNavigator();

const MORE_ITEMS = [
  { route: 'EntryLogs', icon: 'document-text-outline', title: 'Entry Logs', text: 'Every door event: unlocks, denied attempts, alerts' },
  { route: 'Complaints', icon: 'chatbox-ellipses-outline', title: 'Complaints', text: 'Guest concerns from the complaints form' },
  { route: 'Settings', icon: 'settings-outline', title: 'Settings', text: 'Profile, app lock, notifications, data retention, theme' },
];

const MoreStack = createNativeStackNavigator();

function MoreMenuScreen({ navigation, onLogout }) {
  const { colors } = useTheme();

  const confirmLogout = () =>
    Alert.alert('Log out?', `You will need your email and password to sign in to ${APP_NAME} again.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Log Out', style: 'destructive', onPress: onLogout },
    ]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background, padding: 20 }}>
      <TitleLogo width={150} style={{ marginTop: 8, marginBottom: 18 }} />
      <Text style={{ fontSize: 30, fontWeight: '800', color: colors.text }}>More</Text>
      <Text style={{ fontSize: 15, color: colors.secondaryText, marginTop: 4, marginBottom: 20 }}>
        Logs, complaints and account settings
      </Text>
      {MORE_ITEMS.map((item) => (
        <TouchableOpacity
          key={item.route}
          onPress={() => navigation.navigate(item.route)}
          accessibilityRole="button"
          style={{
            backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, padding: 16,
            borderRadius: 18, flexDirection: 'row', alignItems: 'center', marginBottom: 12,
          }}
        >
          <View style={{
            width: 42, height: 42, borderRadius: 13, backgroundColor: colors.secondaryBackground,
            alignItems: 'center', justifyContent: 'center',
          }}>
            <Ionicons name={item.icon} size={22} color={colors.text} />
          </View>
          <View style={{ marginLeft: 14, flex: 1 }}>
            <Text style={{ fontSize: 17, fontWeight: '700', color: colors.text }}>{item.title}</Text>
            <Text style={{ fontSize: 13, color: colors.secondaryText, marginTop: 3 }}>{item.text}</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color={colors.muted} />
        </TouchableOpacity>
      ))}

      <TouchableOpacity
        onPress={confirmLogout}
        accessibilityRole="button"
        style={{
          marginTop: 'auto', marginBottom: 90, height: 54, borderRadius: 16, borderWidth: 1.5,
          borderColor: colors.danger, backgroundColor: colors.dangerSoft,
          flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
        }}
      >
        <Ionicons name="log-out-outline" size={21} color={colors.danger} />
        <Text style={{ color: colors.danger, fontSize: 16, fontWeight: '800' }}>Log Out</Text>
      </TouchableOpacity>
    </View>
  );
}

function MainAppTabs({ onLogout }) {
  const { colors } = useTheme();

  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: colors.text,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: {
          height: 65,
          paddingBottom: 8,
          paddingTop: 6,
          backgroundColor: colors.tabBar,
          borderTopWidth: 1,
          borderTopColor: colors.border,
        },
        tabBarIcon: ({ color, size, focused }) => {
          let iconName = 'ellipse';

          if (route.name === 'Home') iconName = 'home';
          else if (route.name === 'Properties') iconName = 'business';
          else if (route.name === 'Guests') iconName = 'people';
          else if (route.name === 'Lock') iconName = 'lock-closed';
          else if (route.name === 'More') iconName = 'ellipsis-horizontal-circle';

          return <Ionicons name={focused ? iconName : `${iconName}-outline`} size={size} color={color} />;
        },
      })}
    >
      <Tab.Screen name="Home" component={DashboardScreen} />
      <Tab.Screen name="Properties" component={PropertiesScreen} />
      <Tab.Screen name="Guests" component={GuestsScreen} />
      <Tab.Screen name="Lock" component={LockManagementScreen} />
      <Tab.Screen name="More">
        {() => (
          <MoreStack.Navigator screenOptions={{ headerShown: false }}>
            <MoreStack.Screen name="MoreMenu">
              {(props) => <MoreMenuScreen {...props} onLogout={onLogout} />}
            </MoreStack.Screen>
            <MoreStack.Screen name="EntryLogs" component={EntryLogsScreen} />
            <MoreStack.Screen name="Complaints" component={ComplaintsScreen} />
            <MoreStack.Screen name="Settings">
              {() => <SettingsScreen onLogout={onLogout} />}
            </MoreStack.Screen>
          </MoreStack.Navigator>
        )}
      </Tab.Screen>
    </Tab.Navigator>
  );
}

export default function App() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [showSignUp, setShowSignUp] = useState(false);

  useEffect(() => {
    let mounted = true;

    const initializeAuth = async () => {
      try {
        const {
          data: { session: currentSession },
          error,
        } = await api.auth.getSession();

        if (error) {
          console.error('getSession error:', error);
        }

        if (mounted) {
          setSession(currentSession);
          setLoading(false);
        }
      } catch (error) {
        console.error('Auth initialization error:', error);

        if (mounted) {
          setSession(null);
          setLoading(false);
        }
      }
    };

    initializeAuth();

    const {
      data: { subscription },
    } = api.auth.onAuthStateChange((event, newSession) => {
      if (!mounted) {
        return;
      }

      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
        setSession(newSession);
        return;
      }

      if (
        event === 'SIGNED_IN' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'INITIAL_SESSION' ||
        event === 'USER_UPDATED'
      ) {
        setSession(newSession);
        if (newSession) {
          setShowSignUp(false);
        }
        return;
      }

      if (event === 'SIGNED_OUT') {
        setSession(null);
        setIsPasswordRecovery(false);
        setShowSignUp(false);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  // Register this phone for push notifications once signed in.
  useEffect(() => {
    const userId = session?.user?.id;

    if (!userId || isPasswordRecovery) {
      return;
    }

    (async () => {
      try {
        const enabled = await AsyncStorage.getItem('@securtap_notifications');

        if (enabled !== 'false') {
          await registerForPush(userId);
        }
      } catch (error) {
        console.warn('Push setup failed:', error?.message);
      }
    })();
  }, [session?.user?.id, isPasswordRecovery]);

  const handlePasswordUpdated = async () => {
    setIsPasswordRecovery(false);

    try {
      await api.auth.signOut();
    } catch (error) {
      console.error('Sign out after password reset failed:', error);
    }

    setSession(null);
  };

  const handleLogout = async () => {
    try {
      await unregisterPush();

      const { error } = await api.auth.signOut();

      if (error) {
        console.error('Logout error:', error);
      }
    } catch (error) {
      console.error('Logout failed:', error);
    }
  };

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <LogoMark size={96} color="#111111" />
        <TitleLogo width={210} color="#111111" style={{ marginTop: 22 }} />
        <ActivityIndicator size="small" color="#111111" style={{ marginTop: 28 }} />
      </View>
    );
  }

  let content = (
    <LoginScreen
      onLoginSuccess={(newSession) => {
        setSession(newSession);
      }}
      onSignUp={() => {
        setShowSignUp(true);
      }}
    />
  );

  if (isPasswordRecovery) {
    content = (
      <ResetPasswordScreen onPasswordUpdated={handlePasswordUpdated} />
    );
  } else if (session) {
    content = (
      <AppLock>
        <MainAppTabs onLogout={handleLogout} />
      </AppLock>
    );
  } else if (showSignUp) {
    content = (
      <SignUpScreen
        onBackToLogin={() => setShowSignUp(false)}
      />
    );
  }

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <NetworkStatus />
        <NavigationContainer>{content}</NavigationContainer>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#ffffff',
  },
});
