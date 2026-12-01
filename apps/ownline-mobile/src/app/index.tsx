import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { OwnlineLease } from '@linepool/contracts/ownline';
import { api, errorText } from '../lib/api';
import { daysLeft, formatPhone, shortDate } from '../lib/format';
import { useLang } from '../lib/i18n';
import { Caption, LineItem, ReceiptHeader, Tag, Ticket } from '../lib/receipt';
import { F, useColors } from '../lib/theme';
import { Centered, Notice, Printing } from '../lib/ui';

export default function Numbers() {
  const c = useColors();
  const { L } = useLang();
  // Unread counts come with the list, so a slow poll is enough to surface new codes on this screen.
  const leases = useQuery({ queryKey: ['leases'], queryFn: api.leases, refetchInterval: 15_000 });
  // Numbers with new messages first: opening the app usually means "where did my code land?".
  const list = (leases.data ?? []).filter(lease => lease.status !== 'RELEASED')
    .map((lease, index) => ({ lease, index }))
    .sort((a, b) => Number(b.lease.unread > 0) - Number(a.lease.unread > 0) || a.index - b.index)
    .map(item => item.lease);

  const row = ({ item, index }: { item: OwnlineLease; index: number }) => {
    const held = item.status === 'HELD';
    const until = held ? item.holdUntil : item.expiresAt;
    const days = daysLeft(until);
    const soon = !held && days <= 3;
    return (
      <Pressable onPress={() => router.push(`/lease/${item.id}`)} accessibilityRole="button"
        style={({ pressed }) => pressed && { transform: [{ translateX: 2 }, { translateY: 2 }] }}>
        <Ticket torn style={{ gap: 12 }}>
          <View style={styles.top}>
            <View style={{ flex: 1 }}>
              <Caption left={`NO.${String(index + 1).padStart(2, '0')} · ${L('区号', 'AREA')} ${item.number.replace(/\D/g, '').slice(1, 4)}`} />
            </View>
            {item.unread > 0 ? <Tag kind="mark" text={L(`新短信 ×${item.unread > 99 ? '99+' : item.unread}`, `NEW ×${item.unread > 99 ? '99+' : item.unread}`)} />
              : held ? <Tag kind="stamp" text={L('保号中', 'ON HOLD')} /> : null}
          </View>
          <Text style={[styles.number, { color: c.text }]} numberOfLines={1} adjustsFontSizeToFit>{formatPhone(item.number)}</Text>
          <View style={{ gap: 6 }}>
            <LineItem k={held ? L('保号剩余', 'Hold left') : L('剩余', 'Days left')} strong
              v={L(`${days} 天 · ${shortDate(until)} 到期`, `${days} d · ends ${shortDate(until)}`)}
              tone={soon ? c.stamp : held ? c.warn : undefined} />
            {item.quota.state === 'EXHAUSTED'
              ? <LineItem k={L('短信额度', 'SMS quota')} v={L('已用完，去网站加购', 'Used up — top up on the website')} tone={c.stamp} /> : null}
          </View>
        </Ticket>
      </Pressable>
    );
  };

  const count = leases.data ? list.length : null;
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ReceiptHeader display title="OwnLine" kicker={count === null ? L('我的号码', 'MY NUMBERS') : L(`我的号码 · ${count} 个`, `MY NUMBERS · ${count}`)}
        right={<Pressable onPress={() => router.push('/settings')} accessibilityRole="button" hitSlop={8}
          style={({ pressed }) => [styles.settings, { borderColor: c.border, opacity: pressed ? 0.6 : 1 }]}>
          <Text style={[styles.settingsText, { color: c.text }]}>{L('设置', 'SETTINGS')}</Text>
        </Pressable>} />
      {leases.isPending ? <Printing text={L('正在打印号码…', 'PRINTING NUMBERS…')} />
        : leases.isError && !leases.data ? <Centered><Notice tone="bad" text={errorText(leases.error)} /></Centered>
          : (
            <FlatList
              data={list}
              keyExtractor={lease => lease.id}
              renderItem={row}
              contentContainerStyle={{ padding: 16, gap: 14, flexGrow: 1 }}
              refreshControl={<RefreshControl refreshing={leases.isRefetching} onRefresh={() => { void leases.refetch(); }} />}
              ListEmptyComponent={<Notice text={L('你还没有在用的号码。请在 OwnLine 网站租用号码，之后这里会显示。', 'No active numbers yet. Rent one on the OwnLine website and it will appear here.')} />}
            />
          )}
    </View>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 24 },
  number: { fontFamily: F.display, fontSize: 36, letterSpacing: 1, lineHeight: 44 },
  settings: { borderWidth: 1.5, paddingHorizontal: 10, paddingVertical: 8 },
  settingsText: { fontFamily: F.monoBold, fontSize: 11, letterSpacing: 1.2 },
});
