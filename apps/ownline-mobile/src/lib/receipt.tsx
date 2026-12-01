import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, useColors } from './theme';

/**
 * Receipt pieces shared by every screen — the app's version of the web "回执" look: thermal paper, black ink,
 * one highlighter yellow, itemised lines with dotted leaders, torn edges and perforations.
 */

/**
 * Torn paper edge below a ticket: paper-coloured teeth laid over slightly larger ink teeth, so the zigzag keeps the
 * ticket's outline. (Border triangles; no SVG dependency.)
 */
export function Zigzag() {
  const c = useColors();
  const teeth = (color: string, size: number) => Array.from({ length: 60 }, (_, index) => (
    <View key={index} style={{ width: 0, height: 0, borderLeftWidth: size, borderRightWidth: size, borderTopWidth: size,
      borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: color }} />
  ));
  return (
    <View style={styles.zigWrap} pointerEvents="none">
      <View style={styles.zigRow}>{teeth(c.border, 8)}</View>
      <View style={[styles.zigRow, styles.zigInner]}>{teeth(c.surface, 8)}</View>
    </View>
  );
}

/** Perforation between a ticket and its stub: dashed line with a punched half-circle at each end. */
export function Perforation({ background }: { background?: string }) {
  const c = useColors();
  const hole = background ?? c.bg;
  return (
    <View style={styles.perfRow} pointerEvents="none">
      <View style={[styles.perfHole, { left: -11, backgroundColor: hole, borderColor: c.border }]} />
      <View style={[styles.perfLine, { borderColor: c.muted }]} />
      <View style={[styles.perfHole, { right: -11, backgroundColor: hole, borderColor: c.border }]} />
    </View>
  );
}

const DOTS = '·'.repeat(160);

/** "Label ········ value" receipt line. */
export function LineItem({ k, v, tone, strong }: { k: string; v: ReactNode; tone?: string; strong?: boolean }) {
  const c = useColors();
  return (
    <View style={styles.line}>
      <Text style={[styles.lineKey, { color: c.muted }]}>{k}</Text>
      {/* Android cannot draw a one-sided dotted border, so the leader is a clipped run of dots. */}
      <View style={styles.leader}><Text style={[styles.dots, { color: c.muted }]} numberOfLines={1} ellipsizeMode="clip">{DOTS}</Text></View>
      {typeof v === 'string'
        ? <Text style={[strong ? styles.lineValueStrong : styles.lineValue, { color: tone ?? c.text }]}>{v}</Text>
        : v}
    </View>
  );
}

/** Square tag in mono caps. Not rotated: small marks stay straight (design playbook §5.1). */
export function Tag({ text, kind = 'ink' }: { text: string; kind?: 'ink' | 'mark' | 'stamp' | 'outline' }) {
  const c = useColors();
  const bg = kind === 'ink' ? c.ink : kind === 'mark' ? c.mark : kind === 'stamp' ? 'transparent' : 'transparent';
  const fg = kind === 'ink' ? c.onInk : kind === 'mark' ? c.onMark : kind === 'stamp' ? c.stamp : c.text;
  const border = kind === 'stamp' ? c.stamp : kind === 'outline' ? c.border : bg;
  return (
    <View style={[styles.tag, { backgroundColor: bg, borderColor: border }]}>
      <Text style={[styles.tagText, { color: fg }]}>{text}</Text>
    </View>
  );
}

/** Ticket: white paper with an ink border and an optional torn bottom edge. */
export function Ticket({ children, torn, style }: { children: ReactNode; torn?: boolean; style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  return (
    <View>
      <View style={[styles.ticket, { backgroundColor: c.surface, borderColor: c.border }, torn && { borderBottomWidth: 0 }, style]}>{children}</View>
      {torn ? <Zigzag /> : null}
    </View>
  );
}

/** Mono caption row: "LEFT ··· RIGHT". */
export function Caption({ left, right, tone }: { left: string; right?: string; tone?: string }) {
  const c = useColors();
  return (
    <View style={styles.caption}>
      <Text style={[styles.captionText, { color: tone ?? c.muted }]} numberOfLines={1}>{left}</Text>
      {right ? <Text style={[styles.captionText, { color: tone ?? c.muted }]} numberOfLines={1}>{right}</Text> : null}
    </View>
  );
}

/** Screen header replacing the native one: optional back arrow, title, mono kicker, right action. */
export function ReceiptHeader({ title, kicker, back, right, display }: {
  title: string; kicker?: string; back?: boolean; right?: ReactNode; display?: boolean;
}) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top + 10, backgroundColor: c.bg, borderColor: c.border }]}>
      <View style={styles.headerRow}>
        {back ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={12} onPress={() => router.back()}
            style={({ pressed }) => [styles.back, { borderColor: c.border, opacity: pressed ? 0.6 : 1 }]}>
            <Text style={[styles.backText, { color: c.text }]}>←</Text>
          </Pressable>
        ) : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          {kicker ? <Text style={[styles.kicker, { color: c.muted }]} numberOfLines={1}>{kicker}</Text> : null}
          <Text style={[display ? styles.titleDisplay : styles.title, { color: c.text }]} numberOfLines={1} adjustsFontSizeToFit>{title}</Text>
        </View>
        {right}
      </View>
    </View>
  );
}

/** Barcode decoration for stubs: deterministic bar widths, purely visual. */
export function Barcode({ seed = 'OWNLINE', height = 34 }: { seed?: string; height?: number }) {
  const c = useColors();
  const bars = Array.from({ length: 26 }, (_, index) => ((seed.charCodeAt(index % seed.length) * (index + 7)) % 4) + 1);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'stretch', height, gap: 2 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {bars.map((width, index) => <View key={index} style={{ width, backgroundColor: c.text }} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  zigWrap: { height: 9, overflow: 'hidden' },
  zigRow: { flexDirection: 'row', marginLeft: -2 },
  zigInner: { position: 'absolute', top: -2, left: 0, right: 0 },
  perfRow: { height: 22, justifyContent: 'center' },
  perfLine: { marginHorizontal: 16, borderTopWidth: 1.5, borderStyle: 'dashed' },
  perfHole: { position: 'absolute', top: 0, width: 22, height: 22, borderRadius: 11, borderWidth: 1.5 },
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  lineKey: { fontSize: 13, fontWeight: '600' },
  leader: { flex: 1, overflow: 'hidden', minWidth: 12 },
  dots: { fontFamily: F.mono, fontSize: 13, letterSpacing: 1 },
  lineValue: { fontFamily: F.mono, fontSize: 13 },
  lineValueStrong: { fontFamily: F.monoBold, fontSize: 14 },
  tag: { borderWidth: 1.5, paddingHorizontal: 7, paddingVertical: 3, alignSelf: 'flex-start' },
  tagText: { fontFamily: F.monoBold, fontSize: 11, letterSpacing: 1 },
  ticket: { borderWidth: 1.5, padding: 16 },
  caption: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  captionText: { fontFamily: F.mono, fontSize: 11, letterSpacing: 1.4, textTransform: 'uppercase', flexShrink: 1 },
  header: { paddingHorizontal: 16, paddingBottom: 12, borderBottomWidth: 2 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: { width: 40, height: 40, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  backText: { fontSize: 20, fontWeight: '800', marginTop: -2 },
  kicker: { fontFamily: F.mono, fontSize: 11, letterSpacing: 1.6, textTransform: 'uppercase', marginBottom: 2 },
  title: { fontSize: 22, fontWeight: '900', letterSpacing: -0.4 },
  titleDisplay: { fontFamily: F.display, fontSize: 30, letterSpacing: 0.5, textTransform: 'uppercase' },
});
