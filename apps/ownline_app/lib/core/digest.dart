import 'models.dart';
import 'sender.dart';
import 'i18n.dart';

/// One service (OpenAI, WeChat…) that has sent codes to a number.
class ServiceStat {
  ServiceStat(this.who, this.msgs);
  final SenderLabel who;
  final List<Msg> msgs; // newest first
  DateTime get last => msgs.first.receivedAt;
}

/// Services that sent codes, most recent first. This is also "which accounts is this number tied to".
List<ServiceStat> servicesOf(List<Msg> msgs) {
  final by = <String, List<Msg>>{};
  for (final m in msgs.where((m) => m.code != null)) {
    (by[m.who.label] ??= []).add(m);
  }
  final out = [for (final e in by.values) ServiceStat(e.first.who, e)];
  out.sort((a, b) => b.last.compareTo(a.last));
  return out;
}

Msg? latestCode(List<Msg> msgs) {
  for (final m in msgs) {
    if (m.code != null) return m;
  }
  return null;
}

List<Msg> notices(List<Msg> msgs) => msgs.where((m) => m.code == null).toList();

String dayLabel(DateTime t) {
  final now = DateTime.now();
  final d = DateTime(t.year, t.month, t.day);
  final today = DateTime(now.year, now.month, now.day);
  final diff = today.difference(d).inDays;
  if (diff == 0) return L('今天', 'Today');
  if (diff == 1) return L('昨天', 'Yesterday');
  return L('${t.month} 月 ${t.day} 日', '${monthName(t.month)} ${t.day}');
}

String clock(DateTime t) => '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

/// Messages per day for the last [days] days, oldest first.
List<int> perDay(List<Msg> msgs, int days) {
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  return List.generate(days, (k) {
    final day = today.subtract(Duration(days: days - 1 - k));
    final next = day.add(const Duration(days: 1));
    return msgs.where((m) {
      final t = m.receivedAt.toLocal();
      return !t.isBefore(day) && t.isBefore(next);
    }).length;
  });
}

String fullDate(DateTime t) => L('${t.year} 年 ${t.month} 月 ${t.day} 日', '${monthName(t.month)} ${t.day}, ${t.year}');
