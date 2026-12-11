import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:cookie_jar/cookie_jar.dart';
import 'package:dio/dio.dart';
import 'package:dio/io.dart';
import 'package:dio_cookie_manager/dio_cookie_manager.dart';
import 'package:flutter/services.dart' show MethodChannel;
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'models.dart';
import 'i18n.dart';
import 'track.dart';

class ApiError implements Exception {
  ApiError(this.status, this.code, this.message, {this.details});
  final int status;
  final String code;
  final String message;
  final Object? details;
  @override
  String toString() => message;
}

class SessionChanged implements Exception {
  const SessionChanged();
}

/// Random v4 UUID for Idempotency-Key headers and recharge orders.
String uuid4() {
  final r = Random.secure();
  final b = List<int>.generate(16, (_) => r.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
}

/// Same backend and session cookie as the website (decision: app reuses the site's login for now; a token
/// endpoint is an open item in 架构/网页与App共用后端.md). Mutations carry the site Origin the server's origin
/// guard requires. Base is set at build time: --dart-define=API_BASE=https://...
class Api {
  static const base = String.fromEnvironment('API_BASE', defaultValue: 'https://getownline.com');
  late final Dio _dio;
  late final PersistCookieJar _jar;
  late final CookieManager _cookies;
  CancelToken _requests = CancelToken();
  Future<void> _cookieIO = Future<void>.value();
  void Function()? onSessionExpired;

  Object get session => _requests;

  void cancelRequests() {
    _requests.cancel();
    _requests = CancelToken();
  }

  void _checkSession(CancelToken requests) {
    if (requests != _requests) throw const SessionChanged();
  }

  // A cookie write already in progress must finish before the old session's cookies are cleared.
  Future<T> _withCookies<T>(Future<T> Function() operation) {
    final result = _cookieIO.then((_) => operation());
    _cookieIO = result.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return result;
  }

  Future<void> init() async {
    final dir = await getApplicationSupportDirectory();
    _jar = PersistCookieJar(storage: FileStorage('${dir.path}/cookies'));
    _dio = Dio(BaseOptions(
      baseUrl: '$base/api',
      connectTimeout: const Duration(seconds: 8),
      receiveTimeout: const Duration(seconds: 20),
      headers: {'Accept': 'application/json', 'Origin': Uri.parse(base).origin},
      validateStatus: (_) => true,
    ));
    _cookies = CookieManager(_jar);
    // Reuse a connection for up to 50 s (nginx keeps it 65 s) instead of Dart's 15 s, so fewer fresh TLS handshakes.
    _dio.httpClientAdapter = IOHttpClientAdapter(createHttpClient: () => HttpClient()..idleTimeout = const Duration(seconds: 50));
    final device = await _deviceId();
    if (device != null) _dio.options.headers['X-Device-Id'] = device;
    // Lets the server attribute rentals, first SMS and sign-ins to this app install (analytics, see core/track.dart).
    _dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
      options.headers.addAll(Track.headers);
      handler.next(options);
    }));
    Track.attach(this);
  }

  /// Analytics batch (core/track.dart). The caller ignores every failure.
  Future<void> sendAppEvents(Map<String, Object?> body) => _req('POST', '/ownline/events/app', body: body);

  /// Android's per-app device ID (stable across reinstalls), else a random ID kept on the phone. Sent so the server can
  /// limit launch offers to one per phone; it stores only a salted hash.
  static Future<String?> _deviceId() async {
    try {
      final id = await const MethodChannel('ownline/device').invokeMethod<String>('id');
      if (id != null && RegExp(r'^[A-Za-z0-9_-]{8,128}$').hasMatch(id)) return 'a-$id';
    } catch (_) {}
    try {
      final prefs = await SharedPreferences.getInstance();
      var id = prefs.getString('device_id');
      if (id == null) {
        final r = Random.secure();
        id = 'r-${List.generate(24, (_) => r.nextInt(16).toRadixString(16)).join()}';
        await prefs.setString('device_id', id);
      }
      return id;
    } catch (_) {
      return null;
    }
  }

  /// Whether a session cookie is stored, so start-up can skip the login screen without waiting for the network.
  Future<bool> hasSession() async {
    final has = await _withCookies(() async =>
        (await _jar.loadForRequest(Uri.parse(base))).any((c) => c.name != 'ol_invite' && c.value.isNotEmpty));
    if (!has) Track.setAccount(null, verified: true);
    return has;
  }

  Future<dynamic> _req(String method, String path, {Object? body, String? idempotency}) async {
    final requests = _requests;
    final options = Options(method: method, contentType: body == null ? null : 'application/json',
        headers: idempotency == null ? null : {'Idempotency-Key': idempotency})
        .compose(_dio.options, path, data: body, cancelToken: requests);
    final String cookie;
    try {
      cookie = await _withCookies(() {
        _checkSession(requests);
        return _cookies.loadCookies(options);
      });
    } catch (_) {
      _checkSession(requests);
      throw ApiError(0, 'NETWORK', L('读取登录状态失败，请重试', 'Could not read your sign-in status, please try again'));
    }
    _checkSession(requests);
    if (cookie.isNotEmpty) options.headers[HttpHeaders.cookieHeader] = cookie;
    final Response<dynamic> r;
    try {
      r = await _fetchOnce(options, requests);
    } on DioException catch (e) {
      _checkSession(requests);
      throw _network(e);
    }
    _checkSession(requests);
    if (r.headers[HttpHeaders.setCookieHeader]?.isNotEmpty == true) {
      await _withCookies(() {
        _checkSession(requests);
        return _cookies.saveCookies(r);
      });
      _checkSession(requests);
    }
    final status = r.statusCode ?? 0;
    final j = r.data;
    if (status >= 400) {
      final e = j is Map && j['error'] is Map ? j['error'] as Map : null;
      final code = e?['code'] as String? ?? (status >= 500 ? 'SERVICE_UNAVAILABLE' : 'REQUEST_FAILED');
      if (status == 401 || code == 'UNAUTHENTICATED' || code == 'AUTH_REQUIRED') onSessionExpired?.call();
      throw ApiError(status, code, e?['message'] as String? ?? L('服务暂不可用（$status）', 'Service unavailable ($status)'), details: e?['details']);
    }
    if (j is! Map) throw ApiError(status, 'RESPONSE_INVALID', L('服务返回了无法识别的数据（$status）', 'The service sent data the app does not understand ($status)'));
    return j['data'];
  }

  /// A connect timeout means nothing reached the server, so trying once more is safe for any method. Phones on a
  /// proxy or flaky mobile data drop a fresh socket now and then (2026-11-23: a nickname save never reached nginx while
  /// the requests around it did).
  Future<Response<dynamic>> _fetchOnce(RequestOptions options, CancelToken requests) async {
    for (var attempt = 0;; attempt++) {
      try {
        return await _dio.fetch<dynamic>(options);
      } on DioException catch (e) {
        if (attempt >= 2 || !_notSent(e)) rethrow;
        _checkSession(requests);
        await Future<void>.delayed(Duration(milliseconds: 300 + attempt * 500));
        _checkSession(requests);
      }
    }
  }

  /// Failures that happen before any byte of the request reaches the server: safe to retry for any method.
  /// (2026-11-23: on the user's proxied network, fresh TLS connections are sometimes cut mid-handshake.)
  static bool _notSent(DioException e) {
    final inner = e.error;
    return e.type == DioExceptionType.connectionTimeout || inner is HandshakeException
        || (e.type == DioExceptionType.connectionError && inner is SocketException);
  }

  /// Says what kind of network failure it was, so a report from a phone can be acted on.
  ApiError _network(DioException e) {
    final inner = e.error;
    final host = Uri.parse(base).host;
    final msg = switch (e.type) {
      DioExceptionType.connectionTimeout => L('连接 $host 超时。请检查手机网络，或换 Wi-Fi / 移动数据再试', 'Connecting to $host timed out. Check your connection, or switch between Wi-Fi and mobile data'),
      DioExceptionType.receiveTimeout || DioExceptionType.sendTimeout => L('服务器响应太慢，请稍后再试', 'The server is responding slowly, please try again shortly'),
      DioExceptionType.badCertificate => L('证书校验失败。请检查手机日期和时间是否正确', 'Certificate check failed. Make sure the phone\'s date and time are correct'),
      _ when inner is HandshakeException => L('安全连接失败（${inner.osError?.message ?? inner.message}）。请检查手机日期和时间', 'Secure connection failed (${inner.osError?.message ?? inner.message}). Check the phone\'s date and time'),
      _ when inner is SocketException && (inner.message.contains('lookup') || inner.osError?.errorCode == 7) => L('找不到服务器 $host（域名解析失败）。请换个网络再试', 'Cannot find $host (DNS lookup failed). Try another network'),
      _ when inner is SocketException => L('连不上服务器 $host（${inner.osError?.message ?? inner.message}）', 'Cannot reach $host (${inner.osError?.message ?? inner.message})'),
      DioExceptionType.connectionError => L('连不上服务器 $host，请检查网络后重试', 'Cannot reach $host, check your connection and try again'),
      _ => L('网络连接失败，请检查网络后重试', 'Network error, check your connection and try again'),
    };
    return ApiError(0, 'NETWORK', msg);
  }

  // ------------------------------------------------------------------ account
  Future<Map<String, dynamic>?> meRaw() async {
    try {
      final raw = await _req('GET', '/auth/me') as Map<String, dynamic>;
      _bindAccount(raw);
      return raw;
    } on ApiError catch (e) {
      if (e.status == 401) {
        Track.setAccount(null, verified: true);
        return null;
      }
      rethrow;
    }
  }

  Future<Map<String, dynamic>> login(String email, String password) async {
    final raw = await _req('POST', '/auth/login', body: {'email': email, 'password': password}) as Map<String, dynamic>;
    _bindAccount(raw);
    return raw;
  }

  /// Keeps analytics batches on the account whose cookie is stored. Events are never sent with a cookie from another
  /// sign-in; a failed or expired session stops authenticated sends until the same account signs in again.
  void _bindAccount(Map<String, dynamic> raw) {
    final id = raw['id'];
    Track.setAccount(id is String ? id : null, verified: true);
  }

  /// Invalidate in-flight requests before clearing disk state. Server logout uses only the old cookie.
  Future<void> clearSession({bool revoke = false}) async {
    // Stop authenticated analytics before the cookie disappears: a batch cannot race into the next sign-in.
    Track.setAccount(null);
    cancelRequests();
    final cookie = await _withCookies(() async {
      try {
        if (revoke) return CookieManager.getCookies(await _jar.loadForRequest(Uri.parse('$base/api/auth/logout')));
        return '';
      } finally {
        await _jar.deleteAll();
      }
    });
    // The jar is empty now, so signed-out events can be sent without being attributed to a previous session.
    Track.setAccount(null, verified: true);
    if (cookie.isNotEmpty) unawaited(_revoke(cookie));
  }

  Future<void> _revoke(String cookie) async {
    try {
      await _dio.post<dynamic>('/auth/logout', data: const <String, dynamic>{},
          options: Options(contentType: 'application/json', headers: {HttpHeaders.cookieHeader: cookie}));
    } catch (_) {
      // Local logout already completed.
    }
  }

  Future<bool> emailCodeRequired() async => ((await _req('GET', '/auth/register/email-code')) as Map)['required'] == true;

  /// Sends the 6-digit registration code; returns seconds until another may be requested.
  Future<int> sendEmailCode(String email) async {
    final d = await _req('POST', '/auth/register/email-code', body: {'email': email}) as Map;
    return (d['resendAfterSeconds'] as num?)?.toInt() ?? 60;
  }

  /// Sends a 6-digit email sign-in code (works for both existing buyers and new accounts).
  Future<int> sendEmailSignInCode(String email) async {
    final d = await _req('POST', '/auth/email-signin/code', body: {'email': email}) as Map;
    return (d['resendAfterSeconds'] as num?)?.toInt() ?? 60;
  }

  Future<Map<String, dynamic>> emailSignIn({required String email, required String emailCode}) async {
    final raw = await _req('POST', '/auth/email-signin', body: {'email': email, 'emailCode': emailCode}) as Map<String, dynamic>;
    _bindAccount(raw);
    return raw;
  }

  Future<Map<String, dynamic>> register({required String email, required String password, required String displayName, String? emailCode}) async {
    final raw = await _req('POST', '/auth/register', body: {
      'email': email,
      'password': password,
      'displayName': displayName,
      'emailCode': ?emailCode,
    }) as Map<String, dynamic>;
    _bindAccount(raw);
    return raw;
  }

  /// Launch campaigns: which offers are on and whether this account can still use them (see campaigns.ts).
  Future<Map<String, dynamic>> campaigns() async => await _req('GET', '/ownline/campaigns') as Map<String, dynamic>;

  /// Claims the free trial number; returns the completed order (its number is the new lease).
  Future<Map<String, dynamic>> claimTrial() async => await _req('POST', '/ownline/campaigns/trial', body: <String, dynamic>{}) as Map<String, dynamic>;

  /// Redeems a gift code; returns the bonus cents added.
  Future<int> redeemGift(String code) async => ((await _req('POST', '/ownline/campaigns/redeem', body: {'code': code})) as Map)['points'] as int;

  Future<void> forgotPassword(String email) => _req('POST', '/auth/forgot-password', body: {'email': email});

  /// Signed-in password change. The server keeps this session and signs out every other device.
  Future<void> changePassword(String current, String next) =>
      _req('PATCH', '/account/profile', body: {'field': 'password', 'currentPassword': current, 'newPassword': next});

  /// The name shown in 我的 and to the shop (1–80 characters).
  Future<void> updateDisplayName(String name) => _req('PATCH', '/account/profile', body: {'field': 'displayName', 'displayName': name});

  /// Sends feedback from 我的 → 意见反馈 (stored on the server, read in the admin console).
  Future<void> sendFeedback({required String body, String? contact, String? appVersion, String? device, String? lang}) => _req('POST', '/ownline/feedback', body: {
        'body': body,
        if (contact != null && contact.isNotEmpty) 'contact': contact,
        'source': 'APP',
        if (appVersion != null && appVersion.isNotEmpty) 'appVersion': appVersion,
        if (device != null && device.isNotEmpty) 'device': device.length > 80 ? device.substring(0, 80) : device,
        'lang': ?lang,
      });

  // ------------------------------------------------------------------ numbers and messages
  Future<List<Map<String, dynamic>>> leasesRaw() async {
    final d = await _req('GET', '/ownline/leases') as Map<String, dynamic>;
    return [for (final x in d['items'] as List) x as Map<String, dynamic>];
  }

  Future<(List<Msg>, String?)> messages(String leaseId, {String? cursor}) async {
    final q = cursor == null ? '' : '?cursor=${Uri.encodeQueryComponent(cursor)}';
    final d = await _req('GET', '/ownline/leases/${Uri.encodeComponent(leaseId)}/messages$q') as Map<String, dynamic>;
    return ([for (final x in d['items'] as List) Msg.fromJson(x as Map<String, dynamic>)], d['nextCursor'] as String?);
  }

  /// Asks the carrier for this number's quota now (the server allows one check per number every 30 seconds).
  /// Returns UPDATED, NO_DATA or TOO_SOON.
  Future<String> refreshQuota(String leaseId) async {
    final d = await _req('POST', '/ownline/leases/${Uri.encodeComponent(leaseId)}/quota/refresh', body: <String, dynamic>{}) as Map;
    return d['result'] as String? ?? 'NO_DATA';
  }

  /// [ids] limits it to those messages (at most 200); without it every message of the lease is marked.
  Future<int> markRead(String leaseId, {List<String>? ids}) async {
    final d = await _req('POST', '/ownline/leases/${Uri.encodeComponent(leaseId)}/messages/read', body: <String, dynamic>{'ids': ?ids}) as Map;
    return (d['updated'] as num).toInt();
  }

  // ------------------------------------------------------------------ buying (tier selling: pick → hold → order)
  Future<TierStock> tiers({String? area}) async => TierStock.fromJson(await _req('GET', '/ownline/catalog/tiers${area == null ? '' : '?area=$area'}') as Map<String, dynamic>);

  Future<List<AreaStock>> areas() async {
    final d = await _req('GET', '/ownline/catalog/areas?country=us') as Map<String, dynamic>;
    return [for (final x in d['areas'] as List) AreaStock.fromJson(x as Map<String, dynamic>)];
  }

  Future<String> pick(Tier t, {String? area}) async =>
      ((await _req('POST', '/ownline/catalog/pick', body: {'minDays': t.minDays, 'maxDays': t.maxDays, 'area': ?area})) as Map)['numberId'] as String;

  /// Self-pick: numbers for sale, optionally in one area and containing [digits] anywhere in the 10-digit number.
  Future<(List<CatalogNumber>, String?)> catalogNumbers({String? area, String digits = '', String? cursor}) async {
    final q = <String, String>{'country': 'us', 'limit': '30', 'area': ?area, if (digits.isNotEmpty) 'digits': digits, 'cursor': ?cursor};
    final d = await _req('GET', '/ownline/catalog/numbers?${Uri(queryParameters: q).query}') as Map<String, dynamic>;
    return ([for (final x in d['items'] as List) CatalogNumber.fromJson(x as Map<String, dynamic>)], d['nextCursor'] as String?);
  }

  /// Every purchase, renewal and pack, newest first.
  Future<(List<OrderItem>, String?)> orders({String? cursor}) async {
    final d = await _req('GET', '/ownline/orders${cursor == null ? '' : '?cursor=${Uri.encodeQueryComponent(cursor)}'}') as Map<String, dynamic>;
    return ([for (final x in d['items'] as List) OrderItem.fromJson(x as Map<String, dynamic>)], d['nextCursor'] as String?);
  }

  Future<OrderItem> orderItem(String id) async => OrderItem.fromJson(await _req('GET', '/ownline/orders/${Uri.encodeComponent(id)}') as Map<String, dynamic>);

  Future<NumberHold> hold(String numberId) async => NumberHold.fromJson(await _req('POST', '/ownline/holds', body: {'numberId': numberId}) as Map<String, dynamic>);

  Future<void> releaseHold(String holdId) => _req('DELETE', '/ownline/holds/${Uri.encodeComponent(holdId)}');

  Future<Order> rent(String holdId, Plan p, String key) async =>
      Order.fromJson(await _req('POST', '/ownline/orders', body: {'holdId': holdId, 'planDays': p.days, 'quoteVersion': p.quoteVersion}, idempotency: key) as Map<String, dynamic>);

  Future<Order> order(String id) async => Order.fromJson(await _req('GET', '/ownline/orders/${Uri.encodeComponent(id)}') as Map<String, dynamic>);

  // ------------------------------------------------------------------ renewal
  Future<(bool, List<RenewOption>)> renewalOptions(String leaseId) async {
    final d = await _req('GET', '/ownline/leases/${Uri.encodeComponent(leaseId)}/renewal-options') as Map<String, dynamic>;
    return (d['renewable'] == true, [for (final x in d['options'] as List) RenewOption.fromJson(x as Map<String, dynamic>)]);
  }

  Future<Order> renew(String leaseId, RenewOption o, String key) async => Order.fromJson(
      await _req('POST', '/ownline/leases/${Uri.encodeComponent(leaseId)}/renewals', body: {'planDays': o.days, 'quoteVersion': o.quoteVersion}, idempotency: key) as Map<String, dynamic>);

  // ------------------------------------------------------------------ referral
  /// Stores an invite code the way the website does (the `ol_invite` cookie); the register call then binds the inviter.
  Future<void> setInvite(String? code) async {
    final uri = Uri.parse(base);
    final c = Cookie('ol_invite', code ?? '')
      ..path = '/'
      ..maxAge = code == null ? 0 : 30 * 86400;
    final requests = _requests;
    await _withCookies(() {
      _checkSession(requests);
      return _jar.saveFromResponse(uri, [c]);
    });
    _checkSession(requests);
  }

  Future<Referral> referral() async => Referral.fromJson(await _req('GET', '/ownline/referral') as Map<String, dynamic>);

  Future<(List<RefFriend>, String?)> referralFriends({String? cursor}) async {
    final d = await _req('GET', '/ownline/referral/friends?limit=30${cursor == null ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}') as Map<String, dynamic>;
    return ([for (final x in d['items'] as List) RefFriend.fromJson(x as Map<String, dynamic>)], d['nextCursor'] as String?);
  }

  Future<(List<RefReward>, String?)> referralRewards({String? cursor}) async {
    final d = await _req('GET', '/ownline/referral/rewards?limit=30${cursor == null ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}') as Map<String, dynamic>;
    return ([for (final x in d['items'] as List) RefReward.fromJson(x as Map<String, dynamic>)], d['nextCursor'] as String?);
  }

  // ------------------------------------------------------------------ wallet history
  Future<(int, int, List<WalletEntry>, String?)> wallet({String? cursor}) async {
    final d = await _req('GET', '/ownline/points?limit=30${cursor == null ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}') as Map<String, dynamic>;
    return (
      (d['balance'] as num?)?.toInt() ?? 0,
      (d['bonus'] as num?)?.toInt() ?? 0,
      [for (final x in d['items'] as List) WalletEntry.fromJson(x as Map<String, dynamic>)],
      d['nextCursor'] as String?,
    );
  }

  // ------------------------------------------------------------------ USDT & Stripe top-up
  Future<RechargeOverview> rechargeOverview() async => RechargeOverview.fromJson(await _req('GET', '/ownline/recharge') as Map<String, dynamic>);

  Future<RechargeOrder> createRecharge(int amountMinor, String key, {TopUpMethod method = TopUpMethod.usdt}) async =>
      RechargeOrder.fromJson(await _req('POST', '/ownline/recharge/orders', body: {
        'amountMinor': amountMinor,
        'idempotencyKey': key,
        if (method == TopUpMethod.card) 'paymentMethod': 'STRIPE',
        if (method == TopUpMethod.wechatPay) 'paymentMethod': 'WECHAT_PAY',
      }) as Map<String, dynamic>);

  Future<RechargeOrder> rechargeOrder(String id) async =>
      RechargeOrder.fromJson(await _req('GET', '/ownline/recharge/orders/${Uri.encodeComponent(id)}') as Map<String, dynamic>);

  /// The newest top-up still waiting for payment, so a buyer who left the payment page can come back to it.
  Future<RechargeOrder?> pendingRecharge() async {
    final d = await _req('GET', '/ownline/recharge/records?status=PENDING&pageSize=1');
    if (d is! List || d.isEmpty) return null;
    return rechargeOrder((d.first as Map)['id'] as String);
  }

  /// Give up an unpaid top-up. Refused (RECHARGE_ALREADY_PAID) once the gateway has seen the transfer; a transfer
  /// that arrives later is still credited by the server.
  Future<RechargeOrder> cancelRecharge(String id) async =>
      RechargeOrder.fromJson(await _req('POST', '/ownline/recharge/orders/${Uri.encodeComponent(id)}/cancel', body: const <String, dynamic>{}) as Map<String, dynamic>);

  Future<RechargeOrder> refreshRecharge(String id) async =>
      RechargeOrder.fromJson(await _req('POST', '/ownline/recharge/orders/${Uri.encodeComponent(id)}/refresh', body: const <String, dynamic>{}) as Map<String, dynamic>);
}

String errorText(Object e) {
  if (e is SessionChanged) return L('登录状态已变化，请重试', 'Your sign-in changed, please try again');
  if (e is! ApiError) return L('出了点问题，请重试', 'Something went wrong, please try again');
  final known = {
    'INVALID_CREDENTIALS': L('邮箱或密码不正确', 'Wrong email or password'),
    'INVALID_CURRENT_PASSWORD': L('当前密码不对', 'The current password is wrong'),
    'RECHARGE_ALREADY_PAID': L('这笔已经付过款了，不能取消，到账后余额会自动增加', 'This one is already paid and can\'t be cancelled; your balance updates once it arrives'),
    'RATE_LIMITED': L('尝试太频繁，请稍后再试', 'Too many attempts, please wait a moment'),
    'ACCOUNT_DISABLED': L('账号已停用', 'This account is disabled'),
    'ACCOUNT_RESTRICTED': L('账号受限，请联系客服', 'This account is restricted, please contact support'),
    'ORIGIN_REJECTED': L('服务地址与站点不匹配', 'The service address does not match this site'),
    'VALIDATION_ERROR': L('请检查填写的内容', 'Please check what you entered'),
    'EMAIL_EXISTS': L('这个邮箱已经注册过，直接登录就行', 'This email already has an account — just sign in'),
    'EMAIL_CODE_REQUIRED': L('请先获取邮箱验证码', 'Get the email code first'),
    'EMAIL_CODE_INVALID': L('验证码不对，请再看一下邮件', 'That code is wrong, check the email again'),
    'EMAIL_CODE_EXPIRED': L('验证码过期了，请重新获取', 'The code expired, get a new one'),
    'EMAIL_CODE_TOO_SOON': L('刚发过验证码，请稍等一会儿再获取', 'A code was just sent, please wait a moment'),
    'EMAIL_CODE_LIMIT': L('今天获取验证码的次数太多了', 'Too many codes requested today'),
    'EMAIL_DELIVERY_FAILED': L('邮件发送失败，请稍后再试', 'Could not send the email, please try again later'),
    'INSUFFICIENT_POINTS': L('余额不足，请先充值', 'Not enough balance, please top up first'),
    'NUMBER_TAKEN': L('这个号码刚被别人拿走了，请再开一次', 'Someone just took that number, please try again'),
    'TIER_SOLD_OUT': L('这一档暂时没有号码了，换一档试试', 'This pack is sold out for now, try another'),
    'HOLD_LIMIT_EXCEEDED': L('当前网络下锁定的号码太多，请几分钟后再试', 'Too many numbers are held from this network, try again in a few minutes'),
    'HOLD_EXPIRED': L('锁定已过期，请再开一次', 'The hold expired, please try again'),
    'PRICE_CHANGED': L('价格刚刚更新，请再试一次', 'The price just changed, please try again'),
    'PLAN_UNAVAILABLE': L('这个时长现在买不了，换一个试试', 'This length isn\'t available now, try another'),
    'LEASE_NOT_RENEWABLE': L('这个号码现在不能续费', 'This number can\'t be renewed right now'),
    'IDEMPOTENCY_CONFLICT': L('这笔请求已经处理过，请关闭后刷新查看', 'This request was already processed; close and refresh to check'),
    'RECHARGE_DISABLED': L('充值暂未开放', 'Top-ups are not open yet'),
    'RECHARGE_AMOUNT_INVALID': L('充值金额不在允许范围内', 'That amount is outside the allowed range'),
    'CARD_MINIMUM': L('银行卡充值未达到最低起充金额，请调高金额', 'Card top-ups start at the minimum amount; choose a larger amount'),
    'WECHAT_PAY_MINIMUM': L('微信支付未达到最低起充金额，请调高金额', 'WeChat Pay top-ups start at the minimum amount; choose a larger amount'),
    'RECHARGE_PENDING_LIMIT': L('未完成的在线充值订单太多了，请先继续付款或取消上一笔', 'Too many unfinished Stripe orders — finish or cancel an open one first'),
    'PAYMENT_METHOD_UNAVAILABLE': L('当前支付方式暂不可用，请换一种试试', 'This payment method isn\'t available right now, try another'),
    'EMAIL_DISPOSABLE_BLOCKED': L('不支持临时邮箱，请换用常用邮箱', 'Temporary email addresses aren\'t supported; use a regular email'),
    'PAYMENT_PROVIDER_UNAVAILABLE': L('支付通道暂时不可用，请稍后再试', 'Payments are unavailable right now, please try again later'),
    // Launch campaigns (services/core/src/ownline/campaigns.ts).
    'FEEDBACK_TOO_MANY': L('今天发的反馈有点多了，明天再来吧', 'That is a lot of feedback for one day; please try again tomorrow'),
    'CAMPAIGN_CLOSED': L('活动现在没有开放', 'This offer is not open right now'),
    'GIFT_CODE_INVALID': L('这个兑换码不存在，请检查一下', 'This code does not exist, please check it'),
    'GIFT_CODE_EXPIRED': L('这个兑换码已经过期了', 'This code has expired'),
    'GIFT_CODE_USED': L('这个兑换码已经被用过了', 'This code has already been used'),
    'GIFT_CODE_ALREADY_REDEEMED': L('你已经用过这一批的兑换码了', 'You have already used a code from this batch'),
    'GIFT_CODE_DEVICE_USED': L('这台手机已经用过这一批的兑换码了', 'This phone has already used a code from this batch'),
    'GIFT_CODE_LOCKED': L('输错次数太多，请一小时后再试', 'Too many wrong codes; try again in an hour'),
    'SELF_SERVICE_REQUIRED': L('这个账号不能使用兑换码', 'This account can\'t use gift codes'),
    'TRIAL_NOT_ELIGIBLE': L('体验号只给还没有拿过号码的账号', 'The trial number is for accounts that haven\'t had a number yet'),
    'TRIAL_SOLD_OUT': L('体验号已经领完了', 'All trial numbers have been claimed'),
    'TRIAL_TODAY_SOLD_OUT': L('今天的体验号领完了，明天再来', 'Today\'s trial numbers are gone; try again tomorrow'),
    'TRIAL_DEVICE_USED': L('这台手机已经领过体验号了', 'This phone has already claimed a trial number'),
    'TRIAL_NETWORK_LIMIT': L('这个网络今天领得太多了，请换个网络或明天再试', 'Too many trial numbers from this network today'),
  };
  final hit = known[e.code];
  if (hit != null) return hit;
  // The server writes its messages in English; a Chinese screen never shows them raw.
  if (!Lang.en && !RegExp(r'[一-鿿]').hasMatch(e.message)) return '操作没有成功，请稍后再试（${e.code}）';
  return e.message;
}
