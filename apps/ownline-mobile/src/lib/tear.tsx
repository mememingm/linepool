import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useLang } from './i18n';
import { Caption, LineItem, Perforation } from './receipt';
import { F, useColors } from './theme';

/**
 * The signature interaction (design playbook: the customer's most frequent action gets the best interaction):
 * the latest code is printed on a receipt and copying it = tearing off the stub. Tap the stub or pull it down.
 * Motion only answers the tear; nothing moves on its own.
 */
export function TearCode({ code, from, when }: { code: string; from: string; when: string }) {
  const c = useColors();
  const { L } = useLang();
  const pull = useRef(new Animated.Value(0)).current;
  const gone = useRef(new Animated.Value(0)).current;
  const stamp = useRef(new Animated.Value(0)).current;
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // A new code prints a fresh stub.
  useEffect(() => { pull.setValue(0); gone.setValue(0); stamp.setValue(0); setCopied(false); }, [code, pull, gone, stamp]);

  const tear = () => {
    void Clipboard.setStringAsync(code);
    setCopied(true);
    Animated.parallel([
      Animated.timing(gone, { toValue: 1, duration: 260, useNativeDriver: true }),
      Animated.spring(stamp, { toValue: 1, friction: 5, tension: 160, useNativeDriver: true }),
    ]).start();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      // Reprint the stub so the code can be copied again.
      pull.setValue(0);
      Animated.parallel([
        Animated.timing(gone, { toValue: 0, duration: 220, useNativeDriver: true }),
        Animated.timing(stamp, { toValue: 0, duration: 220, useNativeDriver: true }),
      ]).start(() => setCopied(false));
    }, 1800);
  };
  const tearRef = useRef(tear);
  tearRef.current = tear;

  const responder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderMove: (_, g) => pull.setValue(Math.max(0, Math.min(g.dy, 90))),
    onPanResponderRelease: (_, g) => {
      if (g.dy > 40) tearRef.current();
      else Animated.spring(pull, { toValue: 0, friction: 6, useNativeDriver: true }).start();
    },
    onPanResponderTerminate: () => Animated.spring(pull, { toValue: 0, useNativeDriver: true }).start(),
  }), [pull]);

  const stubMotion = {
    opacity: gone.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
    transform: [
      { translateY: Animated.add(pull, gone.interpolate({ inputRange: [0, 1], outputRange: [0, 140] })) },
      { rotate: Animated.add(pull, gone.interpolate({ inputRange: [0, 1], outputRange: [0, 60] })).interpolate({ inputRange: [0, 150], outputRange: ['0deg', '6deg'] }) },
    ],
  };
  const stampMotion = {
    opacity: stamp,
    transform: [{ rotate: '-8deg' }, { scale: stamp.interpolate({ inputRange: [0, 1], outputRange: [1.6, 1] }) }],
  };

  return (
    <View style={{ marginBottom: 18 }}>
      <View style={[styles.paper, { backgroundColor: c.surface, borderColor: c.border }]}>
        <Caption left={L(`最新验证码 · ${from}`, `LATEST CODE · ${from}`)} right={when} />
        <Pressable onPress={tear} accessibilityRole="button" accessibilityLabel={L(`复制验证码 ${code}`, `Copy code ${code}`)}>
          <Text style={[styles.code, { color: c.onMark, backgroundColor: c.mark }]} numberOfLines={1} adjustsFontSizeToFit selectable={false}>{code}</Text>
        </Pressable>
        <LineItem k={L('撕下下方票根', 'Tear off the stub')} v={L('即复制', 'to copy')} />
        <Animated.View pointerEvents="none" style={[styles.stamp, { borderColor: c.stamp }, stampMotion]}>
          <Text style={[styles.stampText, { color: c.stamp }]}>{L('已复制', 'COPIED')}</Text>
        </Animated.View>
      </View>
      <View style={[styles.stubFrame, { borderColor: c.border, backgroundColor: c.surface }]}>
        <Perforation />
      </View>
      <Animated.View {...responder.panHandlers} style={stubMotion}>
        <Pressable onPress={tear} accessibilityRole="button" accessibilityLabel={L('撕下复制验证码', 'Tear to copy the code')}
          style={[styles.stub, { backgroundColor: c.ink, borderColor: c.border }]}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={[styles.stubTitle, { color: c.onInk }]}>{copied ? L('已复制到剪贴板', 'Copied to clipboard') : L('↓ 下拉或点按，撕下复制', '↓ Pull or tap to tear & copy')}</Text>
            <Text style={[styles.stubSub, { color: c.onInk }]}>{code.split('').join(' ')}</Text>
          </View>
          <View style={{ opacity: 0.85 }}><InkBarcode seed={code} /></View>
        </Pressable>
      </Animated.View>
    </View>
  );
}

/** Barcode in the stub's inverted ink. */
function InkBarcode({ seed }: { seed: string }) {
  const c = useColors();
  const bars = Array.from({ length: 16 }, (_, index) => ((seed.charCodeAt(index % seed.length) * (index + 3)) % 3) + 1);
  return <View style={{ flexDirection: 'row', height: 30, gap: 2 }}>{bars.map((width, index) => <View key={index} style={{ width, backgroundColor: c.onInk }} />)}</View>;
}

const styles = StyleSheet.create({
  paper: { borderWidth: 1.5, borderBottomWidth: 0, padding: 16, gap: 14, overflow: 'hidden' },
  code: { fontFamily: F.monoBold, fontSize: 54, letterSpacing: 8, paddingHorizontal: 12, paddingVertical: 4, alignSelf: 'flex-start' },
  stamp: { position: 'absolute', right: 18, top: 44, borderWidth: 3, paddingHorizontal: 12, paddingVertical: 6 },
  stampText: { fontFamily: F.monoBold, fontSize: 22, letterSpacing: 3 },
  stubFrame: { borderLeftWidth: 1.5, borderRightWidth: 1.5 },
  stub: { borderWidth: 1.5, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 16 },
  stubTitle: { fontSize: 15, fontWeight: '800' },
  stubSub: { fontFamily: F.mono, fontSize: 11, letterSpacing: 2, opacity: 0.7 },
});
