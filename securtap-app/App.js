import { StyleSheet, View, ActivityIndicator } from 'react-native';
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
import AboutUsScreen from './src/screens/AboutUsScreen';
import UserManualScreen from './src/screens/UserManualScreen';
import TeamScreen from './src/screens/TeamScreen';
import OfflinePinsScreen from './src/screens/OfflinePinsScreen';
import { ThemeProvider, useTheme } from './src/context/ThemeContext';
import AppLock from './src/components/AppLock';
import { api } from './src/lib/api';
import { registerForPush, unregisterPush } from './src/lib/notifications';
import { APP_NAME } from './src/constants';
import { LogoMark, TitleLogo } from './src/components/BrandLogo';

const Tab = createBottomTabNavigator();

// Settings tab: the Settings page, plus the pages it opens.
const SettingsStack = createNativeStackNavigator();

function MainAppTabs({ onLogout }) {
  const { colors } = useTheme();

  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        // Tabs slide and fade into each other instead of switching instantly.
        animation: 'shift',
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
          else if (route.name === 'Settings') iconName = 'settings';

          return <Ionicons name={focused ? iconName : `${iconName}-outline`} size={size} color={color} />;
        },
      })}
    >
      <Tab.Screen name="Home" component={DashboardScreen} />
      <Tab.Screen name="Properties" component={PropertiesScreen} />
      <Tab.Screen name="Guests" component={GuestsScreen} />
      <Tab.Screen name="Lock" component={LockManagementScreen} />
      <Tab.Screen
        name="Settings"
        // Leaving the tab closes any Settings sub-page, so tapping Settings always opens
        // the Settings page itself.
        options={{ popToTopOnBlur: true }}
      >
        {() => (
          <SettingsStack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
            <SettingsStack.Screen name="SettingsHome">
              {(props) => <SettingsScreen {...props} onLogout={onLogout} />}
            </SettingsStack.Screen>
            <SettingsStack.Screen name="EntryLogs" component={EntryLogsScreen} />
            <SettingsStack.Screen name="Complaints" component={ComplaintsScreen} />
            <SettingsStack.Screen name="AboutUs" component={AboutUsScreen} />
            <SettingsStack.Screen name="UserManual" component={UserManualScreen} />
            <SettingsStack.Screen name="Team" component={TeamScreen} />
            <SettingsStack.Screen name="OfflinePins" component={OfflinePinsScreen} />
          </SettingsStack.Navigator>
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
