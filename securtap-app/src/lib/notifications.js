import { Platform } from 'react-native';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { api } from './api';

// Show alerts even while the app is open.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

let currentToken = null;

// Expo Go on Android cannot use push notifications (Expo removed it); the real
// build can. Skip quietly there instead of logging a harmless error.
const IN_EXPO_GO = Constants?.executionEnvironment === 'storeClient' || Constants?.appOwnership === 'expo';

// Asks for permission, gets this phone's Expo push token, and saves it so the
// server can notify this admin. Safe to call repeatedly.
export async function registerForPush(userId) {
  try {
    if (!userId || !Device.isDevice || IN_EXPO_GO) {
      return null;
    }

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Lock activity',
        importance: Notifications.AndroidImportance.HIGH,
      });
    }

    let { status } = await Notifications.getPermissionsAsync();

    if (status !== 'granted') {
      ({ status } = await Notifications.requestPermissionsAsync());
    }

    if (status !== 'granted') {
      return null;
    }

    const projectId =
      Constants?.expoConfig?.extra?.eas?.projectId ??
      Constants?.easConfig?.projectId;

    if (!projectId) {
      console.warn(
        'Push notifications need an EAS project ID in app.json (extra.eas.projectId).'
      );
      return null;
    }

    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });

    const { error } = await api.from('admin_push_tokens').upsert(
      {
        admin_id: userId,
        expo_push_token: token,
        device_label: Device.modelName || Platform.OS,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'expo_push_token' }
    );

    if (error) {
      console.error('Saving push token failed:', error.message);
      return null;
    }

    currentToken = token;
    return token;
  } catch (error) {
    console.warn('Push registration failed:', error?.message);
    return null;
  }
}

// Stops notifications for this phone (used on logout or when turned off).
export async function unregisterPush() {
  try {
    if (IN_EXPO_GO) {
      return;
    }

    if (!currentToken && Device.isDevice) {
      // After an app restart the token is not in memory: ask Expo for it again
      // (no permission prompt; it only works if permission was granted before).
      const { status } = await Notifications.getPermissionsAsync();
      const projectId =
        Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId;
      if (status === 'granted' && projectId) {
        currentToken = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
      }
    }

    if (!currentToken) {
      return;
    }

    await api
      .from('admin_push_tokens')
      .delete()
      .eq('expo_push_token', currentToken);

    currentToken = null;
  } catch (error) {
    console.warn('Push unregister failed:', error?.message);
  }
}
