import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'copilot_fx.dart';
import 'dx_api.dart';
import 'dx_track.dart';
import 'motion.dart';
import 'store.dart';
import 'tokens.dart';

String _catLabel(String cat, bool zh) => switch (cat) {
      'OTP' => zh ? '验证码已过滤' : 'OTP Filtered',
      'SYSTEM_NOTICE' => zh ? '系统通知' : 'System Notice',
      'MARKETING' => zh ? '营销推广' : 'Marketing',
      'RISK_SUSPECT' => zh ? '风险预警' : 'Risk Alert',
      _ => zh ? '真人沟通' : 'Human',
    };

Color _catColor(String cat, DxColors c) => switch (cat) { 'RISK_SUSPECT' => c.red, 'OTP' => c.green, 'MARKETING' => c.amber, 'SYSTEM_NOTICE' => c.inkSoft, _ => c.accent };

String _hintLabel(String kind, bool zh) => switch (kind) { 'DATE_TIME' => zh ? '时间' : 'Date/Time', 'AMOUNT' => zh ? '金额' : 'Amount', 'NEGATION' => zh ? '否定' : 'Negation', _ => kind };

Color _hintColor(String kind, DxColors c) => switch (kind) { 'NEGATION' => c.red, 'AMOUNT' => c.amber, _ => c.accent };

String _warningText(String code, bool zh) => switch (code) {
      'PEER_STOPPED' => zh ? '对方已回复 STOP 退订，不建议再向该号码发送短信' : 'Recipient opted out (STOP); do not send further messages',
      'CANNOT_REPLY' => zh ? '该号码为短号或系统通道，无法直接回复' : 'Short code / non-replyable sender; cannot reply directly',
      'MULTI_SEGMENT_SMS' => zh ? '英文草稿超过单条短信长度，发送将按多段计费' : 'Draft exceeds 1 SMS segment and will be billed as multiple segments',
      'PROMPT_INJECTION_DETECTED' => zh ? '来信疑似包含诱导/注入指令，请仔细核对内容谨防诈骗' : 'Suspicious / prompt-injection text detected in incoming SMS',
      'LEASE_NOT_ACTIVE' => zh ? '当前号码已过有效期，请先续费再发送' : 'Line expired; renew before sending',
      'CAPABILITY_NO_SEND' => zh ? '当前线路为仅收码档，需升级至收发档才可发送' : 'Current tier is receive-only; upgrade to send SMS',
      'SEND_DISABLED' => zh ? '系统发信开关暂未开启，当前仅可预览草稿' : 'Site sending is currently paused; draft preview only',
      _ => code,
    };

BoxDecoration _box(Color bg, double r, [Color? rim]) =>
    BoxDecoration(color: bg, borderRadius: BorderRadius.circular(r), border: rim == null ? null : Border.all(color: rim));

/// NoonPing Bird AI mascot avatar (circular crop, crisp at any size).
class DxBirdAvatar extends StatelessWidget {
  const DxBirdAvatar({super.key, this.size = 24, this.borderColor, this.borderWidth = 1.0});
  final double size;
  final Color? borderColor;
  final double borderWidth;

  @override
  Widget build(BuildContext context) {
    final img = ClipOval(
      child: Image.asset(
        'assets/images/noonping_bird.png',
        width: size,
        height: size,
        fit: BoxFit.cover,
        filterQuality: FilterQuality.medium,
      ),
    );
    if (borderColor == null) return img;
    return Container(
      width: size,
      height: size,
      padding: EdgeInsets.all(borderWidth),
      decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: borderColor!, width: borderWidth)),
      child: ClipOval(
        child: Image.asset('assets/images/noonping_bird.png', fit: BoxFit.cover, filterQuality: FilterQuality.medium),
      ),
    );
  }
}

/// Shared concise audit badge label + semantic color for both Chat AI Top Strip and Inbox thread rows.
(String, Color) dxCopilotBadge(DxCopilotSummaryDto summary, DxColors c, bool zh) => switch (summary.category) {
      'RISK_SUSPECT' => (zh ? '高风险' : 'Risk', c.red),
      'MARKETING' => (zh ? '营销' : 'Promo', c.amber),
      'OTP' => (zh ? '验证码' : 'OTP', c.green),
      'SYSTEM_NOTICE' => (zh ? '通知' : 'Notice', c.inkSoft),
      _ => summary.needsReply ? (zh ? '需回复' : 'Reply', c.accent) : (zh ? '安全' : 'Safe', c.green),
    };

/// Ultra-slim 1-line expandable AI audit strip pinned right below the chat top bar when AI Auto is ON.
/// Collapsed (~36-38px): bird avatar + concise badge + 1-line Chinese judgment + chevron.
/// Expanded: full summary (up to 4 lines) + checkHints + refresh button (+ risk warning if flagged).
class DxAiTopAuditStrip extends StatefulWidget {
  const DxAiTopAuditStrip({
    super.key,
    required this.colors,
    required this.zh,
    required this.hasInbound,
    required this.loading,
    required this.summary,
    this.error,
    required this.onRefresh,
  });

  final DxColors colors;
  final bool zh, hasInbound, loading;
  final DxCopilotSummaryDto? summary;
  final String? error;
  final VoidCallback onRefresh;

  @override
  State<DxAiTopAuditStrip> createState() => _DxAiTopAuditStripState();
}

class _DxAiTopAuditStripState extends State<DxAiTopAuditStrip> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final c = widget.colors;
    final zh = widget.zh;
    final s = widget.summary;
    final isRisk = s?.category == 'RISK_SUSPECT';
    final badge = s != null ? dxCopilotBadge(s, c, zh) : (zh ? 'AI 研判' : 'AI Audit', c.accent);
    final bg = isRisk ? c.redBg : c.glassStrong;
    final rim = isRisk ? c.red.withValues(alpha: 0.55) : c.rimStrong;

    final collapsedText = s != null
        ? s.summaryZh
        : (widget.loading
            ? (zh ? '正在研判来信…' : 'Auditing latest message…')
            : (widget.error != null
                ? (zh ? '研判暂不可用 · 点右侧重试' : 'Audit unavailable · tap to retry')
                : (widget.hasInbound
                    ? (zh ? 'AI 研判已就绪 · 点击展开刷新' : 'AI Audit ready · tap to refresh')
                    : (zh ? 'AI 自动已开启 · 收到来信后自动研判' : 'AI Auto on · audits new inbound'))));

    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 0, 14, 6),
      child: Container(
        decoration: _box(bg, 14, rim),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () {
              HapticFeedback.selectionClick();
              setState(() => _expanded = !_expanded);
            },
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 8),
              child: Row(children: [
                DxBirdAvatar(
                  size: 16,
                  borderColor: (isRisk ? c.red : c.accent).withValues(alpha: 0.65),
                  borderWidth: 0.8,
                ),
                const SizedBox(width: 6),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6.5, vertical: 1.5),
                  decoration: _box(badge.$2.withValues(alpha: 0.16), DxRadius.pill),
                  child: Text(badge.$1, style: DxType.meta(badge.$2, semi: true).copyWith(fontSize: 10.5)),
                ),
                const SizedBox(width: 7),
                Expanded(
                  child: Text(
                    collapsedText,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DxType.meta(isRisk ? c.red : c.inkSoft, semi: isRisk),
                  ),
                ),
                const SizedBox(width: 4),
                if (widget.loading)
                  Container(
                    width: 6.5,
                    height: 6.5,
                    margin: const EdgeInsets.only(right: 4),
                    decoration: BoxDecoration(color: c.accent, shape: BoxShape.circle),
                  ),
                AnimatedRotation(
                  turns: _expanded ? 0.5 : 0.0,
                  duration: const Duration(milliseconds: 180),
                  curve: DxM.smooth,
                  child: Icon(Icons.keyboard_arrow_down_rounded, size: 17, color: isRisk ? c.red : c.inkMuted),
                ),
              ]),
            ),
          ),
          AnimatedSize(
            duration: const Duration(milliseconds: 190),
            curve: DxM.smooth,
            alignment: Alignment.topCenter,
            child: _expanded
                ? Padding(
                    padding: const EdgeInsets.fromLTRB(11, 0, 11, 10),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                      Container(height: 1, color: c.divider),
                      const SizedBox(height: 8),
                      Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Expanded(
                          child: Text(
                            s != null
                                ? s.summaryZh
                                : (widget.error ?? collapsedText),
                            maxLines: 4,
                            overflow: TextOverflow.ellipsis,
                            style: DxType.sub(isRisk || (s == null && widget.error != null) ? c.red : c.ink),
                          ),
                        ),
                        if (widget.hasInbound) ...[
                          const SizedBox(width: 8),
                          DxPress(
                            scale: 0.92,
                            onTap: widget.loading
                                ? null
                                : () {
                                    HapticFeedback.selectionClick();
                                    widget.onRefresh();
                                  },
                            child: Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                              decoration: _box(c.glassLight, DxRadius.pill, c.rim),
                              child: Row(mainAxisSize: MainAxisSize.min, children: [
                                Icon(Icons.refresh_rounded, size: 13, color: c.inkSoft),
                                const SizedBox(width: 3),
                                Text(zh ? '刷新' : 'Refresh', style: DxType.meta(c.inkSoft, semi: true).copyWith(fontSize: 11)),
                              ]),
                            ),
                          ),
                        ],
                      ]),
                      if (s != null && s.checkHints.isNotEmpty) ...[
                        const SizedBox(height: 7),
                        Wrap(spacing: 5, runSpacing: 5, children: [
                          for (final h in s.checkHints.take(4))
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                              decoration: _box(_hintColor(h.kind, c).withValues(alpha: 0.14), 6),
                              child: Text(
                                '${_hintLabel(h.kind, zh)} · ${h.value}',
                                style: DxType.meta(_hintColor(h.kind, c), semi: true).copyWith(fontSize: 11),
                              ),
                            ),
                        ]),
                      ],
                      if (isRisk) ...[
                        const SizedBox(height: 7),
                        Row(children: [
                          Icon(Icons.gpp_maybe_outlined, size: 13.5, color: c.red),
                          const SizedBox(width: 5),
                          Expanded(
                            child: Text(
                              zh ? '高风险来信，已关闭自动预填建议' : 'High-risk message — auto-draft disabled',
                              style: DxType.meta(c.red, semi: true).copyWith(fontSize: 11.5),
                            ),
                          ),
                        ]),
                      ],
                    ]),
                  )
                : const SizedBox.shrink(),
          ),
        ]),
      ),
    );
  }
}

/// Inline lightweight Chinese intent/translation footnote attached beneath the latest incoming bubble in semi-auto mode.
class DxBubbleTranslationFoot extends StatelessWidget {
  const DxBubbleTranslationFoot({super.key, required this.summary, required this.colors, required this.zh, required this.maxWidth});
  final DxCopilotSummaryDto summary;
  final DxColors colors;
  final bool zh;
  final double maxWidth;

  @override
  Widget build(BuildContext context) {
    final c = colors;
    final isRisk = summary.category == 'RISK_SUSPECT';
    final extracted = summary.extractedText?.trim() ?? '';
    return Padding(
      padding: const EdgeInsets.only(top: 6, left: 2),
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: maxWidth),
        child: DxAiAuraBorder(
          active: isRisk,
          danger: true,
          colors: c,
          radius: 14,
          strokeWidth: 1.5,
          showGlow: false,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
            decoration: _box(c.glassStrong, 14, isRisk ? c.red.withValues(alpha: 0.45) : c.rim),
            child: Row(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(
                padding: const EdgeInsets.only(top: 1.5),
                child: DxBirdAvatar(size: 16, borderColor: isRisk ? c.red.withValues(alpha: 0.6) : c.accent.withValues(alpha: 0.5), borderWidth: 0.8),
              ),
              const SizedBox(width: 7),
              Flexible(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                  Text(
                    summary.summaryZh,
                    style: DxType.meta(isRisk ? c.red : c.inkSoft, semi: isRisk),
                  ),
                  if (extracted.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
                      decoration: _box(c.glassLight, 8),
                      child: Text(
                        extracted,
                        maxLines: 3,
                        overflow: TextOverflow.ellipsis,
                        style: DxType.meta(c.inkMuted).copyWith(fontSize: 11),
                      ),
                    ),
                  ],
                  if (summary.checkHints.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Wrap(spacing: 5, runSpacing: 4, children: [
                      for (final h in summary.checkHints.take(3))
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
                          decoration: _box(_hintColor(h.kind, c).withValues(alpha: 0.14), 6),
                          child: Text('${_hintLabel(h.kind, zh)} · ${h.value}', style: DxType.meta(_hintColor(h.kind, c), semi: true).copyWith(fontSize: 11)),
                        ),
                    ]),
                  ],
                ]),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}

/// Semi-auto ready-to-send Bird AI card anchored directly above the chat composer.
class DxSemiAutoReplyCard extends StatelessWidget {
  const DxSemiAutoReplyCard({
    super.key,
    required this.colors,
    required this.zh,
    required this.loading,
    required this.replies,
    required this.selectedIdx,
    required this.onCycle,
    required this.onFillToEdit,
    required this.onSendNow,
    required this.onDismiss,
  });

  final DxColors colors;
  final bool zh, loading;
  final List<DxCopilotSuggestedReplyDto> replies;
  final int selectedIdx;
  final VoidCallback onCycle, onFillToEdit, onSendNow, onDismiss;

  @override
  Widget build(BuildContext context) {
    final c = colors;
    if (loading && replies.isEmpty) {
      return Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: _box(c.glassStrong, 16, c.rim),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            DxBirdAvatar(size: 18, borderColor: c.accent.withValues(alpha: 0.5), borderWidth: 0.8),
            const SizedBox(width: 8),
            Text(zh ? '小鸟正在读消息并准备回复…' : 'Bird AI is preparing a reply…', style: DxType.meta(c.inkSoft)),
            const SizedBox(width: 8),
            SizedBox(width: 12, height: 12, child: CircularProgressIndicator(strokeWidth: 1.6, color: c.accent)),
          ]),
        ),
      );
    }
    if (replies.isEmpty) return const SizedBox.shrink();

    final idx = selectedIdx % replies.length;
    final reply = replies[idx];
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Container(
        padding: const EdgeInsets.fromLTRB(13, 10, 11, 10),
        decoration: _box(c.glassStrong, 18, c.rimStrong),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          Row(children: [
            DxBirdAvatar(size: 20, borderColor: c.accent.withValues(alpha: 0.55), borderWidth: 0.9),
            const SizedBox(width: 7),
            Text(zh ? '小鸟已拟好回复' : 'Ready to send', style: DxType.meta(c.ink, semi: true)),
            if (reply.labelZh.isNotEmpty) ...[
              const SizedBox(width: 6),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1.5),
                decoration: _box(c.accent.withValues(alpha: 0.16), DxRadius.pill),
                child: Text(reply.labelZh, style: DxType.meta(c.accent, semi: true).copyWith(fontSize: 11)),
              ),
            ],
            const Spacer(),
            if (replies.length > 1)
              DxPress(
                scale: 0.94,
                onTap: () { HapticFeedback.selectionClick(); onCycle(); },
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(Icons.refresh_rounded, size: 13, color: c.inkMuted),
                    const SizedBox(width: 3),
                    Text('${idx + 1}/${replies.length}', style: DxType.meta(c.inkMuted, mono: true)),
                  ]),
                ),
              ),
            DxPress(
              onTap: () { HapticFeedback.selectionClick(); onDismiss(); },
              child: Padding(padding: const EdgeInsets.all(3), child: Icon(Icons.close_rounded, size: 15, color: c.inkMuted)),
            ),
          ]),
          const SizedBox(height: 7),
          Text(reply.draftEn, style: DxType.body(c.ink)),
          if (reply.backTranslationZh.isNotEmpty) ...[
            const SizedBox(height: 3),
            Text(reply.backTranslationZh, style: DxType.meta(c.inkMuted)),
          ],
          const SizedBox(height: 9),
          Row(children: [
            DxPress(
              scale: 0.96,
              onTap: () { HapticFeedback.selectionClick(); onFillToEdit(); },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
                decoration: _box(c.glassLight, DxRadius.pill, c.rim),
                child: Text(zh ? '填入修改' : 'Edit', style: DxType.meta(c.inkSoft, semi: true)),
              ),
            ),
            const Spacer(),
            DxPress(
              scale: 0.96,
              onTap: () { HapticFeedback.mediumImpact(); onSendNow(); },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6.5),
                decoration: _box(c.focalBg, DxRadius.pill),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.send_rounded, size: 12.5, color: c.focalInk),
                  const SizedBox(width: 5),
                  Text(zh ? '一键发送' : 'Send Now', style: DxType.meta(c.focalInk, semi: true)),
                ]),
              ),
            ),
          ]),
        ]),
      ),
    );
  }
}

/// On-demand read-only AI Copilot summary banner mounted at the top of [DxChatScreen].
class DxCopilotSummaryBanner extends StatefulWidget {
  const DxCopilotSummaryBanner({super.key, required this.store, required this.thread, required this.colors, required this.onOpenDraft});
  final DxStore store;
  final DxThread thread;
  final DxColors colors;
  final VoidCallback onOpenDraft;
  @override
  State<DxCopilotSummaryBanner> createState() => _DxCopilotSummaryBannerState();
}

class _DxCopilotSummaryBannerState extends State<DxCopilotSummaryBanner> {
  bool _loading = false, _collapsed = false;
  String? _error;

  Future<void> _runSummarize({bool force = false}) async {
    if (_loading) return;
    HapticFeedback.selectionClick();
    setState(() { _loading = true; _error = null; _collapsed = false; });
    try {
      await widget.store.summarizeThread(widget.thread, force: force);
    } catch (e) {
      if (mounted) setState(() => _error = dxErrorText(e, zh: widget.store.zh));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors, zh = widget.store.zh, summary = widget.store.cachedCopilotSummary(widget.thread);

    if (summary == null && !_loading && _error == null) {
      return Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
        child: Row(children: [
          _chip(c, Icons.auto_awesome_rounded, c.accent, zh ? 'AI 中文摘要' : 'AI Summary', c.ink, () => _runSummarize()),
          const SizedBox(width: 8),
          _chip(c, Icons.translate_rounded, c.inkSoft, zh ? '中文写英文草稿' : 'Draft in English', c.inkSoft, () { HapticFeedback.selectionClick(); widget.onOpenDraft(); }),
        ]),
      );
    }

    final catCol = summary != null ? _catColor(summary.category, c) : c.accent;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 10),
        decoration: _box(c.frostMid, 18, summary?.category == 'RISK_SUSPECT' ? c.red.withValues(alpha: 0.55) : c.rim),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          Row(children: [
            Icon(Icons.auto_awesome_rounded, size: 14, color: catCol), const SizedBox(width: 6),
            Text(zh ? 'AI 副驾摘要' : 'AI Copilot', style: DxType.meta(c.ink, semi: true)),
            if (summary != null) ...[
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2), decoration: _box(catCol.withValues(alpha: 0.16), DxRadius.pill),
                child: Text(_catLabel(summary.category, zh), style: DxType.meta(catCol, semi: true)),
              ),
            ],
            const Spacer(),
            if (_loading)
              SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 1.8, color: c.inkSoft))
            else ...[
              DxPress(onTap: () => _runSummarize(force: true), child: Padding(padding: const EdgeInsets.all(4), child: Icon(Icons.refresh_rounded, size: 15, color: c.inkMuted))),
              const SizedBox(width: 2),
              DxPress(onTap: () => setState(() => _collapsed = !_collapsed), child: Padding(padding: const EdgeInsets.all(4), child: Icon(_collapsed ? Icons.expand_more_rounded : Icons.expand_less_rounded, size: 16, color: c.inkMuted))),
            ],
          ]),
          if (!_collapsed) ...[
            const SizedBox(height: 6),
            if (_error != null)
              Text(_error!, style: DxType.meta(c.red, semi: true))
            else if (_loading && summary == null)
              Text(zh ? '正在提炼对话要点（验证码已前置剥离）…' : 'Summarizing thread (OTPs stripped)…', style: DxType.meta(c.inkMuted))
            else if (summary != null) ...[
              Text(summary.summaryZh, style: DxType.sub(c.ink, semi: false)),
              if (summary.filteredOtpCount > 0) ...[
                const SizedBox(height: 5),
                Text(zh ? '已自动过滤 ${summary.filteredOtpCount} 条验证码，未送入 AI' : '${summary.filteredOtpCount} OTP message(s) stripped before AI', style: DxType.meta(c.green)),
              ],
              if (summary.checkHints.isNotEmpty) ...[
                const SizedBox(height: 7),
                Wrap(spacing: 6, runSpacing: 6, children: [
                  for (final h in summary.checkHints.take(6)) Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: _box(_hintColor(h.kind, c).withValues(alpha: 0.14), 8, _hintColor(h.kind, c).withValues(alpha: 0.32)),
                    child: Text('${_hintLabel(h.kind, zh)} · ${h.value}', style: DxType.meta(_hintColor(h.kind, c), semi: true)),
                  ),
                ]),
              ],
            ],
          ],
        ]),
      ),
    );
  }

  Widget _chip(DxColors c, IconData icon, Color iconCol, String label, Color textCol, VoidCallback onTap) => DxPress(
        scale: 0.97, onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7), decoration: _box(c.frost, DxRadius.pill, c.rim),
          child: Row(mainAxisSize: MainAxisSize.min, children: [Icon(icon, size: 13, color: iconCol), const SizedBox(width: 6), Text(label, style: DxType.meta(textCol, semi: true))]),
        ),
      );
}

/// Horizontal strip of 1-3 contextual quick-reply chips (draft-only; inserts into composer, never auto-sends).
class DxCopilotQuickReplyStrip extends StatelessWidget {
  const DxCopilotQuickReplyStrip({
    super.key,
    required this.replies,
    required this.colors,
    required this.zh,
    required this.onSelect,
  });
  final List<DxCopilotSuggestedReplyDto> replies;
  final DxColors colors;
  final bool zh;
  final ValueChanged<DxCopilotSuggestedReplyDto> onSelect;

  @override
  Widget build(BuildContext context) {
    if (replies.isEmpty) return const SizedBox.shrink();
    final c = colors;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        physics: const BouncingScrollPhysics(),
        child: Row(children: [
          for (int i = 0; i < replies.length; i++) ...[
            if (i > 0) const SizedBox(width: 7),
            DxPress(
              scale: 0.96,
              onTap: () { HapticFeedback.selectionClick(); onSelect(replies[i]); },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 7),
                decoration: _box(c.frostMid, DxRadius.pill, c.accent.withValues(alpha: 0.36)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.auto_awesome_rounded, size: 12, color: c.accent),
                  const SizedBox(width: 5),
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 190),
                    child: Text(
                      replies[i].labelZh.isNotEmpty ? replies[i].labelZh : replies[i].draftEn,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DxType.meta(c.ink, semi: true),
                    ),
                  ),
                ]),
              ),
            ),
          ],
        ]),
      ),
    );
  }
}

/// Compact inline verification card anchored directly above the composer after a quick-reply tap or inline AI polish.
/// Shows Chinese back-translation, checkHints, warnings, tone switcher, and one-tap undo to original input.
class DxCopilotInlineReviewCard extends StatelessWidget {
  const DxCopilotInlineReviewCard({
    super.key,
    required this.colors,
    required this.zh,
    required this.loading,
    this.draft,
    this.chip,
    this.error,
    required this.tone,
    required this.canSwitchTone,
    required this.canUndo,
    required this.onSelectTone,
    required this.onUndo,
    required this.onDismiss,
  });
  final DxColors colors;
  final bool zh, loading, canSwitchTone, canUndo;
  final DxCopilotDraftDto? draft;
  final DxCopilotSuggestedReplyDto? chip;
  final String? error;
  final String tone;
  final ValueChanged<String> onSelectTone;
  final VoidCallback onUndo, onDismiss;

  @override
  Widget build(BuildContext context) {
    final c = colors;
    final hasRedWarning = draft?.warnings.any((w) => w == 'PEER_STOPPED' || w == 'PROMPT_INJECTION_DETECTED') == true;
    final backZh = draft?.backTranslationZh ?? chip?.backTranslationZh;

    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: DxAiAuraBorder(
        active: loading || hasRedWarning,
        danger: hasRedWarning,
        colors: c,
        radius: 17,
        strokeWidth: 1.7,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: _box(c.glassStrong, 17, hasRedWarning ? c.red.withValues(alpha: 0.55) : c.rimStrong),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Row(children: [
              DxBirdAvatar(size: 19, borderColor: (hasRedWarning ? c.red : c.accent).withValues(alpha: 0.6), borderWidth: 0.8),
              const SizedBox(width: 7),
              Expanded(
                child: Text(
                  loading
                      ? (zh ? '小鸟正在润色美式表达…' : 'Polishing into US English…')
                      : (chip != null
                          ? (zh ? '快捷回复已填入 · ${chip!.labelZh}' : 'Quick reply inserted')
                          : (zh ? 'AI 草稿回译核对' : 'AI Draft · Verify')),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: DxType.meta(c.ink, semi: true),
                ),
              ),
              if (!loading) ...[
                if (canUndo) ...[
                  DxPress(
                    scale: 0.94,
                    onTap: () { HapticFeedback.selectionClick(); onUndo(); },
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                      decoration: _box(c.glassLight, DxRadius.pill, c.rim),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                        Icon(Icons.undo_rounded, size: 12, color: c.inkSoft),
                        const SizedBox(width: 3),
                        Text(zh ? '还原' : 'Undo', style: DxType.meta(c.inkSoft, semi: true)),
                      ]),
                    ),
                  ),
                  const SizedBox(width: 4),
                ],
                DxPress(
                  onTap: () { HapticFeedback.selectionClick(); onDismiss(); },
                  child: Padding(padding: const EdgeInsets.all(3), child: Icon(Icons.close_rounded, size: 15, color: c.inkMuted)),
                ),
              ],
            ]),
            if (error != null) ...[
              const SizedBox(height: 5),
              Text(error!, style: DxType.meta(c.red, semi: true)),
            ] else if (!loading && backZh != null && backZh.isNotEmpty) ...[
              const SizedBox(height: 5),
              DxTypewriterReveal(
                key: ValueKey('review_$backZh'),
                text: zh ? '回译：$backZh' : 'Back-translation: $backZh',
                style: DxType.meta(c.inkSoft),
                accent: c.accent,
                charStepMs: 12,
              ),
              if (draft != null && draft!.warnings.isNotEmpty) ...[
                const SizedBox(height: 6),
                for (final w in draft!.warnings.take(2)) Builder(builder: (_) {
                  final col = (w == 'PEER_STOPPED' || w == 'PROMPT_INJECTION_DETECTED') ? c.red : c.amber;
                  return Padding(
                    padding: const EdgeInsets.only(bottom: 4),
                    child: Text('• ${_warningText(w, zh)}', style: DxType.meta(col, semi: true)),
                  );
                }),
              ],
              if (draft != null && draft!.checkHints.isNotEmpty) ...[
                const SizedBox(height: 6),
                Wrap(spacing: 5, runSpacing: 5, children: [
                  for (final h in draft!.checkHints.take(4)) Container(
                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                    decoration: _box(_hintColor(h.kind, c).withValues(alpha: 0.14), 7, _hintColor(h.kind, c).withValues(alpha: 0.30)),
                    child: Text('${_hintLabel(h.kind, zh)} · ${h.value}', style: DxType.meta(_hintColor(h.kind, c), semi: true)),
                  ),
                ]),
              ],
              if (canSwitchTone) ...[
                const SizedBox(height: 8),
                Wrap(spacing: 6, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  for (final e in const [('NATURAL', '地道', 'Natural'), ('POLITE', '礼貌', 'Polite'), ('BRIEF', '极简', 'Brief'), ('DECLINE', '婉拒', 'Decline')])
                    DxPress(
                      scale: 0.95,
                      onTap: () { if (tone != e.$1) { HapticFeedback.selectionClick(); onSelectTone(e.$1); } },
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3.5),
                        decoration: _box(tone == e.$1 ? c.focalBg : c.glassLight, DxRadius.pill, tone == e.$1 ? c.focalBg : c.rim),
                        child: Text(zh ? e.$2 : e.$3, style: DxType.meta(tone == e.$1 ? c.focalInk : c.inkSoft, semi: true)),
                      ),
                    ),
                ]),
              ],
            ],
          ]),
        ),
      ),
    );
  }
}

/// Bilingual ZH -> EN draft sheet (strictly draft-only; fills composer via [onApplyDraft], never auto-sends).
Future<void> showDxCopilotDraftSheet({
  required BuildContext context, required DxStore store, required DxThread thread,
  required DxColors colors, required ValueChanged<String> onApplyDraft,
}) {
  DxTrack.instance.log('screen_view', const {'screen': 'messages', 'panel': 'copilot_draft'});
  return showDxFastSheet<void>(
    context: context, barrierColor: colors.scrim,
    builder: (ctx) => _DxCopilotDraftSheet(
      store: store, thread: thread, colors: colors,
      onApplyDraft: (en) { FocusManager.instance.primaryFocus?.unfocus(); Navigator.pop(ctx); onApplyDraft(en); },
    ),
  );
}

class _DxCopilotDraftSheet extends StatefulWidget {
  const _DxCopilotDraftSheet({required this.store, required this.thread, required this.colors, required this.onApplyDraft});
  final DxStore store;
  final DxThread thread;
  final DxColors colors;
  final ValueChanged<String> onApplyDraft;
  @override
  State<_DxCopilotDraftSheet> createState() => _DxCopilotDraftSheetState();
}

class _DxCopilotDraftSheetState extends State<_DxCopilotDraftSheet> {
  final _intentCtrl = TextEditingController();
  String _tone = 'NATURAL';
  bool _busy = false;
  String? _error;
  DxCopilotDraftDto? _draft;

  @override void dispose() { _intentCtrl.dispose(); super.dispose(); }

  Future<void> _generate() async {
    final intent = _intentCtrl.text.trim();
    if (intent.isEmpty || _busy) return;
    FocusScope.of(context).unfocus(); HapticFeedback.selectionClick();
    setState(() { _busy = true; _error = null; });
    try {
      final res = await widget.store.draftReply(widget.thread, intentZh: intent, tone: _tone);
      if (!mounted) return;
      HapticFeedback.lightImpact(); setState(() => _draft = res);
    } catch (e) {
      if (mounted) setState(() => _error = dxErrorText(e, zh: widget.store.zh));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors, zh = widget.store.zh, draft = _draft, bot = MediaQuery.viewPaddingOf(context).bottom;
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.85),
      child: Container(
        padding: EdgeInsets.fromLTRB(20, 10, 20, bot + 18),
        decoration: BoxDecoration(color: c.sheet, borderRadius: const BorderRadius.vertical(top: Radius.circular(24))),
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Center(child: Container(width: 36, height: 4, margin: const EdgeInsets.only(bottom: 14), decoration: _box(c.rimStrong, DxRadius.pill))),
            Row(children: [
              Icon(Icons.auto_awesome_rounded, size: 18, color: c.ink), const SizedBox(width: 8),
              Expanded(child: Text(zh ? 'AI 中译英草稿副驾' : 'Bilingual SMS Copilot', style: DxType.title(c.ink))),
              DxPress(onTap: () => Navigator.pop(context), child: Icon(Icons.close_rounded, size: 20, color: c.inkMuted)),
            ]),
            const SizedBox(height: 4),
            Text(zh ? '用中文描述你要回复的意思，AI 生成英文草稿并附中文回译；绝不自动发信。' : 'Write your reply intent in Chinese. Review the English draft & back-translation before sending.', style: DxType.meta(c.inkMuted)),
            const SizedBox(height: 14),
            Row(children: [
              for (final e in const [('NATURAL', '地道美式', 'Natural'), ('POLITE', '礼貌得体', 'Polite'), ('BRIEF', '简短直接', 'Brief')]) ...[
                Expanded(child: DxPress(
                  scale: 0.97, onTap: () { HapticFeedback.selectionClick(); setState(() => _tone = e.$1); },
                  child: Container(
                    height: 36, alignment: Alignment.center,
                    decoration: _box(_tone == e.$1 ? c.focalBg : c.field, 10),
                    child: Text(zh ? e.$2 : e.$3, style: DxType.meta(_tone == e.$1 ? c.focalInk : c.inkSoft, semi: true)),
                  ),
                )),
                if (e.$1 != 'BRIEF') const SizedBox(width: 8),
              ],
            ]),
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10), decoration: _box(c.field, 14),
              child: TextField(
                controller: _intentCtrl, minLines: 2, maxLines: 4, maxLength: 500, style: DxType.body(c.ink),
                decoration: InputDecoration(
                  hintText: zh ? '例：告诉房东周四下午4点可以，千万别取消，押金\$500没问题' : 'Describe your reply intent…',
                  hintStyle: DxType.body(c.inkMuted), border: InputBorder.none, isDense: true, counterStyle: DxType.meta(c.inkFaint), contentPadding: EdgeInsets.zero,
                ),
              ),
            ),
            const SizedBox(height: 10),
            DxPress(
              scale: 0.98, onTap: _busy ? null : _generate,
              child: Container(
                height: 46, alignment: Alignment.center, decoration: _box(_busy ? c.glassLight : c.focalBg, DxRadius.pill),
                child: _busy
                    ? SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: c.inkSoft))
                    : Text(draft == null ? (zh ? '生成英文草稿' : 'Generate English Draft') : (zh ? '重新生成草稿' : 'Regenerate Draft'), style: DxType.sub(c.focalInk, semi: true)),
              ),
            ),
            if (_error != null) ...[const SizedBox(height: 10), Text(_error!, style: DxType.meta(c.red, semi: true))],
            if (draft != null) ...[
              const SizedBox(height: 14),
              for (final w in draft.warnings) Builder(builder: (_) {
                final col = (w == 'PEER_STOPPED' || w == 'PROMPT_INJECTION_DETECTED') ? c.red : c.amber;
                return Container(
                  margin: const EdgeInsets.only(bottom: 8), padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  decoration: _box(col.withValues(alpha: 0.16), 12, col.withValues(alpha: 0.4)),
                  child: Text(_warningText(w, zh), style: DxType.meta(col, semi: true)),
                );
              }),
              Container(
                padding: const EdgeInsets.all(13), decoration: _box(c.glassLight, 16, c.rimStrong),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    Text(zh ? '英文草稿' : 'English Draft', style: DxType.meta(c.accent, semi: true)), const Spacer(),
                    DxPress(
                      onTap: () { HapticFeedback.lightImpact(); Clipboard.setData(ClipboardData(text: draft.draftEn)); DxToast.show(zh ? '已复制英文草稿' : 'Draft copied'); },
                      child: Text(zh ? '复制' : 'Copy', style: DxType.meta(c.inkMuted, semi: true)),
                    ),
                  ]),
                  const SizedBox(height: 6), SelectableText(draft.draftEn, style: DxType.body(c.ink)),
                  const SizedBox(height: 10), Container(height: 1, color: c.divider), const SizedBox(height: 8),
                  Text(zh ? '忠实中文回译（发送前请核对）' : 'Back-translation (Verify)', style: DxType.meta(c.inkMuted, semi: true)),
                  const SizedBox(height: 4), Text(draft.backTranslationZh, style: DxType.sub(c.inkSoft)),
                ]),
              ),
              if (draft.checkHints.isNotEmpty) ...[
                const SizedBox(height: 10),
                Text(zh ? '关键项核对提示（日期 / 金额 / 否定）' : 'Key Items to Verify', style: DxType.meta(c.inkMuted, semi: true)),
                const SizedBox(height: 6),
                for (final h in draft.checkHints.take(6)) Padding(
                  padding: const EdgeInsets.only(bottom: 5),
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2), decoration: _box(_hintColor(h.kind, c).withValues(alpha: 0.16), 6),
                      child: Text(_hintLabel(h.kind, zh), style: DxType.meta(_hintColor(h.kind, c), semi: true)),
                    ),
                    const SizedBox(width: 8), Expanded(child: Text('${h.value} — ${h.noteZh}', style: DxType.meta(c.inkSoft))),
                  ]),
                ),
              ],
              const SizedBox(height: 12),
              DxPress(
                scale: 0.98, onTap: () { HapticFeedback.mediumImpact(); widget.onApplyDraft(draft.draftEn); },
                child: Container(
                  height: 48, alignment: Alignment.center, decoration: _box(c.accent, DxRadius.pill),
                  child: Text(zh ? '填入输入框（人工确认后发送）' : 'Use Draft (Confirm Before Sending)', style: DxType.sub(Colors.white, semi: true)),
                ),
              ),
            ],
          ]),
        ),
      ),
    );
  }
}
