import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Constants from 'expo-constants';
import { useQuery } from '@tanstack/react-query';
import { api, apiBase, errorText } from '../lib/api';
import { useLang } from '../lib/i18n';
import { Caption, LineItem, ReceiptHeader, Ticket } from '../lib/receipt';
import { useSession, useSignOut } from '../lib/session';
import { F, useColors } from '../lib/theme';
import { Button, Notice } from '../lib/ui';

export default function Settings() {
  const c = useColors();
  const { L, lang, setLang } = useLang();
  const session = useSession();
  const signOut = useSignOut();
  const targets = useQuery({ queryKey: ['forward-targets'], queryFn: api.forwardTargets });
  const user = session.data;

  const channel = (value: string) => ({ EMAIL: L('邮箱', 'Email'), TELEGRAM: 'Telegram', WEBHOOK: 'Webhook', FEISHU: L('飞书', 'Feishu'), WECOM: L('企业微信', 'WeCom') } as Record<string, string>)[value] ?? value;
  const status = (value: string) => ({
    ACTIVE: L('生效中', 'Active'), PENDING_VERIFY: L('待验证', 'Needs verification'), PAUSED: L('已暂停', 'Paused'), DISABLED: L('已停用', 'Disabled'),
  } as Record<string, string>)[value] ?? value;
  const live = targets.data?.items.filter(target => target.status !== 'DISABLED') ?? [];

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ReceiptHeader back title={L('设置', 'Settings')} kicker={L('账号 · 语言 · 转发', 'ACCOUNT · LANGUAGE · FORWARDING')} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 18 }}>
        <Ticket torn style={{ gap: 10 }}>
          <Caption left={L('账号', 'ACCOUNT')} right={user?.publicNo ? `U${user.publicNo}` : undefined} />
          <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>{user?.displayName || user?.email}</Text>
          <LineItem k={L('邮箱', 'Email')} v={user?.email ?? '—'} />
        </Ticket>

        <Ticket torn style={{ gap: 12 }}>
          <Caption left={L('语言', 'LANGUAGE')} />
          <View style={[styles.segment, { borderColor: c.border }]}>
            {(['zh', 'en'] as const).map(value => (
              <Pressable key={value} onPress={() => setLang(value)} accessibilityRole="button" accessibilityState={{ selected: lang === value }}
                style={[styles.segmentItem, { backgroundColor: lang === value ? c.ink : 'transparent' }]}>
                <Text style={{ color: lang === value ? c.onInk : c.text, fontWeight: '800', fontSize: 15 }}>{value === 'zh' ? '中文' : 'English'}</Text>
              </Pressable>
            ))}
          </View>
        </Ticket>

        <Ticket torn style={{ gap: 10 }}>
          <Caption left={L('短信转发', 'FORWARDING')} right={targets.data ? L(`${live.length} 个`, `${live.length}`) : undefined} />
          {targets.isError ? <Notice tone="bad" text={errorText(targets.error)} />
            : !targets.data ? <Text style={{ color: c.muted }}>{L('加载中…', 'Loading…')}</Text>
              : live.length === 0 ? <Text style={{ color: c.muted, fontSize: 14 }}>{L('还没有设置转发。', 'No forwarding set up.')}</Text>
                : live.map(target => (
                  <LineItem key={target.id} k={`${channel(target.channel)} · ${target.destination}`}
                    v={`${status(target.status)}${target.scope === 'ALL' ? '' : L(' · 单号', ' · 1 number')}`}
                    tone={target.status === 'ACTIVE' ? c.good : c.warn} />
                ))}
          <Text style={{ color: c.muted, fontSize: 13, lineHeight: 19 }}>{L('添加或修改转发请在 OwnLine 网站操作。', 'Add or change forwarding on the OwnLine website.')}</Text>
        </Ticket>

        <Button title={L('退出登录', 'Sign out')} kind="plain" arrow onPress={signOut} />
        <Text style={[styles.footer, { color: c.muted }]}>
          {apiBase.replace(/^https?:\/\//, '').toUpperCase()} · V{Constants.expoConfig?.version ?? '—'}
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  name: { fontSize: 22, fontWeight: '900', letterSpacing: -0.4 },
  segment: { flexDirection: 'row', borderWidth: 1.5 },
  segmentItem: { flex: 1, minHeight: 46, alignItems: 'center', justifyContent: 'center' },
  footer: { fontFamily: F.mono, fontSize: 10.5, letterSpacing: 1.6, textAlign: 'center' },
});
