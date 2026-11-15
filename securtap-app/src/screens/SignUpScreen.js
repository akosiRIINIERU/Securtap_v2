import React, { useState } from 'react';
import { Alert } from 'react-native';
import { api, getErrorMessage } from '../lib/api';
import { APP_NAME, ORGANIZATION_NAME } from '../constants';
import OtpVerificationScreen from './OtpVerificationScreen';
import {
  AuthField,
  AuthScreen,
  InfoNote,
  PrimaryButton,
  SwitchRow,
} from '../components/AuthLayout';

export default function SignUpScreen({
  onBackToLogin,
}) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  // Set after a successful sign-up: shows the code entry screen.
  const [pendingEmail, setPendingEmail] = useState('');

  const isValidEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

  const handleSignUp = async () => {
    const cleanName = fullName.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanName) {
      Alert.alert(
        'Missing Name',
        'Please enter your full name.'
      );
      return;
    }

    if (!cleanEmail) {
      Alert.alert(
        'Missing Email',
        'Please enter your email address.'
      );
      return;
    }

    if (!isValidEmail(cleanEmail)) {
      Alert.alert(
        'Invalid Email',
        'Please enter a valid email address.'
      );
      return;
    }

    if (!password) {
      Alert.alert(
        'Missing Password',
        'Please create a password.'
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

    if (!confirmPassword) {
      Alert.alert(
        'Confirm Password',
        'Please enter your password again.'
      );
      return;
    }

    if (password !== confirmPassword) {
      Alert.alert(
        'Passwords Do Not Match',
        'The two passwords must be the same.'
      );
      return;
    }

    setLoading(true);

    try {
      const { data, error } = await api.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: {
            full_name: cleanName,
          },
        },
      });

      if (error) {
        console.error('Sign up error:', error);

        if (error.code === 'email_send_failed') {
          // The account exists; let the user request the code again.
          Alert.alert('Email Not Sent', getErrorMessage(error));
          setPendingEmail(cleanEmail);
          return;
        }

        Alert.alert(
          error.code === 'not_invited' ? 'Invitation Needed' : 'Sign Up Failed',
          getErrorMessage(error)
        );
        return;
      }

      if (data?.user) {
        // A 6-digit code was emailed; verifying it signs the user in.
        setPendingEmail(cleanEmail);
        return;
      }

      Alert.alert(
        'Account Created',
        `Your ${APP_NAME} account is ready. You can sign in now.`
      );
    } catch (error) {
      console.error('Unexpected sign up error:', error);

      Alert.alert(
        'Sign Up Error',
        getErrorMessage(error)
      );
    } finally {
      setLoading(false);
    }
  };

  if (pendingEmail) {
    return (
      <OtpVerificationScreen
        email={pendingEmail}
        type="signup"
        onBackToSignUp={() => setPendingEmail('')}
      />
    );
  }

  return (
    <AuthScreen
      compactHero
      title="Create account"
      subtitle={`${ORGANIZATION_NAME} staff only. Use the email an admin invited (Settings › Admin accounts).`}
      footer={
        <SwitchRow
          label="Already have an account?"
          linkLabel="Log In"
          onPress={onBackToLogin}
          disabled={loading}
        />
      }
    >
      <AuthField
        label="Full Name"
        icon="person-outline"
        placeholder="RenRen Paalam"
        value={fullName}
        onChangeText={setFullName}
        autoCapitalize="words"
        autoComplete="name"
        textContentType="name"
        editable={!loading}
      />

      <AuthField
        label="Email Address"
        icon="mail-outline"
        placeholder="you@example.com"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        textContentType="emailAddress"
        editable={!loading}
      />

      <AuthField
        label="Password"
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
        label="Confirm Password"
        icon="shield-checkmark-outline"
        placeholder="Enter password again"
        value={confirmPassword}
        onChangeText={setConfirmPassword}
        secure
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="newPassword"
        returnKeyType="go"
        onSubmitEditing={handleSignUp}
        editable={!loading}
      />

      <PrimaryButton
        label="Create Account"
        onPress={handleSignUp}
        loading={loading}
      />

      <InfoNote icon="mail-unread-outline">
        We'll send a 6-digit code to your email on the next step to verify your account.
      </InfoNote>
    </AuthScreen>
  );
}
