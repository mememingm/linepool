import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import 'core/api.dart';
import 'core/app_state.dart';
import 'core/i18n.dart';
import 'core/perf.dart';
import 'core/theme.dart';
import 'ui/ambient.dart';
import 'ui/island.dart';
import 'ui/login_page.dart';
import 'ui/paint/new_faces.dart';
import 'ui/shell.dart';
import 'ui/splash.dart';
import 'ui/update_sheet.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
    statusBarColor: Colors.transparent,
    statusBarIconBrightness: Brightness.dark,
    systemNavigationBarColor: Colors.transparent,
    systemNavigationBarIconBrightness: Brightness.dark,
  ));
  Perf.start();
  await Updater.init(); // version shown in 我的 and compared with the server's newest
  await Lang.load();
  await SplashPace.load();
  await Faces.load(); // card-face shaders and grain
  runApp(const OwnLineApp());
}

class OwnLineApp extends StatefulWidget {
  const OwnLineApp({super.key});
  @override
  State<OwnLineApp> createState() => _OwnLineAppState();
}

class _OwnLineAppState extends State<OwnLineApp> {
  final state = AppState(Api());
  bool _splash = true;
  Object? _signedInSession;

  @override
  void initState() {
    super.initState();
    state.addListener(_sessionChanged);
    Lang.notifier.addListener(_relabel);
    state.start();
  }

  void _sessionChanged() {
    final previous = _signedInSession;
    final current = state.user == null ? null : state.session;
    _signedInSession = current;
    if (previous == null || previous == current) return;
    Island.hide();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && state.user == null) Updater.nav.currentState?.popUntil((route) => route.isFirst);
    });
  }

  /// Language switched: rebuild every element in place. (It used to swap the whole MaterialApp by key, but the
  /// navigator's GlobalKey carried the old routes across, so half the screen kept the old language and the switch
  /// itself showed the old choice and could not be tapped back. 2026-11-23.)
  void _relabel() {
    void mark(Element e) {
      e.markNeedsBuild();
      e.visitChildren(mark);
    }

    if (mounted) (context as Element).visitChildren(mark);
  }

  @override
  void dispose() {
    Lang.notifier.removeListener(_relabel);
    state.removeListener(_sessionChanged);
    state.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // A language switch rebuilds everything below in place (see _relabel; every string is read through L at build time).
    return MaterialApp(
      navigatorKey: Updater.nav,
      title: 'OwnLine',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        scaffoldBackgroundColor: C.bg,
        colorScheme: ColorScheme.fromSeed(seedColor: C.blue, surface: C.bg),
        fontFamily: F.ui,
        splashFactory: NoSplash.splashFactory,
        highlightColor: Colors.transparent,
      ),
      // The island sits above every route, so it also shows over sheets and pushed pages.
      builder: (context, child) => Stack(children: [child!, const Positioned.fill(child: Material(type: MaterialType.transparency, child: Stack(children: [IslandView()])))]),
      home: ListenableBuilder(
        listenable: state,
        builder: (context, _) {
          final signedIn = state.user != null;
          return Scaffold(
            backgroundColor: C.bg,
            // The sign-in sheet lifts itself above the keyboard; the page behind must not shrink (that squashed the
            // demo cards to the top of the screen).
            resizeToAvoidBottomInset: false,
            body: Stack(children: [
              const Positioned.fill(child: AmbientView()),
              if (!state.booting)
                Positioned.fill(
                  child: AnimatedSwitcher(
                    // Under the splash the first screen appears at once, so the splash tile can land on it exactly.
                    duration: _splash ? Duration.zero : const Duration(milliseconds: 600),
                    switchInCurve: M.ease,
                    transitionBuilder: (child, a) => FadeTransition(
                      opacity: a,
                      child: ScaleTransition(scale: Tween(begin: .96, end: 1.0).animate(CurvedAnimation(parent: a, curve: M.spring)), child: child),
                    ),
                    child: signedIn ? Shell(key: ObjectKey(state.session), state: state) : LoginPage(key: const ValueKey('login'), state: state),
                  ),
                ),
              if (_splash) Positioned.fill(child: Splash(ready: !state.booting, onDone: () {
                setState(() => _splash = false);
                Updater.checkOnLaunch();
              })),
            ]),
          );
        },
      ),
    );
  }
}
