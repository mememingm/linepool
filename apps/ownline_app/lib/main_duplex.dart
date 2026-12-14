import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'duplex/call_screen.dart';
import 'duplex/motion.dart';
import 'duplex/perf.dart';
import 'duplex/shell_screen.dart';
import 'duplex/sky.dart';
import 'duplex/store.dart';
import 'duplex/updater.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  PaintingBinding.instance.imageCache..maximumSize = 64..maximumSizeBytes = 24 << 20;
  DxSkyEngine.instance.ensureLoaded();
  DxPerfMonitor.install();
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
    statusBarColor: Colors.transparent,
    systemNavigationBarColor: Colors.transparent,
    systemNavigationBarDividerColor: Colors.transparent,
  ));
  runApp(const DuplexApp());
}

class DuplexApp extends StatefulWidget {
  const DuplexApp({super.key});
  @override
  State<DuplexApp> createState() => _DuplexAppState();
}

class _DuplexAppState extends State<DuplexApp> {
  final DxStore _store = DxStore();
  static final ThemeData _theme = ThemeData(
    brightness: Brightness.dark, fontFamily: 'Manrope', useMaterial3: true,
    scaffoldBackgroundColor: Colors.transparent, splashFactory: NoSplash.splashFactory, highlightColor: Colors.transparent,
  );

  @override
  void initState() {
    super.initState();
    _store.start();
    DxUpdater.init(baseUrlProvider: () => _store.api.baseUrl, zhProvider: () => _store.zh);
  }

  @override
  void dispose() { _store.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) => MaterialApp(
        navigatorKey: DxUpdater.nav, title: 'NoonPing', debugShowCheckedModeBanner: false, theme: _theme,
        builder: (_, child) => Stack(fit: StackFit.expand, children: [
          DuplexSkyBackground(
            paletteListenable: _store.skyPaletteNotifier, styleListenable: _store.skyStyleNotifier,
            speedListenable: _store.skySpeedNotifier, interactiveListenable: _store.skyInteractiveNotifier,
          ),
          const DxSkyKeyboardWatcher(),
          ?child,
          DxCallOverlay(store: _store),
        ]),
        onGenerateRoute: (_) => DxRootRoute<void>(builder: (_) => DxShellScreen(store: _store)),
      );
}
