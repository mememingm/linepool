import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'assistant_screen.dart';
import 'dx_api.dart';
import 'motion.dart';
import 'sheets.dart';
import 'store.dart';
import 'tokens.dart';

// ============================================================================
// 3-Step High-Volume AI Targeted Bulk Reply Wizard (50–1,000+ Replies)
// ============================================================================

class _BulkReplyDraft {
  _BulkReplyDraft({
    required this.dto,
    required this.displayName,
    required this.ctrl,
    required this.checked,
  });
  final DxCopilotBatchReplyItemDto dto;
  final String displayName;
  final TextEditingController ctrl;
  bool checked;
  bool editing = false;

  bool get isEditable => dto.status == 'READY' && dto.intentBucket != 'RISK';
  bool get canSend => isEditable && ctrl.text.trim().isNotEmpty;
}

class DxBulkReplyScreen extends StatefulWidget {
  const DxBulkReplyScreen({
    super.key,
    required this.store,
    required this.colors,
    required this.threads,
  });
  final DxStore store;
  final DxColors colors;
  final List<DxThread> threads;

  @override
  State<DxBulkReplyScreen> createState() => _DxBulkReplyScreenState();
}

class _DxBulkReplyScreenState extends State<DxBulkReplyScreen> {
  int _step = 0; // 0=方针与对象, 1=分桶与抽检, 2=云端后台发送进度
  final Set<String> _selectedPeers = {};
  final _instructionCtrl = TextEditingController();
  String? _presetKey = 'auto';
  String _tone = 'NATURAL';
  bool _showPeerPicker = false;
  late final List<DxThread> _sortedThreads;
  int _excludedLowCount = 0;

  // Step 2: generation & review
  bool _generating = false;
  bool _cancelGen = false;
  int _genDone = 0;
  int _genTotal = 0;
  String _bucketFilter = 'ALL'; // ALL | INTERESTED | GENERAL | SKIPPED | RISK
  final List<_BulkReplyDraft> _drafts = [];

  // Step 3: server background job
  bool _submitting = false;
  DxBatchJobDto? _job;
  Timer? _jobPollTimer;

  late final String? _leaseId;

  static const _presets = [
    ('auto', '纯按上下文智能回复', 'Auto Context', ''),
    ('quote', '统一报价与试用', 'Pricing & Trial', '问价格统一介绍我们的套餐与试用方案；约时间给这周工作日；明确没兴趣的礼貌致谢不再打扰。'),
    ('schedule', '推进预约沟通', 'Book Meeting', '对有意向或询价的客户礼貌确认方便沟通的时间段；明确拒绝或发错号的礼貌告别。'),
  ];

  @override
  void initState() {
    super.initState();
    _leaseId = widget.threads.firstOrNull?.leaseId ?? widget.store.activeLineOrNull?.id;
    final tierOf = <String, String>{for (final th in widget.threads) th.peer: dxClassifyLead(widget.store, th)};
    int rank(DxThread t) => switch (tierOf[t.peer]) { 'HOT' => 0, 'NORMAL' => 1, _ => 2 };
    _sortedThreads = List<DxThread>.of(widget.threads)..sort((a, b) => rank(a).compareTo(rank(b)));
    for (final th in _sortedThreads) {
      if (!th.canReply || th.stopped) continue;
      if (tierOf[th.peer] == 'LOW') {
        _excludedLowCount++;
        continue;
      }
      _selectedPeers.add(th.peer);
    }
  }

  @override
  void dispose() {
    _cancelGen = true;
    _jobPollTimer?.cancel();
    _instructionCtrl.dispose();
    for (final d in _drafts) {
      d.ctrl.dispose();
    }
    super.dispose();
  }

  void _clearDrafts() {
    for (final d in _drafts) {
      d.ctrl.dispose();
    }
    _drafts.clear();
  }

  Future<void> _startGenerate() async {
    final leaseId = _leaseId;
    if (leaseId == null || _selectedPeers.isEmpty || _generating) return;
    FocusScope.of(context).unfocus();
    HapticFeedback.selectionClick();

    final peerOrder = [
      for (final th in _sortedThreads)
        if (_selectedPeers.contains(th.peer)) th,
    ];
    final nameByPeer = {for (final th in peerOrder) th.peer: th.name(widget.store.zh)};

    _clearDrafts();
    setState(() {
      _step = 1;
      _generating = true;
      _cancelGen = false;
      _genDone = 0;
      _genTotal = peerOrder.length;
      _bucketFilter = 'ALL';
    });

    const chunkSize = 20;
    final instruction = _instructionCtrl.text.trim();
    for (int i = 0; i < peerOrder.length; i += chunkSize) {
      if (!mounted || _cancelGen) break;
      final chunk = peerOrder.sublist(i, (i + chunkSize > peerOrder.length) ? peerOrder.length : i + chunkSize);
      try {
        final res = await widget.store.batchReplyCopilot(
          leaseId: leaseId,
          peers: [for (final th in chunk) th.peer],
          instructionZh: instruction,
          tone: _tone,
        );
        if (!mounted || _cancelGen) break;
        setState(() {
          for (final item in res.items) {
            final ctrl = TextEditingController(text: item.draftEn);
            final checked = item.status == 'READY' && item.recommendedSend && item.draftEn.trim().isNotEmpty;
            _drafts.add(_BulkReplyDraft(
              dto: item,
              displayName: nameByPeer[item.peer] ?? dxFormatUsPhone(item.peer),
              ctrl: ctrl,
              checked: checked,
            ));
          }
          _genDone = (i + chunk.length).clamp(0, peerOrder.length);
        });
      } catch (e) {
        if (!mounted) break;
        DxToast.show(dxErrorText(e, zh: widget.store.zh));
        setState(() {
          for (final th in chunk) {
            _drafts.add(_BulkReplyDraft(
              dto: DxCopilotBatchReplyItemDto.fromJson({
                'peer': th.peer,
                'status': 'ERROR',
                'intentBucket': 'GENERAL',
                'intentLabelZh': widget.store.zh ? '生成失败' : 'Failed',
                'latestInbound': th.preview(zh: widget.store.zh),
                'skipReason': dxErrorText(e, zh: widget.store.zh),
              }),
              displayName: th.name(widget.store.zh),
              ctrl: TextEditingController(),
              checked: false,
            ));
          }
          _genDone = (i + chunk.length).clamp(0, peerOrder.length);
        });
      }
    }

    if (mounted) {
      int bucketRank(String b) => switch (b) { 'INTERESTED' => 0, 'GENERAL' => 1, 'DECLINE_OPT_OUT' => 2, 'NO_REPLY_NEEDED' => 3, _ => 4 };
      setState(() {
        _drafts.sort((a, b) => bucketRank(a.dto.intentBucket).compareTo(bucketRank(b.dto.intentBucket)));
        _generating = false;
      });
      HapticFeedback.lightImpact();
    }
  }

  Future<void> _submitServerJob() async {
    final leaseId = _leaseId;
    if (leaseId == null || _submitting) return;
    final zh = widget.store.zh;
    final selected = [for (final d in _drafts) if (d.checked && d.canSend) d];
    if (selected.isEmpty) {
      DxToast.show(zh ? '请至少勾选一条可发送的回复' : 'Select at least one reply to send');
      return;
    }
    FocusScope.of(context).unfocus();
    HapticFeedback.mediumImpact();
    setState(() => _submitting = true);
    try {
      final job = await widget.store.createBatchJob(
        leaseId: leaseId,
        kind: 'BULK_REPLY',
        title: zh ? 'AI 群回复 (${selected.length} 人)' : 'AI Bulk Reply (${selected.length})',
        intervalSec: 3,
        items: [
          for (final d in selected)
            {'to': d.dto.peer, 'content': d.ctrl.text.trim()},
        ],
      );
      if (!mounted) return;
      for (final d in selected) {
        final th = widget.threads.where((t) => t.peer == d.dto.peer).firstOrNull;
        if (th != null) widget.store.markThreadRead(th);
      }
      setState(() {
        _submitting = false;
        _job = job;
        _step = 2;
      });
      _startJobPolling();
    } catch (e) {
      if (mounted) {
        setState(() => _submitting = false);
        DxToast.show(dxErrorText(e, zh: zh));
      }
    }
  }

  void _startJobPolling() {
    _jobPollTimer?.cancel();
    _jobPollTimer = Timer.periodic(const Duration(seconds: 3), (_) async {
      final leaseId = _leaseId, cur = _job;
      if (!mounted || leaseId == null || cur == null) return;
      final list = await widget.store.refreshBatchJobs(leaseId);
      if (!mounted) return;
      final updated = list.where((j) => j.id == cur.id).firstOrNull;
      if (updated != null) {
        setState(() => _job = updated);
        if (!updated.isActive) {
          _jobPollTimer?.cancel();
          unawaited(widget.store.refreshAll(quiet: true));
        }
      }
    });
  }

  Future<void> _toggleJobPause() async {
    final leaseId = _leaseId, job = _job;
    if (leaseId == null || job == null) return;
    HapticFeedback.selectionClick();
    try {
      final updated = job.status == 'RUNNING'
          ? await widget.store.pauseBatchJob(leaseId, job.id)
          : await widget.store.resumeBatchJob(leaseId, job.id);
      if (mounted) {
        setState(() => _job = updated);
        if (updated.isActive) _startJobPolling();
      }
    } catch (e) {
      if (mounted) DxToast.show(dxErrorText(e, zh: widget.store.zh));
    }
  }

  Future<void> _cancelJob() async {
    final leaseId = _leaseId, job = _job;
    if (leaseId == null || job == null) return;
    HapticFeedback.mediumImpact();
    try {
      final updated = await widget.store.cancelBatchJob(leaseId, job.id);
      if (mounted) {
        _jobPollTimer?.cancel();
        setState(() => _job = updated);
      }
    } catch (e) {
      if (mounted) DxToast.show(dxErrorText(e, zh: widget.store.zh));
    }
  }

  void _onBack() {
    if (_submitting) return;
    if (_generating) {
      setState(() => _cancelGen = true);
      return;
    }
    HapticFeedback.selectionClick();
    if (_step == 0 || _step == 2) {
      Navigator.pop(context);
      return;
    }
    setState(() => _step = 0);
  }

  List<_BulkReplyDraft> get _filteredDrafts {
    return switch (_bucketFilter) {
      'INTERESTED' => _drafts.where((d) => d.dto.intentBucket == 'INTERESTED').toList(),
      'GENERAL' => _drafts.where((d) => d.dto.intentBucket == 'GENERAL' && d.dto.status == 'READY').toList(),
      'SKIPPED' => _drafts.where((d) => d.dto.intentBucket == 'DECLINE_OPT_OUT' || d.dto.intentBucket == 'NO_REPLY_NEEDED' || d.dto.status == 'ERROR').toList(),
      'RISK' => _drafts.where((d) => d.dto.intentBucket == 'RISK').toList(),
      _ => _drafts,
    };
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors, zh = widget.store.zh;
    final titles = [
      zh ? 'AI 群回复 · 设定方针' : 'AI Bulk Reply · Setup',
      _generating ? (zh ? 'AI 逐人起草中' : 'Drafting Replies') : (zh ? '分桶抽检与确认' : 'Review & Approve'),
      zh ? '云端后台发送中' : 'Cloud Dispatching',
    ];

    return DxManusPage(
      c: c,
      title: titles[_step],
      canPop: !_submitting,
      onBack: _onBack,
      progress: (_step + 1) / 3.0,
      trailing: Text('${_step + 1} / 3', style: DxType.meta(c.inkMuted, mono: true)),
      body: switch (_step) {
        0 => _buildStep1(c, zh),
        1 => _buildStep2(c, zh),
        _ => _buildStep3(c, zh),
      },
      bottomBar: _buildBottomBar(c, zh),
    );
  }

  Widget _buildStep1(DxColors c, bool zh) {
    final replyable = _sortedThreads.where((t) => t.canReply && !t.stopped).toList();
    return ListView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(20, 14, 20, 28),
      children: [
        Container(
          padding: const EdgeInsets.all(15),
          decoration: dxBox(c.card, r: 16),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(
                  zh ? '待回复对象：已选 ${_selectedPeers.length} / ${replyable.length} 位' : 'Selected ${_selectedPeers.length} / ${replyable.length} threads',
                  style: DxType.sub(c.ink, semi: true),
                ),
                const SizedBox(height: 3),
                Text(
                  _excludedLowCount > 0
                      ? (zh ? '高意向已置顶 · 默认跳过 $_excludedLowCount 位低意向/拒接联系人' : 'Hot leads pinned · Skipped $_excludedLowCount low-intent contacts')
                      : (zh ? '高意向优先排前 · AI 读取各自聊天记录生成针对性回复' : 'Hot leads first · AI reads each thread to draft tailored replies'),
                  style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
                ),
              ]),
            ),
            const SizedBox(width: 8),
            DxPress(
              scale: 0.95,
              onTap: () {
                HapticFeedback.selectionClick();
                setState(() => _showPeerPicker = !_showPeerPicker);
              },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                decoration: dxBox(c.field, r: 9),
                child: Text(_showPeerPicker ? (zh ? '收起' : 'Hide') : (zh ? '调整名单' : 'Edit'), style: DxType.meta(c.inkSoft, semi: true)),
              ),
            ),
          ]),
        ),
        if (_showPeerPicker) ...[
          const SizedBox(height: 10),
          Row(children: [
            const Spacer(),
            DxPress(
              onTap: () {
                HapticFeedback.selectionClick();
                setState(() {
                  if (_selectedPeers.length == replyable.length) {
                    _selectedPeers.clear();
                  } else {
                    _selectedPeers..clear()..addAll(replyable.map((t) => t.peer));
                  }
                });
              },
              child: Text(
                _selectedPeers.length == replyable.length ? (zh ? '全不选' : 'Clear') : (zh ? '全选 (${replyable.length})' : 'Select All'),
                style: DxType.meta(c.accent, semi: true),
              ),
            ),
          ]),
          const SizedBox(height: 6),
          dxManusCard(
            c,
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              for (int i = 0; i < replyable.length && i < 120; i++) ...[
                if (i > 0) DxHairline(color: c.divider, left: 48, right: 16),
                (() {
                  final th = replyable[i], sel = _selectedPeers.contains(th.peer);
                  return DxPress(
                    scale: 0.99,
                    onTap: () {
                      HapticFeedback.selectionClick();
                      setState(() => sel ? _selectedPeers.remove(th.peer) : _selectedPeers.add(th.peer));
                    },
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                      child: Row(children: [
                        dxSelectionBadge(sel, c),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text(th.name(zh), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.sub(c.ink, semi: true)),
                            Text(th.preview(zh: zh), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5)),
                          ]),
                        ),
                      ]),
                    ),
                  );
                })(),
              ],
            ]),
          ),
        ],
        const SizedBox(height: 18),
        Text(zh ? '统一回复语气' : 'Reply Tone', style: DxType.meta(c.inkMuted, semi: true)),
        const SizedBox(height: 8),
        dxSegmentedToggle(
          c,
          expand: true,
          labels: [zh ? '地道美式' : 'Natural', zh ? '礼貌得体' : 'Polite', zh ? '简短直接' : 'Brief'],
          active: const ['NATURAL', 'POLITE', 'BRIEF'].indexOf(_tone),
          onChanged: (i) => setState(() => _tone = const ['NATURAL', 'POLITE', 'BRIEF'][i]),
        ),
        const SizedBox(height: 18),
        Text(zh ? '统一回复方针（选填）' : 'Global Reply Instruction (Optional)', style: DxType.meta(c.inkMuted, semi: true)),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final p in _presets)
            DxPress(
              scale: 0.96,
              onTap: () {
                HapticFeedback.selectionClick();
                setState(() {
                  _presetKey = p.$1;
                  _instructionCtrl.text = p.$4;
                });
              },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                decoration: dxBox(_presetKey == p.$1 ? c.focalBg : c.card, r: 10),
                child: Text(zh ? p.$2 : p.$3, style: DxType.meta(_presetKey == p.$1 ? c.focalInk : c.inkSoft, semi: true)),
              ),
            ),
        ]),
        const SizedBox(height: 10),
        dxManusInput(
          c,
          controller: _instructionCtrl,
          minLines: 4,
          maxLines: 7,
          maxLength: 600,
          onChanged: (v) {
            final match = _presets.where((p) => p.$4 == v.trim()).firstOrNull?.$1;
            if (match != _presetKey) setState(() => _presetKey = match);
          },
          hint: zh
              ? '留空＝完全由 AI 根据每位客户的回复自动针对性应答。\n也可输入统一口径，例：问价格回 \$99/月可免费试 3 天；约时间给周四下午 2 点；拒绝则礼貌告别。'
              : 'Leave blank for auto contextual replies, or add shared guidance (pricing, availability, etc.)…',
        ),
      ],
    );
  }

  Widget _buildStep2(DxColors c, bool zh) {
    final interestedCount = _drafts.where((d) => d.dto.intentBucket == 'INTERESTED').length;
    final generalCount = _drafts.where((d) => d.dto.intentBucket == 'GENERAL' && d.dto.status == 'READY').length;
    final skippedCount = _drafts.where((d) => d.dto.intentBucket == 'DECLINE_OPT_OUT' || d.dto.intentBucket == 'NO_REPLY_NEEDED' || d.dto.status == 'ERROR').length;
    final riskCount = _drafts.where((d) => d.dto.intentBucket == 'RISK').length;
    final visible = _filteredDrafts;

    Widget chip(String key, String label, Color col) {
      final active = _bucketFilter == key;
      return DxPress(
        scale: 0.96,
        onTap: () {
          HapticFeedback.selectionClick();
          setState(() => _bucketFilter = key);
        },
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
          decoration: dxBox(active ? c.focalBg : c.card, r: DxRadius.pill, border: active ? null : col.withValues(alpha: 0.35)),
          child: Text(label, style: DxType.meta(active ? c.focalInk : col, semi: true).copyWith(fontSize: 11.5)),
        ),
      );
    }

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (_generating)
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 8),
          child: Container(
            padding: const EdgeInsets.all(14),
            decoration: dxBox(c.card, r: 14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: c.accent)),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    zh ? '正在阅读各自上下文并并发生成：$_genDone / $_genTotal' : 'Drafting tailored replies: $_genDone / $_genTotal',
                    style: DxType.meta(c.ink, semi: true),
                  ),
                ),
              ]),
              const SizedBox(height: 10),
              ClipRRect(
                borderRadius: BorderRadius.circular(4),
                child: LinearProgressIndicator(
                  value: _genTotal == 0 ? null : (_genDone / _genTotal).clamp(0.0, 1.0),
                  minHeight: 5,
                  backgroundColor: c.field,
                  valueColor: AlwaysStoppedAnimation(c.accent),
                ),
              ),
            ]),
          ),
        ),
      Padding(
        padding: const EdgeInsets.fromLTRB(20, 10, 20, 8),
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Row(children: [
            chip('ALL', zh ? '全部 (${_drafts.length})' : 'All (${_drafts.length})', c.ink),
            const SizedBox(width: 7),
            chip('INTERESTED', zh ? '有意向 ($interestedCount)' : 'Interested ($interestedCount)', c.green),
            const SizedBox(width: 7),
            chip('GENERAL', zh ? '普通 ($generalCount)' : 'General ($generalCount)', c.accent),
            const SizedBox(width: 7),
            chip('SKIPPED', zh ? '拒接/忽略 ($skippedCount)' : 'Skipped ($skippedCount)', c.inkMuted),
            if (riskCount > 0) ...[
              const SizedBox(width: 7),
              chip('RISK', zh ? '高风险 ($riskCount)' : 'Risk ($riskCount)', c.red),
            ],
          ]),
        ),
      ),
      if (!_generating && _drafts.isNotEmpty)
        Padding(
          padding: const EdgeInsets.fromLTRB(22, 0, 22, 8),
          child: Row(children: [
            Text(
              zh ? '已勾选发送：${_drafts.where((d) => d.checked && d.canSend).length} 条' : 'Approved: ${_drafts.where((d) => d.checked && d.canSend).length}',
              style: DxType.meta(c.inkMuted, semi: true),
            ),
            const Spacer(),
            DxPress(
              onTap: () {
                HapticFeedback.selectionClick();
                setState(() {
                  for (final d in _drafts) {
                    d.checked = d.canSend && d.dto.recommendedSend;
                  }
                });
              },
              child: Text(zh ? '仅选推荐' : 'Recommended', style: DxType.meta(c.accent, semi: true)),
            ),
            const SizedBox(width: 14),
            DxPress(
              onTap: () {
                HapticFeedback.selectionClick();
                setState(() {
                  final any = _drafts.any((d) => d.checked);
                  for (final d in _drafts) {
                    d.checked = !any && d.canSend;
                  }
                });
              },
              child: Text(
                _drafts.any((d) => d.checked) ? (zh ? '全不选' : 'None') : (zh ? '全选可发' : 'All Ready'),
                style: DxType.meta(c.inkSoft, semi: true),
              ),
            ),
          ]),
        ),
      Expanded(
        child: visible.isEmpty
            ? Center(
                child: Text(
                  _generating ? (zh ? '正在分批生成首组回复…' : 'Generating first batch…') : (zh ? '该分组暂无对话' : 'No items in this bucket'),
                  style: DxType.meta(c.inkMuted),
                ),
              )
            : ListView.separated(
                physics: const BouncingScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(20, 4, 20, 24),
                itemCount: visible.length,
                separatorBuilder: (_, _) => const SizedBox(height: 10),
                itemBuilder: (_, i) => _buildDraftCard(c, zh, visible[i]),
              ),
      ),
    ]);
  }

  Widget _buildDraftCard(DxColors c, bool zh, _BulkReplyDraft item) {
    final d = item.dto;
    final tagColor = switch (d.intentBucket) {
      'INTERESTED' => c.green,
      'RISK' => c.red,
      'DECLINE_OPT_OUT' || 'NO_REPLY_NEEDED' => c.inkMuted,
      _ => c.accent,
    };

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: dxBox(c.card, r: 16, border: item.checked ? c.ink.withValues(alpha: 0.35) : c.divider, bw: item.checked ? 1.1 : 0.7),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          if (item.canSend)
            DxPress(
              scale: 0.9,
              onTap: () {
                HapticFeedback.selectionClick();
                setState(() => item.checked = !item.checked);
              },
              child: Padding(padding: const EdgeInsets.only(right: 10), child: dxSelectionBadge(item.checked, c)),
            ),
          Expanded(
            child: Text(item.displayName, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.sub(c.ink, semi: true)),
          ),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: dxBox(tagColor.withValues(alpha: 0.14), r: DxRadius.pill),
            child: Text(d.intentLabelZh, style: DxType.meta(tagColor, semi: true).copyWith(fontSize: 11)),
          ),
        ]),
        if (d.latestInbound.isNotEmpty) ...[
          const SizedBox(height: 8),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
            decoration: dxBox(c.field, r: 10),
            child: Text(
              '${zh ? '对方：' : 'In: '}${d.latestInbound}',
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
            ),
          ),
        ],
        if (item.isEditable) ...[
          const SizedBox(height: 8),
          if (item.editing)
            dxManusInput(
              c,
              controller: item.ctrl,
              minLines: 2,
              maxLines: 5,
              maxLength: 800,
              hint: '',
              onChanged: (_) => setState(() {}),
            )
          else
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(
                    item.ctrl.text.trim().isNotEmpty
                        ? item.ctrl.text
                        : (zh ? '内容为空（点击右侧编辑重新输入）' : 'Empty draft — tap edit to write a reply'),
                    style: item.ctrl.text.trim().isNotEmpty
                        ? DxType.body(c.ink, semi: true).copyWith(fontSize: 13.5)
                        : DxType.meta(c.inkMuted).copyWith(fontSize: 12),
                  ),
                  if (d.backTranslationZh.isNotEmpty) ...[
                    const SizedBox(height: 3),
                    Text(d.backTranslationZh, style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5)),
                  ],
                ]),
              ),
              const SizedBox(width: 8),
              DxPress(
                scale: 0.92,
                onTap: () => setState(() => item.editing = true),
                child: Padding(
                  padding: const EdgeInsets.all(4),
                  child: Icon(Icons.edit_outlined, size: 16, color: c.inkMuted),
                ),
              ),
            ]),
        ] else ...[
          const SizedBox(height: 8),
          Text(
            d.summaryZh.isNotEmpty ? d.summaryZh : (d.skipReason ?? (zh ? '已自动跳过' : 'Skipped')),
            style: DxType.meta(d.intentBucket == 'RISK' ? c.red : c.inkMuted).copyWith(fontSize: 11.5),
          ),
        ],
      ]),
    );
  }

  Widget _buildStep3(DxColors c, bool zh) {
    final job = _job;
    if (job == null) return const SizedBox.shrink();
    final done = !job.isActive;
    final paused = job.status == 'PAUSED';
    final statusCol = done ? (job.status == 'CANCELLED' ? c.inkMuted : c.green) : (paused ? c.amber : c.accent);
    final statusLabel = switch (job.status) {
      'RUNNING' => zh ? '云端后台错峰发送中' : 'Sending in Cloud',
      'PAUSED' => zh ? '已暂停' : 'Paused',
      'CANCELLED' => zh ? '已手动终止' : 'Cancelled',
      _ => zh ? '本批全部发送完成' : 'Batch Completed',
    };

    return ListView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(20, 20, 20, 28),
      children: [
        Container(
          padding: const EdgeInsets.all(20),
          decoration: dxBox(c.card, r: 18),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Container(width: 9, height: 9, decoration: BoxDecoration(color: statusCol, shape: BoxShape.circle)),
              const SizedBox(width: 8),
              Text(statusLabel, style: DxType.title(c.ink)),
              const Spacer(),
              Text('${job.doneCount} / ${job.totalCount}', style: DxType.title(statusCol, mono: true)),
            ]),
            const SizedBox(height: 14),
            ClipRRect(
              borderRadius: BorderRadius.circular(5),
              child: LinearProgressIndicator(
                value: job.progress,
                minHeight: 7,
                backgroundColor: c.field,
                valueColor: AlwaysStoppedAnimation(statusCol),
              ),
            ),
            const SizedBox(height: 16),
            Row(children: [
              _statCell(c, zh ? '已发出' : 'Sent', '${job.sentCount}', c.green),
              _statCell(c, zh ? '待发送' : 'Queued', '${job.pendingCount}', c.ink),
              _statCell(c, zh ? '退订跳过' : 'Skipped', '${job.skippedCount}', c.inkMuted),
              _statCell(c, zh ? '失败' : 'Failed', '${job.failedCount}', job.failedCount > 0 ? c.red : c.inkMuted),
            ]),
            if (job.lastError != null && job.lastError!.isNotEmpty) ...[
              const SizedBox(height: 14),
              dxErrorBanner(c, job.lastError!),
            ],
            const SizedBox(height: 16),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: dxBox(c.field, r: 12),
              child: Text(
                zh
                    ? '任务已托管至服务端队列（每 ${job.intervalSec} 秒错峰发出 1 条，遇退订 STOP 自动跳过）。您现在可以放心锁屏或返回助手页，云端会持续发完。'
                    : 'Managed by cloud worker (${job.intervalSec}s pacing, auto-skips STOP). You can safely lock your phone or leave this screen.',
                style: DxType.meta(c.inkMuted).copyWith(fontSize: 12),
              ),
            ),
          ]),
        ),
        if (!done) ...[
          const SizedBox(height: 14),
          Row(children: [
            Expanded(
              child: dxPillBtn(
                c,
                bg: c.card,
                fg: c.ink,
                height: 44,
                label: paused ? (zh ? '继续发送' : 'Resume') : (zh ? '暂停队列' : 'Pause'),
                onTap: _toggleJobPause,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: dxPillBtn(
                c,
                bg: c.redBg,
                fg: c.red,
                height: 44,
                label: zh ? '终止剩余' : 'Cancel Job',
                onTap: _cancelJob,
              ),
            ),
          ]),
        ],
      ],
    );
  }

  Widget _statCell(DxColors c, String label, String value, Color col) => Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(value, style: DxType.title(col, mono: true)),
          const SizedBox(height: 2),
          Text(label, style: DxType.meta(c.inkMuted).copyWith(fontSize: 11)),
        ]),
      );

  Widget _buildBottomBar(DxColors c, bool zh) {
    if (_step == 0) {
      final ok = _selectedPeers.isNotEmpty;
      return dxPillBtn(
        c,
        onTap: ok ? _startGenerate : null,
        opacity: ok ? 1.0 : 0.38,
        label: zh ? 'AI 生成针对性回复 (${_selectedPeers.length} 位)' : 'Draft Tailored Replies (${_selectedPeers.length})',
      );
    }
    if (_step == 1) {
      if (_generating) {
        return dxPillBtn(
          c,
          bg: c.field,
          fg: c.ink,
          onTap: () => setState(() => _cancelGen = true),
          label: zh ? '停止生成，查看已生成的 ${_drafts.length} 条' : 'Stop & Review (${_drafts.length})',
        );
      }
      final readyCount = _drafts.where((d) => d.checked && d.canSend).length;
      return dxPillBtn(
        c,
        onTap: (readyCount > 0 && !_submitting) ? _submitServerJob : null,
        opacity: (readyCount > 0 && !_submitting) ? 1.0 : 0.38,
        label: _submitting
            ? (zh ? '正在提交云端队列…' : 'Submitting to cloud queue…')
            : (zh ? '提交云端后台发送 ($readyCount 条)' : 'Dispatch via Cloud Queue ($readyCount)'),
      );
    }
    return dxPillBtn(
      c,
      onTap: () => Navigator.pop(context),
      label: (_job?.isActive == true) ? (zh ? '后台继续发送 · 返回助手' : 'Run in Background · Done') : (zh ? '完成返回' : 'Done'),
    );
  }
}
