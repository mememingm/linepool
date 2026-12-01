import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { F, useColors } from './theme';

/** Full-width receipt button: label left, arrow right (like the web pass button). */
export function Button({ title, onPress, disabled, busy, kind = 'ink', arrow }: {
  title: string; onPress: () => void; disabled?: boolean; busy?: boolean; kind?: 'ink' | 'mark' | 'plain'; arrow?: boolean;
}) {
  const c = useColors();
  const bg = kind === 'ink' ? c.ink : kind === 'mark' ? c.mark : c.surface;
  const fg = kind === 'ink' ? c.onInk : kind === 'mark' ? c.onMark : c.text;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} disabled={disabled || busy}
      style={({ pressed }) => [styles.button, arrow && styles.buttonSplit, { backgroundColor: bg, borderColor: c.border, opacity: disabled ? 0.4 : 1 },
        pressed && { transform: [{ translateX: 2 }, { translateY: 2 }] }]}>
      {busy ? <ActivityIndicator color={fg} /> : <>
        <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>
        {arrow ? <Text style={[styles.arrow, { color: fg }]}>→</Text> : null}
      </>}
    </Pressable>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  return <View style={[styles.card, { backgroundColor: c.surface, borderColor: c.border }, style]}>{children}</View>;
}

export function Notice({ text, tone = 'muted' }: { text: string; tone?: 'muted' | 'bad' }) {
  const c = useColors();
  return (
    <View style={[styles.notice, { borderColor: tone === 'bad' ? c.bad : c.line }, tone === 'bad' && { backgroundColor: c.badSoft }]}>
      <Text style={{ color: tone === 'bad' ? c.bad : c.muted, fontSize: 14, lineHeight: 21 }}>{text}</Text>
    </View>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  const c = useColors();
  return <View style={[styles.centered, { backgroundColor: c.bg }]}>{children}</View>;
}

/** Quiet loading line in mono, like a printer warming up. */
export function Printing({ text }: { text: string }) {
  const c = useColors();
  return <Centered><Text style={{ color: c.muted, fontFamily: F.mono, fontSize: 12, letterSpacing: 1.5 }}>{text}</Text></Centered>;
}

const styles = StyleSheet.create({
  button: { minHeight: 52, borderWidth: 1.5, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center', flexDirection: 'row' },
  buttonSplit: { justifyContent: 'space-between' },
  buttonText: { fontSize: 16, fontWeight: '800' },
  arrow: { fontSize: 20, fontWeight: '800', marginTop: -2 },
  card: { borderWidth: 1.5, padding: 16 },
  notice: { borderWidth: 1, borderStyle: 'dashed', padding: 12 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16 },
});
