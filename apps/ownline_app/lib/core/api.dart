import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:cookie_jar/cookie_jar.dart';
import 'package:dio/dio.dart';
import 'package:dio_cookie_manager/dio_cookie_manager.dart';
import 'package:path_provider/path_provider.dart';

import 'models.dart';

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
  static const base = String.fromEnvironment('API_BASE', defaultValue: 'https://www.mime.monster');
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
  }

  /// Whether a session cookie is stored, so start-up can skip the login screen without waiting for the network.
  Future<bool> hasSession() => _withCookies(() async => (await _jar.loadForRequest(Uri.parse(base))).isNotEmpty);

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
      throw ApiError(0, 'NETWORK', '读取登录状态失败，请重试');
    }
    _checkSession(requests);
    if (cookie.isNotEmpty) options.headers[HttpHeaders.cookieHeader] = cookie;
    final Response<dynamic> r;
    try {
      r = await _dio.fetch<dynamic>(options);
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
      throw ApiError(status, code, e?['message'] as String? ?? '服务暂不可用（$status）', details: e?['details']);
    }
    if (j is! Map) throw ApiError(status, 'RESPONSE_INVALID', '服务返回了无法识别的数据（$status）');
    return j['data'];
  }

  /// Says what kind of network failure it was, so a report from a phone can be acted on.
  ApiError _network(DioException e) {
    final inner = e.error;
    final host = Uri.parse(base).host;
    final msg = switch (e.type) {
      DioExceptionType.connectionTimeout => '连接 $host 超时。请检查手机网络，或换 Wi-Fi / 移动数据再试',
      DioExceptionType.receiveTimeout || DioExceptionType.sendTimeout => '服务器响应太慢，请稍后再试',
      DioExceptionType.badCertificate => '证书校验失败。请检查手机日期和时间是否正确',
      _ when inner is HandshakeException => '安全连接失败（${inner.osError?.message ?? inner.message}）。请检查手机日期和时间',
      _ when inner is SocketException && (inner.message.contains('lookup') || inner.osError?.errorCode == 7) => '找不到服务器 $host（域名解析失败）。请换个网络再试',
      _ when inner is SocketException => '连不上服务器 $host（${inner.osError?.message ?? inner.message}）',
      DioExceptionType.connectionError => '连不上服务器 $host，请检查网络后重试',
      _ => '网络连接失败，请检查网络后重试',
    };
    return ApiError(0, 'NETWORK', msg);
  }

  // ------------------------------------------------------------------ account
  Future<Map<String, dynamic>?> meRaw() async {
    try {
      return await _req('GET', '/auth/me') as Map<String, dynamic>;
    } on ApiError catch (e) {
      if (e.status == 401) return null;
      rethrow;
    }
  }

  Future<Map<String, dynamic>> login(String email, String password) async =>
      await _req('POST', '/auth/login', body: {'email': email, 'password': password}) as Map<String, dynamic>;

  /// Invalidate in-flight requests before clearing disk state. Server logout uses only the old cookie.
  Future<void> clearSession({bool revoke = false}) async {
    cancelRequests();
    final cookie = await _withCookies(() async {
      try {
        if (revoke) return CookieManager.getCookies(await _jar.loadForRequest(Uri.parse('$base/api/auth/logout')));
        return '';
      } finally {
        await _jar.deleteAll();
      }
    });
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

  Future<Map<String, dynamic>> register({required String email, required String password, required String displayName, String? emailCode}) async =>
      await _req('POST', '/auth/register', body: {
        'email': email,
        'password': password,
        'displayName': displayName,
        'emailCode': ?emailCode,
      }) as Map<String, dynamic>;

  Future<void> forgotPassword(String email) => _req('POST', '/auth/forgot-password', body: {'email': email});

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

  /// [ids] limits it to those messages (at most 200); without it every message of the lease is marked.
  Future<void> markRead(String leaseId, {List<String>? ids}) =>
      _req('POST', '/ownline/leases/${Uri.encodeComponent(leaseId)}/messages/read', body: <String, dynamic>{'ids': ?ids});

  // ------------------------------------------------------------------ buying (tier selling: pick → hold → order)
  Future<TierStock> tiers({String? area}) async => TierStock.fromJson(await _req('GET', '/ownline/catalog/tiers${area == null ? '' : '?area=$area'}') as Map<String, dynamic>);

  Future<List<AreaStock>> areas() async {
    final d = await _req('GET', '/ownline/catalog/areas?country=us') as Map<String, dynamic>;
    return [for (final x in d['areas'] as List) AreaStock.fromJson(x as Map<String, dynamic>)];
  }

  Future<String> pick(Tier t, {String? area}) async =>
      ((await _req('POST', '/ownline/catalog/pick', body: {'minDays': t.minDays, 'maxDays': t.maxDays, 'area': ?area})) as Map)['numberId'] as String;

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

  // ------------------------------------------------------------------ USDT top-up
  Future<RechargeOverview> rechargeOverview() async => RechargeOverview.fromJson(await _req('GET', '/ownline/recharge') as Map<String, dynamic>);

  Future<RechargeOrder> createRecharge(int amountMinor, String key) async =>
      RechargeOrder.fromJson(await _req('POST', '/ownline/recharge/orders', body: {'amountMinor': amountMinor, 'idempotencyKey': key}) as Map<String, dynamic>);

  Future<RechargeOrder> rechargeOrder(String id) async =>
      RechargeOrder.fromJson(await _req('GET', '/ownline/recharge/orders/${Uri.encodeComponent(id)}') as Map<String, dynamic>);

  /// The newest top-up still waiting for payment, so a buyer who left the payment page can come back to it.
  Future<RechargeOrder?> pendingRecharge() async {
    final d = await _req('GET', '/ownline/recharge/records?status=PENDING&pageSize=1');
    if (d is! List || d.isEmpty) return null;
    return rechargeOrder((d.first as Map)['id'] as String);
  }

  Future<RechargeOrder> refreshRecharge(String id) async =>
      RechargeOrder.fromJson(await _req('POST', '/ownline/recharge/orders/${Uri.encodeComponent(id)}/refresh', body: const <String, dynamic>{}) as Map<String, dynamic>);
}

String errorText(Object e) {
  if (e is SessionChanged) return '登录状态已变化，请重试';
  if (e is! ApiError) return '出了点问题，请重试';
  const known = {
    'INVALID_CREDENTIALS': '邮箱或密码不正确',
    'RATE_LIMITED': '尝试太频繁，请稍后再试',
    'ACCOUNT_DISABLED': '账号已停用',
    'ACCOUNT_RESTRICTED': '账号受限，请联系客服',
    'ORIGIN_REJECTED': '服务地址与站点不匹配',
    'VALIDATION_ERROR': '请检查填写的内容',
    'EMAIL_EXISTS': '这个邮箱已经注册过，直接登录就行',
    'EMAIL_CODE_REQUIRED': '请先获取邮箱验证码',
    'EMAIL_CODE_INVALID': '验证码不对，请再看一下邮件',
    'EMAIL_CODE_EXPIRED': '验证码过期了，请重新获取',
    'EMAIL_CODE_TOO_SOON': '刚发过验证码，请稍等一会儿再获取',
    'EMAIL_CODE_LIMIT': '今天获取验证码的次数太多了',
    'EMAIL_DELIVERY_FAILED': '邮件发送失败，请稍后再试',
    'INSUFFICIENT_POINTS': '余额不足，请先充值',
    'NUMBER_TAKEN': '这个号码刚被别人拿走了，请再开一次',
    'TIER_SOLD_OUT': '这一档暂时没有号码了，换一档试试',
    'HOLD_LIMIT_EXCEEDED': '当前网络下锁定的号码太多，请几分钟后再试',
    'HOLD_EXPIRED': '锁定已过期，请再开一次',
    'PRICE_CHANGED': '价格刚刚更新，请再试一次',
    'PLAN_UNAVAILABLE': '这个时长现在买不了，换一个试试',
    'LEASE_NOT_RENEWABLE': '这个号码现在不能续费',
    'RECHARGE_DISABLED': '充值暂未开放',
    'RECHARGE_AMOUNT_INVALID': '充值金额不在允许范围内',
    'PAYMENT_PROVIDER_UNAVAILABLE': '支付通道暂时不可用，请稍后再试',
  };
  return known[e.code] ?? e.message;
}
