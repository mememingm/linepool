import { useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { api, apiBase, errorText } from '../lib/api';
import { useLang } from '../lib/i18n';
import { Barcode, Perforation } from '../lib/receipt';
import { sessionKey, useSession, useSignOut } from '../lib/session';
import { F, useColors } from '../lib/theme';
import { Button, Notice } from '../lib/ui';

/** Boarding pass, matching the website login (apps/ownline-web/src/linepool/auth/AuthPage.tsx). */
export default function Login() {
  const c = useColors();
  const { L } = useLang();
  const client = useQueryClient();
  const session = useSession();
  const signOut = useSignOut();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Signed in with an agent or admin account: those belong on the website.
  const wrongKind = !!session.data;

  const submit = async () => {
    if (!email.trim() || !password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const user = await api.login(email.trim(), password);
      client.setQueryData(sessionKey, user);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const field = [styles.input, { color: c.text, borderColor: c.border }];
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
          <View style={[styles.pass, { backgroundColor: c.surface, borderColor: c.border }]}>
            <View style={[styles.band, { backgroundColor: c.ink }]}>
              <Text style={[styles.bandText, { color: c.onInk }]}>OWNLINE · BOARDING PASS</Text>
              <Text style={[styles.bandText, { color: c.stamp }]}>GATE L-01</Text>
            </View>

            <View style={styles.body}>
              <View style={{ gap: 6 }}>
                <Text style={[styles.welcome, { color: c.text }]}>{L('欢迎回来', 'Welcome back')}</Text>
                <Text style={{ color: c.muted, fontSize: 15, lineHeight: 22 }}>{L('登录后查看你的号码、短信与验证码。', 'Sign in to see your numbers, messages and codes.')}</Text>
              </View>

              {wrongKind ? <View style={{ gap: 10 }}>
                <Notice tone="bad" text={L('App 目前只支持买家账号，代理和管理请使用网站。', 'The app supports buyer accounts only; use the website for agent or admin work.')} />
                <Button title={L('退出这个账号', 'Sign out of this account')} kind="plain" onPress={signOut} />
              </View> : null}

              <View style={{ gap: 18 }}>
                <View style={{ gap: 2 }}>
                  <Text style={[styles.label, { color: c.muted }]}>{L('账号', 'ACCOUNT')}</Text>
                  <TextInput style={field} value={email} onChangeText={setEmail} placeholder={L('输入账号或邮箱', 'Account or email')} placeholderTextColor={c.muted}
                    autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" returnKeyType="next" />
                </View>
                <View style={{ gap: 2 }}>
                  <Text style={[styles.label, { color: c.muted }]}>{L('密码', 'PASSWORD')}</Text>
                  <View style={[styles.passwordRow, { borderColor: c.border }]}>
                    <TextInput style={[styles.input, styles.passwordInput, { color: c.text }]} value={password} onChangeText={setPassword}
                      placeholder={L('输入密码', 'Password')} placeholderTextColor={c.muted} secureTextEntry={!reveal}
                      autoComplete="password" textContentType="password" returnKeyType="go" onSubmitEditing={submit} />
                    <Pressable hitSlop={10} onPress={() => setReveal(value => !value)} accessibilityRole="button">
                      <Text style={[styles.reveal, { color: c.muted }]}>{reveal ? L('隐藏', 'HIDE') : L('显示', 'SHOW')}</Text>
                    </Pressable>
                  </View>
                </View>
              </View>

              {error ? <Notice tone="bad" text={error} /> : null}
              <Button title={L('登录', 'Sign in')} arrow onPress={submit} busy={busy} disabled={!email.trim() || !password} />
              <Text style={{ color: c.muted, fontSize: 14, textAlign: 'center' }}>
                {L('没有账户？', 'No account? ')}
                <Text style={[styles.link, { color: c.text }]} onPress={() => { void Linking.openURL(`${apiBase}/register`); }}>
                  {L('去网站注册', 'Sign up on the website')}
                </Text>
              </Text>
            </View>

            <Perforation />

            <View style={styles.stub}>
              <View style={{ flex: 1, gap: 10 }}>
                <Text style={{ color: c.muted, fontSize: 13, lineHeight: 19 }}>
                  {L('使用在网站注册的账号登录。租号、续费和充值请在网站上操作。', 'Use the account you registered on the website. Renting, renewals and top-ups happen on the website.')}
                </Text>
                <Text style={[styles.admit, { color: c.muted }]}>ADMIT ONE · RECEIVE ONLY</Text>
              </View>
              <Barcode />
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, justifyContent: 'center', padding: 16 },
  pass: { borderWidth: 1.5 },
  band: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 18, paddingVertical: 14 },
  bandText: { fontFamily: F.monoBold, fontSize: 11.5, letterSpacing: 2 },
  body: { padding: 20, gap: 24 },
  welcome: { fontSize: 34, fontWeight: '900', letterSpacing: -1 },
  label: { fontFamily: F.mono, fontSize: 11, letterSpacing: 1.6 },
  input: { minHeight: 46, fontSize: 17, borderBottomWidth: 1.5, paddingHorizontal: 0 },
  passwordRow: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1.5 },
  passwordInput: { flex: 1, borderBottomWidth: 0 },
  reveal: { fontFamily: F.mono, fontSize: 11, letterSpacing: 1.2, paddingLeft: 12 },
  link: { fontWeight: '800', textDecorationLine: 'underline' },
  stub: { flexDirection: 'row', alignItems: 'flex-end', gap: 16, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 18 },
  admit: { fontFamily: F.mono, fontSize: 10.5, letterSpacing: 2.4 },
});
