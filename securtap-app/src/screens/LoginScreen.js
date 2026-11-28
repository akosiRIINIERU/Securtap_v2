import React, { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';

import {
  api,
  getErrorMessage,
} from '../lib/api';
import OtpVerificationScreen from './OtpVerificationScreen';
import {
  AuthField,
  AuthScreen,
  InfoNote,
  PrimaryButton,
  SwitchRow,
  TextLink,
} from '../components/AuthLayout';

export default function LoginScreen({
  onLoginSuccess,
  onSignUp,
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [forgotLoading, setForgotLoading] = useState(false);
  // { email, type } while the user enters an emailed code
  // (type 'recovery' for a password reset, 'signup' for an unverified account).
  const [codeStep, setCodeStep] = useState(null);

  // Sign-in lock: after 5 wrong passwords the server locks sign-in for at least a minute
  // (longer if it keeps happening). The server enforces it; this only shows the countdown.
  const [lockedUntil, setLockedUntil] = useState(0);
  const [lockedEmail, setLockedEmail] = useState('');
  const [now, setNow] = useState(Date.now());
  // The lock is per account: typing another email clears the countdown (the server decides anyway).
  const sameEmail = email.trim().toLowerCase() === lockedEmail;
  const secondsLeft = sameEmail ? Math.max(0, Math.ceil((lockedUntil - now) / 1000)) : 0;
  const locked = secondsLeft > 0;

  useEffect(() => {
    if (!lockedUntil) return undefined;
    const timer = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= lockedUntil) {
        clearInterval(timer);
        setLockedUntil(0);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [lockedUntil]);

  const countdown = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;

  // =========================
  // LOGIN
  // =========================

  const handleLogin = async () => {
    const cleanEmail = email.trim().toLowerCase();

    if (locked) return;

    if (!cleanEmail || !password) {
      Alert.alert(
        'Missing Information',
        'Please enter your email and password.'
      );
      return;
    }

    try {
      setLoading(true);

      const { data, error } =
        await api.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });

      if (error) {
        console.error('Login error:', error);

        if (error.code === 'email_not_confirmed') {
          // The server emailed a fresh code; verifying it signs the user in.
          Alert.alert('Verify Your Email', getErrorMessage(error));
          setCodeStep({ email: cleanEmail, type: 'signup' });
          return;
        }

        if (error.code === 'login_locked' || (error.status === 429 && error.retryAfter)) {
          const t = Date.now();
          setNow(t);
          setLockedUntil(t + (error.retryAfter || 60) * 1000);
          setLockedEmail(cleanEmail);
          setPassword('');
          Alert.alert('Sign-in Locked', getErrorMessage(error));
          return;
        }

        Alert.alert(
          'Login Failed',
          getErrorMessage(error)
        );

        return;
      }

      if (data?.session) {
        onLoginSuccess(data.session);
      }
    } catch (error) {
      console.error('Unexpected login error:', error);

      Alert.alert(
        'Login Error',
        getErrorMessage(error)
      );
    } finally {
      setLoading(false);
    }
  };

  // =========================
  // FORGOT PASSWORD
  // =========================

  
const handleForgotPassword = async () => {
  const cleanEmail = email.trim().toLowerCase();

  if (!cleanEmail) {
    Alert.alert(
      'Enter Your Email',
      'Please enter your email address in the email field first.'
    );
    return;
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    Alert.alert(
      'Invalid Email',
      'Please enter a valid email address.'
    );
    return;
  }

  try {
    setForgotLoading(true);

    const { error } = await api.auth.resetPasswordForEmail(cleanEmail);

    if (error) {
      console.error('Password recovery error:', error);

      Alert.alert(
        'Unable to Send Reset Email',
        getErrorMessage(error)
      );
      return;
    }

    Alert.alert(
      'Reset Code Requested',
      `If an account exists for ${cleanEmail}, we emailed a 6-digit code. Enter it on the next screen to choose a new password.`
    );
    setCodeStep({ email: cleanEmail, type: 'recovery' });
  } catch (error) {
    console.error('Unexpected password recovery error:', error);

    Alert.alert(
      'Reset Error',
      getErrorMessage(error)
    );
  } finally {
    setForgotLoading(false);
  }
};


  // =========================
  // UI
  // =========================

  if (codeStep) {
    return (
      <OtpVerificationScreen
        email={codeStep.email}
        type={codeStep.type}
        backLabel="Back to Sign In"
        onBackToSignUp={() => setCodeStep(null)}
      />
    );
  }

  const busy = loading || forgotLoading;

  return (
    <AuthScreen
      title="Welcome back"
      subtitle="Login"
      footer={
        <SwitchRow
          label="Don't have an account?"
          linkLabel="Sign Up"
          onPress={onSignUp}
          disabled={busy}
        />
      }
    >
      <AuthField
        label="Email"
        icon="mail-outline"
        placeholder="you@example.com"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        keyboardType="email-address"
        textContentType="emailAddress"
        returnKeyType="next"
        editable={!busy}
      />

      <View>
        <AuthField
          label="Password"
          icon="lock-closed-outline"
          placeholder="Your password"
          value={password}
          onChangeText={setPassword}
          secure
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="password"
          textContentType="password"
          returnKeyType="go"
          onSubmitEditing={handleLogin}
          editable={!busy}
        />
        <TextLink
          label="Forgot password?"
          onPress={handleForgotPassword}
          loading={forgotLoading}
          disabled={busy}
          style={{ alignSelf: 'flex-end', marginTop: 8 }}
        />
      </View>

      {locked ? (
        <InfoNote icon="lock-closed-outline">
          Too many failed attempts. For your security, sign-in is locked. Try again in {countdown}.
        </InfoNote>
      ) : null}

      <PrimaryButton
        label={locked ? `Locked · ${countdown}` : 'Log In'}
        icon={locked ? 'lock-closed' : 'arrow-forward'}
        onPress={handleLogin}
        loading={loading}
        disabled={forgotLoading || locked}
      />
    </AuthScreen>
  );
}
