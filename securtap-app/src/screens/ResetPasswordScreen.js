import React, { useState } from 'react';
import { Alert } from 'react-native';
import { api, getErrorMessage } from '../lib/api';
import { APP_NAME } from '../constants';
import {
  AuthField,
  AuthScreen,
  InfoNote,
  PrimaryButton,
} from '../components/AuthLayout';

export default function ResetPasswordScreen({ onPasswordUpdated }) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const handleUpdatePassword = async () => {
    if (!password || !confirmPassword) {
      Alert.alert(
        'Missing Information',
        'Please enter your new password twice.'
      );
      return;
    }

    if (password.length < 8) {
      Alert.alert(
        'Password Too Short',
        'Your password must contain at least 8 characters.'
      );
      return;
    }

    if (password !== confirmPassword) {
      Alert.alert(
        'Passwords Do Not Match',
        'Please make sure both password fields are the same.'
      );
      return;
    }

    try {
      setLoading(true);

      const { error } = await api.auth.updateUser({
        password,
      });

      if (error) {
        Alert.alert(
          'Password Reset Failed',
          getErrorMessage(error)
        );
        return;
      }

      Alert.alert(
        'Password Updated',
        `Your ${APP_NAME} password has been changed successfully.`,
        [
          {
            text: 'Continue',
            onPress: () => {
              if (onPasswordUpdated) {
                onPasswordUpdated();
              }
            },
          },
        ]
      );
    } catch (error) {
      Alert.alert(
        'Reset Error',
        getErrorMessage(error)
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthScreen
      compactHero
      title="Choose a new password"
      subtitle={`Create a new password for your ${APP_NAME} admin account.`}
    >
      <AuthField
        label="New Password"
        icon="lock-closed-outline"
        placeholder="At least 8 characters"
        value={password}
        onChangeText={setPassword}
        secure
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="new-password"
        textContentType="newPassword"
        editable={!loading}
      />

      <AuthField
        label="Confirm New Password"
        icon="shield-checkmark-outline"
        placeholder="Enter it again"
        value={confirmPassword}
        onChangeText={setConfirmPassword}
        secure
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="newPassword"
        returnKeyType="go"
        onSubmitEditing={handleUpdatePassword}
        editable={!loading}
      />

      <PrimaryButton
        label="Update Password"
        onPress={handleUpdatePassword}
        loading={loading}
      />

      <InfoNote icon="key-outline">
        Your password must contain at least 8 characters.
      </InfoNote>
    </AuthScreen>
  );
}
