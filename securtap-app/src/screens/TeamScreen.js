import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { api, getErrorMessage } from '../lib/api';
import { useTheme } from '../context/ThemeContext';
import { ORGANIZATION_NAME } from '../constants';
import { PageTitleRow } from '../components/PageTitle';
import { setCachedRole } from '../lib/useRole';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function formatDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
}

const ROLE_INFO = {
  owner: 'Everything, including admin accounts, removing properties and locks, deleting records and logs, and data retention.',
  staff: 'Day-to-day work: guests, check-in and check-out, PINs, lock and unlock, complaints.',
};

// Settings > Admin accounts. Everyone listed here shares the same properties, locks and
// guests. Only invited emails can sign up. Owners manage this list; staff can only view it.
export default function TeamScreen({ navigation }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [team, setTeam] = useState({ members: [], invites: [], you: null });
  const [inviteRole, setInviteRole] = useState('staff');
  const isOwner = team.you?.role === 'owner';
  // "Confirm with your password" window for sensitive changes (the server checks it).
  const [confirm, setConfirm] = useState(null); // { title, message, action, destructive, run(password) }
  const [password, setPassword] = useState('');
  const [confirmError, setConfirmError] = useState('');
  const [confirming, setConfirming] = useState(false);

  function askPassword(options) {
    setPassword('');
    setConfirmError('');
    setConfirm(options);
  }

  async function submitPassword() {
    if (!password) {
      setConfirmError('Enter your password.');
      return;
    }
    setConfirming(true);
    const message = await confirm.run(password);
    setConfirming(false);
    if (message) {
      setConfirmError(message); // wrong password etc.: keep the window open
    } else {
      setConfirm(null);
      setPassword('');
    }
  }
  const apply = useCallback((data) => {
    setTeam(data);
    if (data?.you) setCachedRole(data.you.id, data.you.role);
  }, []);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await api.get('/api/auth/team/');
    if (error) {
      Alert.alert('Could not load admin accounts', getErrorMessage(error));
    } else {
      apply(data);
    }
    setLoading(false);
    setRefreshing(false);
  }, [apply]);

  useEffect(() => {
    load();
  }, [load]);

  async function invite() {
    const clean = email.trim().toLowerCase();
    if (!EMAIL.test(clean)) {
      Alert.alert('Invite admin', 'Enter a valid email address.');
      return;
    }
    if (inviteRole === 'owner') {
      askPassword({
        title: 'Invite as Owner?',
        message: `${clean} will be able to do everything, including removing accounts. Confirm with your password.`,
        action: 'Send invitation',
        run: (pw) => sendInvite(clean, pw),
      });
      return;
    }
    const problem = await sendInvite(clean);
    if (problem) Alert.alert('Could not invite', problem);
  }

  // Returns an error message, or null when done.
  async function sendInvite(clean, pw) {
    setBusy(true);
    const { data, error } = await api.post('/api/auth/team/', { email: clean, role: inviteRole, password: pw });
    setBusy(false);
    if (error) return getErrorMessage(error);
    finishInvite(clean, data);
    return null;
  }

  function finishInvite(clean, data) {
    apply(data);
    setEmail('');
    setInviteRole('staff');
    if (data.restored) {
      Alert.alert('Access restored', `${clean} can sign in again with their old password (or use Forgot password).`);
    } else {
      Alert.alert(
        'Invitation sent',
        data.emailed === false
          ? `${clean} can now sign up. The invitation email could not be sent, so tell them yourself: install SecurTap, tap Sign Up and use this email.`
          : `We emailed ${clean}. They install SecurTap, tap Sign Up and use this email address.`
      );
    }
  }

  function removeMember(member) {
    askPassword({
      title: 'Remove account?',
      message: `${member.full_name || member.email}${member.role === 'owner' ? ' (Owner)' : ''} will be signed out and can no longer open ${ORGANIZATION_NAME}'s properties, locks or guests. You can invite them again later.`,
      action: 'Remove',
      destructive: true,
      run: async (pw) => {
        const { data, error } = await api.del('/api/auth/team/', { userId: member.id, password: pw });
        if (error) return getErrorMessage(error);
        apply(data);
        return null;
      },
    });
  }

  async function cancelInvite(invite) {
    const { data, error } = await api.del('/api/auth/team/', { email: invite.email });
    if (error) Alert.alert('Could not cancel', getErrorMessage(error));
    else apply(data);
  }

  function confirmRole(member, role) {
    const name = member.is_you ? 'You' : member.full_name || member.email;
    askPassword({
      title: role === 'owner' ? 'Make Owner?' : 'Make Staff?',
      message: role === 'owner'
        ? `${name} will be able to do everything, including removing accounts.`
        : `${name} will only do day-to-day work (no removing, deleting or managing admins).`,
      action: role === 'owner' ? 'Make Owner' : 'Make Staff',
      run: async (pw) => {
        const { data, error } = await api.patch('/api/auth/team/', { userId: member.id, role, password: pw });
        if (error) return getErrorMessage(error);
        apply(data);
        return null;
      },
    });
  }


  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <ScrollView
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
      >
        <PageTitleRow
          title="ADMIN ACCOUNTS"
          onBack={navigation?.canGoBack?.() ? () => navigation.goBack() : undefined}
        />

        <View style={s.banner}>
          <Ionicons name="business-outline" size={20} color={colors.onPrimary} />
          <Text style={s.bannerText}>
            Every admin below shares the same {ORGANIZATION_NAME} properties, locks, guests and logs, and gets the
            same alerts. Only invited emails can create an account.
          </Text>
        </View>

        {team.you ? (
          <View style={[s.card, s.cardPad, { marginTop: 14 }]}>
            <Text style={s.rowTitle}>You are {isOwner ? 'an Owner' : 'Staff'}</Text>
            <Text style={s.hint}>{ROLE_INFO[isOwner ? 'owner' : 'staff']}</Text>
            {!isOwner ? (
              <Text style={s.hint}>Only owners can invite, remove or change admins.</Text>
            ) : null}
          </View>
        ) : null}

        {isOwner ? <>
        <Text style={s.section}>INVITE AN ADMIN</Text>
        <View style={[s.card, s.cardPad]}>
          <TextInput
            style={s.input}
            value={email}
            onChangeText={setEmail}
            placeholder="name@example.com"
            placeholderTextColor={colors.secondaryText}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            editable={!busy}
            returnKeyType="send"
            onSubmitEditing={invite}
          />
          <View style={s.segment}>
            {['staff', 'owner'].map((r) => (
              <Pressable
                key={r}
                onPress={() => setInviteRole(r)}
                style={[s.segmentItem, inviteRole === r && s.segmentActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: inviteRole === r }}
              >
                <Text style={[s.segmentText, inviteRole === r && s.segmentTextActive]}>
                  {r === 'owner' ? 'Owner' : 'Staff'}
                </Text>
              </Pressable>
            ))}
          </View>
          <Text style={s.hint}>{ROLE_INFO[inviteRole]}</Text>
          <Pressable style={[s.button, busy && { opacity: 0.7 }]} onPress={invite} disabled={busy} accessibilityRole="button">
            {busy ? <ActivityIndicator color={colors.onPrimary} /> : (
              <>
                <Ionicons name="person-add-outline" size={18} color={colors.onPrimary} />
                <Text style={s.buttonText}>Send invitation</Text>
              </>
            )}
          </Pressable>
          <Text style={s.hint}>They get an email, install the app, tap Sign Up and use that exact email address.</Text>
        </View>
        </> : null}

        <Text style={s.section}>ADMINS ({team.members.length})</Text>
        {loading ? (
          <ActivityIndicator color={colors.text} style={{ marginTop: 16 }} />
        ) : (
          <View style={s.card}>
            {team.members.map((m, i) => (
              <View key={m.id} style={[s.row, i < team.members.length - 1 && s.rowBorder]}>
                <View style={s.avatar}>
                  <Text style={s.avatarText}>{(m.full_name || m.email || '?')[0].toUpperCase()}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={s.rowTitle} numberOfLines={1}>
                    {m.full_name || m.email}{m.is_you ? '  (you)' : ''}
                  </Text>
                  <Text style={s.rowSubtitle} numberOfLines={1}>
                    {m.full_name ? `${m.email} · ` : ''}since {formatDate(m.created_at)}
                  </Text>
                  {isOwner ? (
                    // Owners only: change the role or remove this account (owners included).
                    <View style={s.memberActions}>
                      <Pressable
                        style={s.memberAction}
                        onPress={() => confirmRole(m, m.role === 'owner' ? 'staff' : 'owner')}
                        accessibilityRole="button"
                        accessibilityLabel={`${m.role === 'owner' ? 'Make staff' : 'Make owner'}: ${m.email}`}
                      >
                        <Ionicons name="swap-horizontal" size={14} color={colors.text} />
                        <Text style={s.memberActionText}>{m.role === 'owner' ? 'Make Staff' : 'Make Owner'}</Text>
                      </Pressable>
                      {!m.is_you ? (
                        <Pressable
                          style={[s.memberAction, s.removeAction]}
                          onPress={() => removeMember(m)}
                          accessibilityRole="button"
                          accessibilityLabel={`Remove account ${m.email}`}
                        >
                          <Ionicons name="trash-outline" size={14} color="#b42318" />
                          <Text style={[s.memberActionText, { color: '#b42318' }]}>Remove</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}
                </View>
                <View style={[s.roleBadge, m.role === 'owner' && s.roleOwner, { alignSelf: 'flex-start', marginTop: 4 }]}>
                  <Text style={[s.roleText, m.role === 'owner' && s.roleOwnerText]}>
                    {m.role === 'owner' ? 'OWNER' : 'STAFF'}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        )}

        {team.invites.length ? (
          <>
            <Text style={s.section}>WAITING TO SIGN UP ({team.invites.length})</Text>
            <View style={s.card}>
              {team.invites.map((inv, i) => (
                <View key={inv.email} style={[s.row, i < team.invites.length - 1 && s.rowBorder]}>
                  <View style={[s.avatar, { backgroundColor: colors.secondaryBackground }]}>
                    <Ionicons name="mail-outline" size={18} color={colors.text} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={s.rowTitle} numberOfLines={1}>{inv.email}</Text>
                    <Text style={s.rowSubtitle}>
                      Invited as {inv.role === 'owner' ? 'Owner' : 'Staff'} · {formatDate(inv.created_at)}
                    </Text>
                  </View>
                  {isOwner ? <Pressable
                    onPress={() => cancelInvite(inv)}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel={`Cancel invitation for ${inv.email}`}
                  >
                    <Ionicons name="close-circle-outline" size={22} color={colors.secondaryText} />
                  </Pressable> : null}
                </View>
              ))}
            </View>
          </>
        ) : null}
      </ScrollView>

      <Modal visible={!!confirm} transparent animationType="fade" onRequestClose={() => !confirming && setConfirm(null)}>
        <KeyboardAvoidingView style={s.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={s.dialog}>
            <View style={s.dialogIcon}>
              <Ionicons name="shield-checkmark-outline" size={26} color={confirm?.destructive ? '#b42318' : colors.text} />
            </View>
            <Text style={s.dialogTitle}>{confirm?.title}</Text>
            <Text style={s.dialogText}>{confirm?.message}</Text>
            <Text style={s.dialogLabel}>Your password</Text>
            <TextInput
              style={s.input}
              value={password}
              onChangeText={(t) => { setPassword(t); setConfirmError(''); }}
              placeholder="Enter your password to confirm"
              placeholderTextColor={colors.secondaryText}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              editable={!confirming}
              returnKeyType="done"
              onSubmitEditing={submitPassword}
            />
            {confirmError ? <Text style={s.dialogError}>{confirmError}</Text> : null}
            <View style={s.dialogButtons}>
              <Pressable style={s.dialogCancel} onPress={() => setConfirm(null)} disabled={confirming}>
                <Text style={s.dialogCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={[s.dialogConfirm, confirm?.destructive && { backgroundColor: '#b42318' }, confirming && { opacity: 0.7 }]}
                onPress={submitPassword}
                disabled={confirming}
                accessibilityRole="button"
              >
                {confirming ? <ActivityIndicator color="#fff" /> : (
                  <Text style={[s.dialogConfirmText, confirm?.destructive && { color: '#fff' }]}>{confirm?.action}</Text>
                )}
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const makeStyles = (c) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: 20, paddingBottom: 110 },
    banner: {
      flexDirection: 'row', gap: 10, alignItems: 'flex-start', padding: 14, borderRadius: 16,
      backgroundColor: c.primary, marginTop: 4,
    },
    bannerText: { flex: 1, color: c.onPrimary, fontSize: 14, lineHeight: 20, fontWeight: '600' },
    section: { fontSize: 12, fontWeight: '800', letterSpacing: 1, color: c.secondaryText, marginTop: 24, marginBottom: 8, marginLeft: 4 },
    card: { backgroundColor: c.card, borderRadius: 18, borderWidth: 1, borderColor: c.border, overflow: 'hidden' },
    cardPad: { padding: 14 },
    input: {
      height: 50, borderRadius: 12, borderWidth: 1, borderColor: c.border, backgroundColor: c.input,
      color: c.text, paddingHorizontal: 14, fontSize: 16,
    },
    button: {
      flexDirection: 'row', gap: 8, height: 50, borderRadius: 12, backgroundColor: c.primary,
      alignItems: 'center', justifyContent: 'center', marginTop: 10,
    },
    buttonText: { color: c.onPrimary, fontSize: 16, fontWeight: '800' },
    hint: { fontSize: 13, color: c.secondaryText, marginTop: 10, lineHeight: 18 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 62 },
    rowBorder: { borderBottomWidth: 1, borderBottomColor: c.border },
    avatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: c.primary, alignItems: 'center', justifyContent: 'center' },
    avatarText: { color: c.onPrimary, fontSize: 16, fontWeight: '800' },
    rowTitle: { fontSize: 15.5, fontWeight: '700', color: c.text },
    rowSubtitle: { fontSize: 13, color: c.secondaryText, marginTop: 2 },
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 20 },
    dialog: { backgroundColor: c.card, borderRadius: 20, padding: 20, borderWidth: 1, borderColor: c.border },
    dialogIcon: {
      width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center',
      backgroundColor: c.secondaryBackground, marginBottom: 12,
    },
    dialogTitle: { fontSize: 20, fontWeight: '800', color: c.text },
    dialogText: { fontSize: 14.5, color: c.secondaryText, marginTop: 6, lineHeight: 20 },
    dialogLabel: { fontSize: 13, fontWeight: '700', color: c.text, marginTop: 16, marginBottom: 6 },
    dialogError: { color: '#b42318', fontSize: 13.5, fontWeight: '600', marginTop: 8 },
    dialogButtons: { flexDirection: 'row', gap: 10, marginTop: 18 },
    dialogCancel: {
      flex: 1, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
      borderWidth: 1, borderColor: c.border,
    },
    dialogCancelText: { fontSize: 15, fontWeight: '700', color: c.text },
    dialogConfirm: { flex: 1, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: c.primary },
    dialogConfirmText: { fontSize: 15, fontWeight: '800', color: c.onPrimary },
    memberActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 9 },
    memberAction: {
      flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6,
      borderRadius: 9, borderWidth: 1, borderColor: c.border,
    },
    removeAction: { borderColor: '#b42318', backgroundColor: 'rgba(180,35,24,0.07)' },
    memberActionText: { fontSize: 13, fontWeight: '700', color: c.text },
    roleBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, backgroundColor: c.secondaryBackground },
    roleOwner: { backgroundColor: c.primary },
    roleText: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.5, color: c.secondaryText },
    roleOwnerText: { color: c.onPrimary },
    segment: {
      flexDirection: 'row', gap: 6, padding: 4, borderRadius: 12, marginTop: 10,
      backgroundColor: c.secondaryBackground,
    },
    segmentItem: { flex: 1, height: 38, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
    segmentActive: { backgroundColor: c.card },
    segmentText: { fontSize: 14, fontWeight: '700', color: c.secondaryText },
    segmentTextActive: { color: c.text },
  });
