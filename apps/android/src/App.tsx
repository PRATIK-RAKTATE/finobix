import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { useCloud } from './cloud/useCloud';
import { AddScreen } from './screens/AddScreen';
import { TabBar, type Tab } from './components/TabBar';
import { DashboardScreen } from './screens/DashboardScreen';
import { InsightsScreen } from './screens/InsightsScreen';
import { HomeScreen } from './screens/HomeScreen';
import { LoginScreen } from './screens/LoginScreen';
import { PermissionScreen } from './screens/PermissionScreen';
import { ReviewScreen } from './screens/ReviewScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { TransactionScreen } from './screens/TransactionScreen';
import { TransactionsScreen } from './screens/TransactionsScreen';
import { colors } from './theme';
import { useSmsTransactions } from './useSmsTransactions';

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
        <Main />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

type Route = { name: 'settings' } | { name: 'add' } | { name: 'tx'; id: string };

const TITLES: Record<Route['name'], string> = {
  settings: 'Settings',
  add: 'Add transaction',
  tx: 'Transaction',
};

const TAB_TITLES: Record<Tab, string> = {
  dashboard: 'Finobix',
  review: 'Needs review',
  insights: 'Insights',
  transactions: 'Transactions',
};

function Main() {
  const cloud = useCloud();
  const sms = useSmsTransactions();
  /** Screens above Home; empty means Home is showing. */
  const [stack, setStack] = useState<Route[]>([]);
  /** Bumped after any add/edit/delete so server-backed lists reload. */
  const [dataVersion, setDataVersion] = useState(0);
  const [tab, setTab] = useState<Tab>('dashboard');
  const [reviewCount, setReviewCount] = useState(0);
  const onReviewCount = useCallback((n: number) => setReviewCount(n), []);
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set(['dashboard']));
  const selectTab = (t: Tab) => {
    setVisited((v) => (v.has(t) ? v : new Set(v).add(t)));
    setTab(t);
  };
  const top = stack.at(-1) ?? null;
  const signedIn = cloud.auth === 'signedIn';

  const push = (r: Route) => setStack((s) => [...s, r]);
  const pop = () => setStack((s) => s.slice(0, -1));
  const replace = (r: Route) => setStack((s) => [...s.slice(0, -1), r]);
  const changed = () => setDataVersion((v) => v + 1);

  // Upload after every inbox scan (first load, pull to refresh, returning to the app).
  useEffect(() => {
    if (sms.lastScanAt && cloud.auth === 'signedIn') void cloud.sync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sms.lastScanAt]);

  // Choosing "Sign in" in Settings (or a session expiry) shows the login screen; return home after.
  useEffect(() => {
    if (cloud.auth !== 'signedIn') setStack([]);
  }, [cloud.auth]);

  // Back closes the top screen; on another tab it returns to the Dashboard.
  useEffect(() => {
    if (!top && tab === 'dashboard') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (top) pop();
      else setTab('dashboard');
      return true;
    });
    return () => sub.remove();
  }, [top, tab]);

  if (cloud.auth === 'none') {
    return (
      <>
        <AppBar />
        <LoginScreen serverUrl={cloud.serverUrl} onSubmit={cloud.authenticate} onSkip={() => void cloud.skip()} notice={cloud.notice} />
      </>
    );
  }

  if (sms.permission !== 'granted') {
    return (
      <>
        <AppBar />
        <PermissionScreen
          permission={sms.permission}
          uploads={cloud.auth === 'signedIn'}
          onAllow={() => void sms.requestPermission()}
        />
      </>
    );
  }

  let overlay: ReactNode = null;
  if (top?.name === 'settings') {
    overlay = (
      <SettingsScreen
        cloud={cloud}
        scannedCount={sms.scannedCount}
        transactionCount={sms.transactions.length}
        lastScanAt={sms.lastScanAt}
      />
    );
  } else if (signedIn && top?.name === 'add') {
    overlay = (
      <AddScreen
        client={cloud.client}
        onCreated={() => {
          changed();
          pop();
        }}
        onOpenTransaction={(id) => {
          changed();
          replace({ name: 'tx', id });
        }}
      />
    );
  } else if (signedIn && top?.name === 'tx') {
    overlay = (
      <TransactionScreen
        key={top.id}
        client={cloud.client}
        id={top.id}
        onChanged={changed}
        onDeleted={() => {
          changed();
          pop();
        }}
      />
    );
  }

  const openTx = (id: string) => push({ name: 'tx', id });
  const tabScreen = (t: Tab) => {
    switch (t) {
      case 'dashboard':
        return (
          <DashboardScreen
            client={cloud.client}
            dataVersion={dataVersion}
            syncing={cloud.syncing}
            onRescanSms={() => void sms.scan()}
            onOpen={openTx}
            onReview={() => selectTab('review')}
            onSeeAll={() => selectTab('transactions')}
            onInsights={() => selectTab('insights')}
            onReviewCount={onReviewCount}
          />
        );
      case 'review':
        return <ReviewScreen client={cloud.client} dataVersion={dataVersion} onOpen={openTx} onChanged={changed} />;
      case 'insights':
        return <InsightsScreen client={cloud.client} dataVersion={dataVersion} />;
      case 'transactions':
        return <TransactionsScreen client={cloud.client} dataVersion={dataVersion} onRescanSms={() => void sms.scan()} onOpen={openTx} />;
    }
  };

  if (!signedIn) {
    // Not signed in (skipped): the on-phone SMS view, no server tabs.
    return (
      <>
        {top ? <AppBar title={TITLES[top.name]} onBack={pop} /> : <AppBar onSettings={() => push({ name: 'settings' })} />}
        <View style={top ? styles.hidden : styles.flex}>
          <HomeScreen
            transactions={sms.transactions}
            balances={sms.balances}
            rawById={sms.rawById}
            scannedCount={sms.scannedCount}
            loading={sms.loading}
            error={sms.error}
            onRefresh={() => void sms.scan()}
          />
        </View>
        {overlay}
      </>
    );
  }

  return (
    <>
      {top ? (
        <AppBar title={TITLES[top.name]} onBack={pop} />
      ) : (
        <AppBar title={tab === 'dashboard' ? undefined : TAB_TITLES[tab]} onSettings={() => push({ name: 'settings' })} syncing={cloud.syncing} />
      )}
      {/* Tabs stay mounted once visited, so filters and scroll position survive switching. */}
      <View style={top ? styles.hidden : styles.flex}>
        {(['dashboard', 'review', 'insights', 'transactions'] as const).map((t) =>
          t === tab || visited.has(t) ? (
            <View key={t} style={t === tab ? styles.flex : styles.hidden}>
              {tabScreen(t)}
            </View>
          ) : null,
        )}
      </View>
      {overlay}
      {!top && <TabBar active={tab} onChange={selectTab} onAdd={() => push({ name: 'add' })} reviewCount={reviewCount} />}
    </>
  );
}

function AppBar({
  title,
  onBack,
  onSettings,
  syncing,
}: {
  title?: string;
  onBack?: () => void;
  onSettings?: () => void;
  syncing?: boolean;
}) {
  return (
    <View style={styles.appBar}>
      {onBack ? (
        <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back" style={styles.barButton}>
          <Ionicons name="arrow-back" size={24} color={colors.text} />
        </Pressable>
      ) : null}
      <Text style={title ? styles.title : styles.brand}>{title ?? 'Finobix'}</Text>
      <View style={styles.spacer} />
      {syncing ? <Text style={styles.syncing}>Syncing…</Text> : null}
      {onSettings ? (
        <Pressable onPress={onSettings} hitSlop={12} accessibilityRole="button" accessibilityLabel="Settings" style={styles.barButton}>
          <Ionicons name="settings-outline" size={24} color={colors.text} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  hidden: { display: 'none' },
  appBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4, minHeight: 44 },
  brand: { fontSize: 22, fontWeight: '800', color: colors.primary, letterSpacing: -0.3 },
  title: { fontSize: 20, fontWeight: '700', color: colors.text },
  spacer: { flex: 1 },
  barButton: { padding: 4, marginRight: 8 },
  barIcon: { fontSize: 22, color: colors.text },
  syncing: { fontSize: 12, color: colors.muted, marginRight: 12 },
});
