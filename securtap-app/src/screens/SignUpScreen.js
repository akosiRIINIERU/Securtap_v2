import React, { useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  SafeAreaView,
  Alert,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { api, getErrorMessage } from '../lib/api';
import { APP_NAME } from '../constants';
import OtpVerificationScreen from './OtpVerificationScreen';

export default function SignUpScreen({
  onBackToLogin,
}) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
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
          'Sign Up Failed',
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
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.card}>
          {/* Logo */}
          <View style={styles.logoBox}>
            <Text style={styles.xText}>✕</Text>
          </View>

          <Text style={styles.brandTitle}>
            {APP_NAME.toUpperCase()}
          </Text>

          <Text style={styles.title}>
            Create Account
          </Text>

          <Text style={styles.subtitle}>
            {`Create your ${APP_NAME} admin account`}
          </Text>

          {/* Full Name */}
          <Text style={styles.label}>
            Full Name
          </Text>

          <View style={styles.inputContainer}>
            <Ionicons
              name="person-outline"
              size={19}
              color="#777"
            />

            <TextInput
              style={styles.input}
              placeholder="Enter your full name"
              placeholderTextColor="#888"
              value={fullName}
              onChangeText={setFullName}
              autoCapitalize="words"
              editable={!loading}
            />
          </View>

          {/* Email address */}
          <Text style={styles.label}>
            Email Address
          </Text>

          <View style={styles.inputContainer}>
            <Ionicons
              name="mail-outline"
              size={19}
              color="#777"
            />

            <TextInput
              style={styles.input}
              placeholder="you@example.com"
              placeholderTextColor="#888"
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!loading}
            />
          </View>

          {/* Password */}
          <Text style={styles.label}>
            Password
          </Text>

          <View style={styles.inputContainer}>
            <Ionicons
              name="lock-closed-outline"
              size={19}
              color="#777"
            />

            <TextInput
              style={styles.input}
              placeholder="Create a password"
              placeholderTextColor="#888"
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!loading}
            />
            <TouchableOpacity
              onPress={() => setShowPassword(!showPassword)}
              disabled={loading}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
            >
              <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={21} color="#777" />
            </TouchableOpacity>
          </View>

          {/* Confirm Password */}
          <Text style={styles.label}>
            Confirm Password
          </Text>

          <View style={styles.inputContainer}>
            <Ionicons
              name="shield-checkmark-outline"
              size={19}
              color="#777"
            />

            <TextInput
              style={styles.input}
              placeholder="Enter password again"
              placeholderTextColor="#888"
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry={!showConfirm}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!loading}
            />
            <TouchableOpacity
              onPress={() => setShowConfirm(!showConfirm)}
              disabled={loading}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel={showConfirm ? 'Hide password' : 'Show password'}
            >
              <Ionicons name={showConfirm ? 'eye-off-outline' : 'eye-outline'} size={21} color="#777" />
            </TouchableOpacity>
          </View>

          <Text style={styles.requirement}>
            Password must contain at least 8 characters.
          </Text>

          {/* Create Account */}
          <TouchableOpacity
            style={[
              styles.signupButton,
              loading && styles.disabledButton,
            ]}
            onPress={handleSignUp}
            disabled={loading}
          >
            {loading ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <Text style={styles.signupButtonText}>
                Create Account
              </Text>
            )}
          </TouchableOpacity>

          {/* Email confirmation information */}
          <View style={styles.infoBox}>
            <Ionicons
              name="information-circle-outline"
              size={20}
              color="#555"
            />

            <Text style={styles.infoText}>
              {`We will email you a confirmation link. Open it to verify your email address; no code entry is needed.`}
            </Text>
          </View>

          {/* Back to Login */}
          <View style={styles.loginRow}>
            <Text style={styles.loginLabel}>
              Already have an account?
            </Text>

            <TouchableOpacity
              onPress={onBackToLogin}
              disabled={loading}
            >
              <Text style={styles.loginLink}>
                Log In
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#ffffff',
  },

  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 24,
  },

  card: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    backgroundColor: '#f5f5f5',
    borderRadius: 24,
    padding: 24,
  },

  logoBox: {
    width: 65,
    height: 65,
    borderRadius: 17,
    backgroundColor: '#111111',
    justifyContent: 'center',
    alignItems: 'center',
    alignSelf: 'center',
    marginBottom: 15,
  },

  xText: {
    color: '#ffffff',
    fontSize: 30,
    fontWeight: '700',
  },

  brandTitle: {
    textAlign: 'center',
    fontSize: 23,
    fontWeight: '800',
    letterSpacing: 2,
    color: '#111111',
  },

  title: {
    textAlign: 'center',
    fontSize: 26,
    fontWeight: '800',
    color: '#111111',
    marginTop: 20,
  },

  subtitle: {
    textAlign: 'center',
    color: '#777777',
    fontSize: 14,
    marginTop: 5,
    marginBottom: 25,
  },

  label: {
    color: '#333333',
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 7,
  },

  inputContainer: {
    height: 52,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#dddddd',
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    marginBottom: 15,
  },

  input: {
    flex: 1,
    height: '100%',
    marginLeft: 10,
    color: '#111111',
    fontSize: 15,
  },

  requirement: {
    color: '#777777',
    fontSize: 12,
    marginTop: -3,
    marginBottom: 18,
  },

  signupButton: {
    height: 52,
    backgroundColor: '#111111',
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },

  disabledButton: {
    opacity: 0.6,
  },

  signupButtonText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '700',
  },

  infoBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#e9e9e9',
    borderRadius: 12,
    padding: 12,
    marginTop: 15,
  },

  infoText: {
    flex: 1,
    color: '#555555',
    fontSize: 12,
    lineHeight: 18,
    marginLeft: 8,
  },

  loginRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 22,
  },

  loginLabel: {
    color: '#666666',
    fontSize: 13,
  },

  loginLink: {
    color: '#111111',
    fontSize: 13,
    fontWeight: '800',
    marginLeft: 5,
  },
});
