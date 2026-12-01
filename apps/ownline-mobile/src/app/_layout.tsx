import { useState } from 'react';
import { AppState } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Anton_400Regular } from '@expo-google-fonts/anton/400Regular';
import { JetBrainsMono_600SemiBold } from '@expo-google-fonts/jetbrains-mono/600SemiBold';
import { JetBrainsMono_800ExtraBold } from '@expo-google-fonts/jetbrains-mono/800ExtraBold';
import { apiConfigured, errorText } from '../lib/api';
import { LangProvider, useLang } from '../lib/i18n';
import { useSession } from '../lib/session';
import { useColors } from '../lib/theme';
import { Button, Centered, Notice, Printing } from '../lib/ui';

// Refetch when the app comes back to the foreground (the web gets this from window focus).
AppState.addEventListener('change', state => focusManager.setFocused(state === 'active'));

function Gate() {
  const c = useColors();
  const { L } = useLang();
  const session = useSession();
  if (!apiConfigured) {
    return <Centered><Notice tone="bad" text={L('未配置服务地址：在 .env.local 设置 EXPO_PUBLIC_API_BASE 后重新启动。', 'Set EXPO_PUBLIC_API_BASE in .env.local and restart.')} /></Centered>;
  }
  if (session.isPending) return <Printing text={L('正在连接…', 'CONNECTING…')} />;
  if (session.isError) {
    return (
      <Centered>
        <Notice tone="bad" text={errorText(session.error)} />
        <Button title={L('重试', 'Retry')} onPress={() => session.refetch()} />
      </Centered>
    );
  }
  const user = session.data;
  // The app serves self-service buyers only; agent and admin work stays on the website.
  const buyer = !!user && user.role === 'USER' && user.authKind === 'LOCAL' && !user.agentId;
  // Every screen draws its own receipt header (lib/receipt.tsx).
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg } }}>
      <Stack.Protected guard={buyer}>
        <Stack.Screen name="index" />
        <Stack.Screen name="lease/[id]" />
        <Stack.Screen name="settings" />
      </Stack.Protected>
      <Stack.Protected guard={!buyer}>
        <Stack.Screen name="login" />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1 } } }));
  // If a font fails to load the system font is used; never block the app on it.
  const [fontsLoaded, fontError] = useFonts({ Anton_400Regular, JetBrainsMono_600SemiBold, JetBrainsMono_800ExtraBold });
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={client}>
        <LangProvider>
          <StatusBar style="auto" />
          {fontsLoaded || fontError ? <Gate /> : null}
        </LangProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
