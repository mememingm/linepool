import { useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import type { OwnlineLease, OwnlineMessage } from '@linepool/contracts/ownline';
import { api, errorText } from '../../lib/api';
import { formatPhone, logTime, timeAgo } from '../../lib/format';
import { useLang } from '../../lib/i18n';
import { ReceiptHeader } from '../../lib/receipt';
import { emptyBodyText, senderLabel } from '../../lib/sender';
import { TearCode } from '../../lib/tear';
import { F, useColors } from '../../lib/theme';
import { Centered, Notice, Printing } from '../../lib/ui';

/** Body with the first occurrence of the code highlighted, like the website inbox. */
function Body({ body, code }: { body: string; code: string | null }) {
  const c = useColors();
  const at = code ? body.indexOf(code) : -1;
  if (!code || at < 0) return <>{body}</>;
  return <>{body.slice(0, at)}<Text style={{ fontFamily: F.monoBold, backgroundColor: c.mark, color: c.onMark }}> {code} </Text>{body.slice(at + code.length)}</>;
}

/** Log row: time column, sender, two lines of body; rows with a code copy on tap and say so. */
function Row({ item }: { item: OwnlineMessage }) {
  const c = useColors();
  const { L } = useLang();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const sender = senderLabel(item.sender, item.body);
  const copy = async () => {
    if (!item.code) return;
    await Clipboard.setStringAsync(item.code);
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  return (
    <Pressable onPress={copy} disabled={!item.code} accessibilityRole={item.code ? 'button' : undefined}
      style={({ pressed }) => [styles.row, { borderColor: c.line, backgroundColor: pressed ? c.surface2 : 'transparent' }]}>
      <View style={styles.timeCol}>
        <Text style={[styles.time, { color: c.text }]}>{logTime(item.receivedAt)}</Text>
        {!item.readAt ? <View style={[styles.dot, { backgroundColor: c.stamp }]} /> : null}
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <View style={styles.rowHead}>
          <Text style={[styles.sender, { color: c.text }]} numberOfLines={1}>
            {sender.label}{sender.service ? <Text style={[styles.detail, { color: c.muted }]}>  {sender.detail}</Text> : null}
          </Text>
          {item.code ? <Text style={[styles.copy, { color: copied ? c.good : c.text, borderColor: copied ? c.good : c.border }]}>
            {copied ? L('已复制', 'COPIED') : L('复制', 'COPY')}</Text> : null}
        </View>
        <Text style={{ color: item.body ? c.text : c.muted, fontSize: 14.5, lineHeight: 21 }} numberOfLines={3}>
          {item.body ? <Body body={item.body} code={item.code} /> : emptyBodyText(item.receivedAt)}
        </Text>
      </View>
    </Pressable>
  );
}

export default function LeaseMessages() {
  const c = useColors();
  const { L } = useLang();
  const { id } = useLocalSearchParams<{ id: string }>();
  const client = useQueryClient();
  const lease = client.getQueryData<OwnlineLease[]>(['leases'])?.find(item => item.id === id);
  const [focused, setFocused] = useState(true);
  useFocusEffect(() => { setFocused(true); return () => setFocused(false); });

  const messages = useInfiniteQuery({
    queryKey: ['messages', id],
    queryFn: ({ pageParam }) => api.messages(id, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor,
    // Waiting for a code is the main use: poll briskly only while this screen is open.
    refetchInterval: focused ? 5_000 : false,
  });
  const items = messages.data?.pages.flatMap(page => page.items) ?? [];
  const unreadIds = items.filter(item => !item.readAt).map(item => item.id).join(',');

  // Seeing the list marks it read, so the badge on the numbers screen clears.
  useEffect(() => {
    if (!unreadIds) return;
    api.markRead(id).then(() => client.invalidateQueries({ queryKey: ['leases'] })).catch(() => { /* retried next poll */ });
  }, [id, unreadIds, client]);

  const latest = items.find(item => item.code);
  const header = <View>
    {latest ? <TearCode code={latest.code!} from={senderLabel(latest.sender, latest.body).label} when={timeAgo(latest.receivedAt)} />
      : <View style={{ marginBottom: 14 }}><Notice text={L('还没有验证码。保持这个页面打开，新短信几秒内就会打印出来。', 'No code yet. Keep this screen open; new messages print within seconds.')} /></View>}
    {items.length ? <Text style={[styles.logTitle, { color: c.muted, borderColor: c.border }]}>{L(`全部短信 · ${items.length}${messages.hasNextPage ? '+' : ''} 条`, `ALL MESSAGES · ${items.length}${messages.hasNextPage ? '+' : ''}`)}</Text> : null}
  </View>;

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ReceiptHeader back display title={lease ? formatPhone(lease.number) : L('短信', 'Messages')} kicker={L('短信 · 每 5 秒刷新', 'MESSAGES · LIVE EVERY 5S')} />
      {messages.isPending ? <Printing text={L('正在打印短信…', 'PRINTING MESSAGES…')} />
        : messages.isError && !messages.data ? <Centered><Notice tone="bad" text={errorText(messages.error)} /></Centered>
          : (
            <FlatList
              data={items}
              keyExtractor={item => item.id}
              renderItem={({ item }) => <Row item={item} />}
              ListHeaderComponent={header}
              contentContainerStyle={{ padding: 16, flexGrow: 1 }}
              refreshControl={<RefreshControl refreshing={messages.isRefetching && !messages.isFetchingNextPage} onRefresh={() => { void messages.refetch(); }} />}
              onEndReached={() => { if (messages.hasNextPage && !messages.isFetchingNextPage) messages.fetchNextPage(); }}
              onEndReachedThreshold={0.4}
              ListFooterComponent={messages.hasNextPage ? <Pressable onPress={() => messages.fetchNextPage()}>
                <Text style={[styles.more, { color: c.muted }]}>{messages.isFetchingNextPage ? L('加载中…', 'LOADING…') : L('加载更早的短信', 'LOAD OLDER')}</Text>
              </Pressable> : items.length ? <Text style={[styles.more, { color: c.muted }]}>— {L('到底了', 'END OF RECEIPT')} —</Text> : undefined}
            />
          )}
    </View>
  );
}

const styles = StyleSheet.create({
  logTitle: { fontFamily: F.monoBold, fontSize: 11, letterSpacing: 1.6, paddingBottom: 8, borderBottomWidth: 2 },
  row: { flexDirection: 'row', gap: 12, paddingVertical: 14, paddingHorizontal: 4, borderBottomWidth: 1 },
  timeCol: { width: 46, gap: 6 },
  time: { fontFamily: F.mono, fontSize: 12.5 },
  dot: { width: 7, height: 7 },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sender: { flex: 1, fontSize: 15, fontWeight: '800' },
  detail: { fontSize: 12.5, fontWeight: '500' },
  copy: { fontFamily: F.monoBold, fontSize: 10.5, letterSpacing: 1, borderWidth: 1.5, paddingHorizontal: 7, paddingVertical: 3 },
  more: { fontFamily: F.mono, fontSize: 11, letterSpacing: 1.4, textAlign: 'center', padding: 18 },
});
