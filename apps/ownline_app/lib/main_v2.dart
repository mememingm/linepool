import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'core/api.dart';
import 'core/app_state.dart';
import 'core/i18n.dart';
import 'ui/ambient.dart';
import 'ui/login_page.dart';
import 'ui/splash.dart';
import 'ui/update_sheet.dart';
import 'v2/copy_number.dart';
import 'v2/lab.dart';
import 'v2/shell.dart';
import 'v2/tokens.dart';

/// v2 frontend preview entry (branch feature/ownline-app-v2). Same core, same splash and sign-in as the real app;
/// signed-in screens are the v2 ones. Installs as "OwnLine 新版" next to the real app; it never offers updates.
/// Build: OWNLINE_V2=1 flutter build apk --release -t lib/main_v2.dart
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
    statusBarColor: Colors.transparent,
    statusBarIconBrightness: Brightness.dark,
    systemNavigationBarColor: Colors.transparent,
    systemNavigationBarIconBrightness: Brightness.dark,
  ));
  await Updater.init();
  await Lang.load();
  await SplashPace.load();
  await Lab.load();
  await CopyNumber.load();
  runApp(const OwnLineV2());
}

class OwnLineV2 extends StatefulWidget {
  const OwnLineV2({super.key});
  @override
  State<OwnLineV2> createState() => _OwnLineV2State();
}

class _OwnLineV2State extends State<OwnLineV2> {
  final state = AppState(Api());
  bool _splash = true;

  @override
  void initState() {
    super.initState();
    state.start();
    Tilt.start(); // the sign-in stage's card still uses it
  }

  @override
  void dispose() {
    Tilt.stop();
    state.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      navigatorKey: Updater.nav,
      title: 'OwnLine',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        scaffoldBackgroundColor: V.bg,
        colorScheme: ColorScheme.fromSeed(seedColor: V.accent, surface: V.bg),
        fontFamily: Ft.sans,
        splashFactory: NoSplash.splashFactory,
        highlightColor: Colors.transparent,
      ),
      home: ListenableBuilder(
        listenable: state,
        builder: (context, _) => Scaffold(
          backgroundColor: V.bg,
          resizeToAvoidBottomInset: false,
          body: Stack(children: [
            if (!state.booting)
              Positioned.fill(
                child: AnimatedSwitcher(
                  duration: _splash ? Duration.zero : Mo.base,
                  child: state.user != null ? ShellV2(key: ObjectKey(state.session), state: state) : LoginPage(key: const ValueKey('login'), state: state),
                ),
              ),
            if (_splash) Positioned.fill(child: Splash(ready: !state.booting, onDone: () => setState(() => _splash = false))),
          ]),
        ),
      ),
    );
  }
}
