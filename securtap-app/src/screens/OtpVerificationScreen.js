import React, { useMemo, useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native';
import { api, getErrorMessage } from '../lib/api';
import { APP_NAME } from '../constants';
import { useTheme } from '../context/ThemeContext';
import {
  AuthScreen,
  InfoNote,
  PrimaryButton,
  TextLink,
} from '../components/AuthLayout';

// type: 'signup' (confirm a new account) or 'recovery' (forgot password).
export default function OtpVerificationScreen({
  email,
  type = 'signup',
  onVerified,
  onBackToSignUp,
  backLabel = 'Back to Registration',
}) {
  const isRecovery = type === 'recovery';
  const [token, setToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const verifyCode = async () => {
    const cleanToken = token.trim();
    const cleanEmail = (email || '').trim().toLowerCase();

    if (!cleanEmail) {
      Alert.alert(
        'Missing Email',
        'Your email address is missing. Return to registration and try again.'
      );
      return;
    }

    if (!/^\d{6}$/.test(cleanToken)) {
      Alert.alert(
        'Invalid Code',
        'Please enter the six-digit code sent to your email.'
      );
      return;
    }

    setLoading(true);

    try {
      const { data, error } = await api.auth.verifyOtp({
        email: cleanEmail,
        token: cleanToken,
        type,
      });

      if (error) {
        Alert.alert(
          'Verification Failed',
          getErrorMessage(error)
        );
        return;
      }

      if (!data?.user) {
        Alert.alert(
          'Verification Incomplete',
          'The server did not return a verified account. Please try again.'
        );
        return;
      }

      if (!isRecovery) {
        Alert.alert(
          'Email Verified',
          `Your ${APP_NAME} email has been verified successfully.`
        );
      }

      // Let App.js update its authentication screen.
      // The auth-state listener in App.js picks up the new session.
      if (typeof onVerified === 'function') {
        onVerified(data);
      }
    } catch (error) {
      console.error('OTP verification error:', error);

      Alert.alert(
        'Verification Error',
        getErrorMessage(error)
      );
    } finally {
      setLoading(false);
    }
  };

  const resendCode = async () => {
    const cleanEmail = (email || '').trim().toLowerCase();

    if (!cleanEmail) {
      Alert.alert(
        'Missing Email',
        'Return to registration and enter your email again.'
      );
      return;
    }

    setResending(true);

    try {
      const { error } = await api.auth.resend({
        type,
        email: cleanEmail,
      });

      if (error) {
        Alert.alert(
          'Unable to Resend',
          getErrorMessage(error)
        );
        return;
      }

      setToken('');

      Alert.alert(
        'New Code Requested',
        'Check your inbox and spam folder. Use the latest code you receive.'
      );
    } catch (error) {
      console.error('Resend OTP error:', error);

      Alert.alert(
        'Resend Error',
        getErrorMessage(error)
      );
    } finally {
      setResending(false);
    }
  };

  const busy = loading || resending;

  return (
    <AuthScreen
      compactHero
      title={isRecovery ? 'Reset your password' : 'Verify your email'}
      subtitle={isRecovery
        ? 'Enter the 6-digit reset code we sent to'
        : 'Enter the 6-digit verification code we sent to'}
    >
      <Text style={styles.email}>{email}</Text>

      <TextInput
        style={styles.otpInput}
        value={token}
        onChangeText={(value) =>
          setToken(value.replace(/\D/g, '').slice(0, 6))
        }
        placeholder="••••••"
        placeholderTextColor={colors.muted}
        keyboardType="number-pad"
        maxLength={6}
        autoFocus
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        returnKeyType="done"
        onSubmitEditing={verifyCode}
        editable={!busy}
        accessibilityLabel="Six-digit email verification code"
      />

      <PrimaryButton
        label={isRecovery ? 'Continue' : 'Verify Account'}
        onPress={verifyCode}
        loading={loading}
        disabled={resending || token.length !== 6}
      />

      <View style={styles.row}>
        <Text style={styles.muted}>Didn't receive the code?</Text>
        <TextLink label="Resend" onPress={resendCode} loading={resending} disabled={busy} />
      </View>

      <InfoNote icon="time-outline">
        Use the latest code. It expires in 15 minutes. Check your spam folder if you can't find it.
      </InfoNote>

      <TextLink
        label={backLabel}
        icon="arrow-back-outline"
        onPress={onBackToSignUp}
        disabled={busy}
      />
    </AuthScreen>
  );
}

const makeStyles = (c) => StyleSheet.create({
  email: {
    fontSize: 15,
    fontWeight: '800',
    color: c.text,
    marginTop: -8,
  },
  otpInput: {
    height: 64,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: c.border,
    backgroundColor: c.secondaryBackground,
    fontSize: 28,
    fontWeight: '800',
    letterSpacing: 14,
    textAlign: 'center',
    color: c.text,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  muted: { color: c.secondaryText, fontSize: 14 },
});
