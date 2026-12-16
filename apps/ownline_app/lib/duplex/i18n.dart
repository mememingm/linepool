/// In-place bilingual dictionary for Duplex App (zh / en).
class DxL {
  const DxL(this.zh);
  final bool zh;

  String get chat => zh ? '对话' : 'Chats';
  String get lines => zh ? '号码' : 'Lines';
  String get tierBoth => zh ? '收发档' : '2-Way';
  String get tierRecv => zh ? '只收档' : 'Recv Only';
  String get filterAll => zh ? '对话' : 'Chats';
  String get filterUnread => zh ? '待回复' : 'Waiting';
  String get accountTitle => zh ? '账户' : 'Account';
  String get otpShort => zh ? '验证码' : 'Code';
  String get allCodes => zh ? '全部' : 'All';
  String get filterCodes => zh ? '验证码与通知' : 'Codes & Notices';
  String get copy => zh ? '复制' : 'Copy';
  String get copied => zh ? '已复制' : 'Copied';
  String otpFrom(String sender) => zh ? '来自 $sender · 10 分钟内有效' : 'From $sender · valid for 10m';
  String get newChatBtn => zh ? '新对话' : 'New Chat';
  String get newChatHint => zh ? '发短信、彩信或语音…' : 'SMS, MMS, or voice…';
  String get otpValid10m => zh ? '10 分钟内有效' : 'Valid 10m';
  String get voiceSoon => zh ? '语音通话与语音消息将随 +语音 档开放' : 'Voice arrives with the +Voice tier';
  String get sendMms => zh ? '发送彩信' : 'Send MMS';
  String get voiceCall => zh ? '语音通话' : 'Voice Call';
  String get skyStyleRow => zh ? '云层风格' : 'Cloud Style';
  String skyStyleName(int s) => s == 1 ? (zh ? '丝绒卷云' : 'Silk Cirrus') : (zh ? '柔云' : 'Soft Clouds');
  String replyHint(String name) => zh ? '给 $name 发消息' : 'Message $name';
  String get glidingPending => zh ? '待发出' : 'Sending';
  String get glidingPendingUndo => zh ? '待发出 · 撤回' : 'Sending · Undo';
  String get recall => zh ? '撤回' : 'Undo';
  String get pullToUndoHint => zh ? '下拉撤回' : 'Pull to undo';
  String get pullToUndoRelease => zh ? '松手撤回' : 'Release to undo';
  String get sending => zh ? '发送中' : 'Sending';
  String get sent => zh ? '已发出' : 'Sent';
  String get delivered => zh ? '已送达' : 'Delivered';
  String get uncertain => zh ? '结果待确认' : 'Status pending';
  String get uncertainDesc => zh ? '上游状态待确认 · 请先确认对方是否收到' : 'Carrier status pending · check before resending';
  String get undo => zh ? '撤回' : 'Undo';
  String get sendPendingToast => zh ? '待发出 · 可撤回' : 'Sending · tap to undo';
  String get sendUndoneToast => zh ? '已撤回发送，未扣额度' : 'Cancelled · no SMS used';
  String get sendFailed => zh ? '发送失败' : 'Failed';
  String get retry => zh ? '重发' : 'Retry';
  String get failedDesc => zh ? '未发出 · 重发不重复扣费' : 'Not sent · free to retry';
  String smsSegmentsTag(int units, int segments) => zh ? '$units · $segments 段 SMS' : '$units · $segments segs';
  String get stopBanner => zh ? '对方已回复 STOP，已自动停止向其发信' : 'Recipient replied STOP. Sending disabled.';
  String get recvBanner => zh ? '该号码为只收档（\$3/月），不可主动发信' : 'Receive-only tier (\$3/mo). Sending disabled.';
  String get upgrade => zh ? '升档' : 'Upgrade';
  String get mmsSoon => zh ? '彩信发送将随 +彩信 档开放' : 'MMS arrives with the +MMS tier';
  String daysLeft(int n) => zh ? '剩 $n 天' : '${n}d left';
  String lineSummary(String city, int days, int rem, int total) =>
      zh ? '$city · 剩 $days 天 · $rem/$total 条' : '$city · ${days}d left · $rem/$total SMS';
  String get quota => zh ? '短信额度' : 'SMS Quota';
  String get myLines => zh ? '我的线路' : 'My Lines';
  String get addNewLine => zh ? '新号码' : 'New Number';
  String get fromPriceMonthly => zh ? '\$3/月起' : 'From \$3/mo';
  String get getNew => zh ? '选号与功能档' : 'Get Line & Tier';
  String get tRecv => zh ? '只收码' : 'Receive Only';
  String get tRecvD => zh ? '验证码与短信' : 'OTP & incoming SMS';
  String get tBoth => zh ? '收发码' : 'Two-Way';
  String get tBothD => zh ? '收码 + 双向发信' : 'Receive & send SMS';
  String get tMms => zh ? '+ 彩信' : '+ MMS';
  String get tVoice => zh ? '+ 语音' : '+ Voice';
  String get soon => zh ? '即将开放' : 'Coming soon';
  String pricePerMonth(int usd) => zh ? '\$$usd/月' : '\$$usd/mo';
  String get stepArea => zh ? '选择区号' : 'Area Code';
  String get stepNumber => zh ? '挑选号码' : 'Pick Number';
  String get stepTier => zh ? '选择档位与价格' : 'Plan & Price';
  String get stepConfirm => zh ? '确认购买' : 'Confirm';
  String get nextStep => zh ? '下一步' : 'Continue';
  String get prevStep => zh ? '上一步' : 'Back';
  String get lockBtn => zh ? '锁定并购买' : 'Lock & Buy';
  String get wallet => zh ? '账户余额' : 'Balance';
  String get cash => zh ? '现金' : 'Cash';
  String get bonus => zh ? '赠送' : 'Bonus';
  String get topup => zh ? '充值' : 'Top Up';
  String get orders => zh ? '订单' : 'Orders';
  String get enable => zh ? '开启' : 'Enable';
  String get bgOff => zh ? '开启后台收码，锁屏不漏验证码' : 'Keep background OTP sync on';
  String get bgOn => zh ? '后台收码已开启' : 'Background reception is active';
  String get renew => zh ? '续租' : 'Renew';
  String get renewNote => zh ? '尾号 7741 还有 3 天到期，续租保留号码与记录' : 'Line ·7741 expires in 3 days. Renew to keep history.';
  String get skyTitle => zh ? '天色云雾预览' : 'Living Sky Preview';
  String get skyFollowNow => zh ? '跟随实时' : 'Live Time';
  String get skyLockDusk => zh ? '始终暮色深底' : 'Always Midnight Dusk';
  String get cloudFast => zh ? '云速 4× 预览' : '4× Cloud Preview';
  String get langRow => zh ? '语言' : 'Language';
  String get langVal => zh ? '简体中文' : 'English';
  String get simOtp => zh ? '模拟新验证码' : 'Simulate OTP';
  String get simReply => zh ? '模拟房东回复' : 'Simulate Reply';
  String get checkoutTitle => zh ? '确认开通号码' : 'Confirm Line';
  String get checkoutDesc => zh ? '号码与月费已为你保留 15 分钟。网络中断时再次点击不会重复扣款。' : 'Number and rate are reserved for 15m. Retrying after a drop will never double-charge.';
  String get payConfirm => zh ? '确认支付' : 'Confirm & Pay';
  String get stageReserve => zh ? '正在保留号码…' : 'Reserving number…';
  String get stageBalance => zh ? '核对订单金额…' : 'Checking order amount…';
  String get stageActivated => zh ? '号码已开通' : 'Line activated';
  String get insufficientBalance => zh ? '请先完成在线订单付款' : 'Please complete online payment first';
  String get topupTitle => zh ? '在线安全支付' : 'Online Payment';
  String get topupMethodCard => zh ? '在线安全支付' : 'Online Payment';
  String get topupMethodUsdt => zh ? '数字结算 (USDT TRC-20)' : 'Digital Settlement (USDT TRC-20)';
  String get topupCreditAmount => zh ? '订单结算金额' : 'Order Settlement';
  String get topupCardFeeLabel => zh ? '支付通道处理费' : 'Payment Processing Fee';
  String get topupTotalCharged => zh ? '实付总额' : 'Total Charged';
  String topupPayStripe(String amt) => zh ? '前往在线安全支付 · $amt' : 'Proceed to Online Payment · $amt';
  String get topupReopenStripe => zh ? '重新打开在线支付页' : 'Reopen Online Checkout';
  String get topupPaidRefresh => zh ? '我已付款 · 刷新订单' : 'I Paid · Refresh';
  String get topupStripeResumeHint => zh
      ? '在外部浏览器完成支付后，切回 NoonPing 将自动查单确认，也可手动点下方按钮刷新。'
      : 'After paying in your browser, return to NoonPing to confirm automatically, or tap refresh below.';
  String get topupStripeFallbackFeeNote => zh
      ? '通道处理费将在在线结算页透明展示。'
      : 'Any processing fee is shown transparently at online checkout.';
  String topupCardMinHint(String minUsd) => zh ? '当前渠道单笔最低 $minUsd' : 'Minimum order amount is $minUsd';
  String get topupUnsafeUrl => zh ? '支付链接异常，未跳转外部浏览器，请取消后重试' : 'Invalid payment URL; cancelled launch for safety';
  String get topupBrowserFail => zh ? '无法打开外部浏览器，请检查系统默认浏览器设置' : 'Could not open external browser';
  String get topupConfirmingCard => zh ? '已检测到银行卡付款，正在确认入账…' : 'Card payment detected, confirming credit…';
  String get stWait => zh ? '等待付款' : 'Awaiting';
  String get stCb => zh ? '已付待入账' : 'Confirming';
  String get stExp => zh ? '已过期' : 'Expired';
  String get composeTitle => zh ? '发起新对话' : 'New Conversation';
  String get send => zh ? '发出' : 'Send';
  String get toHint => zh ? '对方美国号，如 +1 415...' : 'US number, e.g. +1 415...';
  String get via => zh ? '经由' : 'Via';

  // 4-Tab Floating Dock & Inbox
  String get navInbox => zh ? '消息' : 'Inbox';
  String get navAssistant => zh ? '助手' : 'Bird AI';
  String get navLines => zh ? '号码' : 'Lines';
  String get navAccount => zh ? '账户' : 'Account';
  String get inboxAll => zh ? '全部' : 'All';
  String get inboxWaiting => zh ? '待回复' : 'Waiting';
  String get inboxCodes => zh ? '验证码' : 'Codes';
  String get inboxEmptyWaiting => zh ? '当前没有待回复消息' : 'No messages waiting for reply';
  String get inboxEmptyChats => zh ? '还没有短信往来 · 点右上角新建对话' : 'No conversations yet · Tap compose above';
  String get inboxEmptyCodes => zh ? '暂无验证码或系统通知' : 'No verification codes yet';
  String get recvOnlyComposeTip => zh ? '当前为只收码档，升级双向收发即可主动发信' : 'Receive-only tier · upgrade to send SMS';
  String expiringBanner(String tail, int days) => days <= 0
      ? (zh ? '尾号 $tail 已到期 · 续租保留号码' : 'Line ·$tail expired · Renew to keep')
      : (zh ? '尾号 $tail 还有 $days 天到期 · 续租保留号码' : 'Line ·$tail expires in ${days}d · Renew to keep');

  // Lines Tab
  String get openInboxAction => zh ? '发消息 / 查看收件箱' : 'Inbox & SMS';
  String get openCodesAction => zh ? '查看收件箱' : 'View Inbox';
  String get renewOrPlan => zh ? '续租 / 变更档位' : 'Renew / Plan';
  String get quotaSynced => zh ? '已同步最新额度与状态' : 'Quota & status synced';
  String get quotaTooSoon => zh ? '刚刚查询过，请 30 秒后再试' : 'Checked recently, try in 30s';
  String get quotaRefreshFail => zh ? '刷新失败，请稍后重试' : 'Refresh failed';

  // Renew & Plan Screen
  String get renewPageTitle => zh ? '续租与档位' : 'Renew & Plan';
  String get selectTierTitle => zh ? '选择功能档位' : 'Capability Tier';
  String get selectDurationTitle => zh ? '选择续租时长' : 'Duration';
  String get currentTag => zh ? '当前' : 'Current';
  String get tRecvShort => zh ? '只收码' : 'Receive Only';
  String get tRecvCapabilityDesc => zh ? '验证码与收信' : 'OTP & incoming SMS';
  String get tBothShort => zh ? '双向收发' : 'Two-Way SMS';
  String get tBothCapabilityDesc => zh ? '收码 + 美国双向发短信' : 'OTP + US 2-way SMS';
  String get tMmsShort => zh ? '彩信图文' : 'MMS';
  String get tMmsCapabilityDesc => zh ? '收发短信 + 彩信图文' : '2-way SMS + MMS photos';
  String get tMmsVoiceShort => zh ? '彩信语音' : 'MMS Voice';
  String get tMmsVoiceCapabilityDesc => zh ? '收发短信 + 彩信图文 + 彩信语音' : 'SMS + MMS photos & voice notes';
  String get tVoiceShort => zh ? '全能通话' : 'Voice Call';
  String get tVoiceCapabilityDesc => zh ? '彩信图文 + 彩信语音 + 拨打接听电话' : 'MMS + voice notes + SIP calling';
  String tierShort(String code) => switch (code.toUpperCase()) {
    'VOICE' => tVoiceShort,
    'MMS_VOICE' => tMmsVoiceShort,
    'MMS' => tMmsShort,
    'SEND' => tBothShort,
    _ => tRecvShort,
  };
  String tierDesc(String code) => switch (code.toUpperCase()) {
    'VOICE' => tVoiceCapabilityDesc,
    'MMS_VOICE' => tMmsVoiceCapabilityDesc,
    'MMS' => tMmsCapabilityDesc,
    'SEND' => tBothCapabilityDesc,
    _ => tRecvCapabilityDesc,
  };
  String get futureTiersNote => zh ? '部分档位（如彩信/语音）需该号码上游套餐支持方可开通' : 'Some tiers (e.g. MMS/Voice) require carrier plan support on this line';
  String get annualDealTag => zh ? '年付特惠' : 'Annual Value';
  String get currentBalanceLabel => zh ? '当前账户余额' : 'Account Balance';
  String renewValidityAdd(int days) => zh ? '续租后有效期增加 +$days 天' : 'Adds +${days}d validity';
  String get confirmRenew => zh ? '确认续租' : 'Confirm Renewal';
  String get renewing => zh ? '正在续租…' : 'Renewing…';
  String get goTopUp => zh ? '去充值' : 'Top Up';
  String savePct(int pct) => zh ? '省 $pct%' : 'Save $pct%';
  String equivPer30d(String usd) => zh ? '折合 $usd / 30天' : '$usd / 30d eq.';
  String get noRenewPlans => zh ? '该号码当前暂无可续租方案' : 'No renewal plans available for this line';
  String get retryLoad => zh ? '重新加载' : 'Retry';

  // Account Tab
  String get ordersAndBills => zh ? '账单与订单' : 'Orders';
  String get ordersRow => zh ? '订单记录' : 'Orders';
  String get nicknameRow => zh ? '昵称' : 'Nickname';
  String get emailRow => zh ? '邮箱' : 'Email';
  String get accountIdRow => zh ? '账号 ID' : 'Account ID';
  String get feedbackRow => zh ? '意见反馈' : 'Feedback';
  String get tgSupportRow => zh ? 'TG 客服' : 'Telegram Support';
  String get notSet => zh ? '未设置' : 'Not set';
  String get skyThemeSection => zh ? '天空主题' : 'Sky Theme';
  String get openSkyDial => zh ? '24h 天色表盘' : '24h Sky Dial';
  String get langFullRow => zh ? '界面语言' : 'Language';
  String get versionUpdateRow => zh ? '版本与热更新' : 'Version & Updates';
  String get signOutRow => zh ? '退出登录' : 'Sign Out';
  String get bgPermissionTitle => zh ? '后台收码权限' : 'Background Reception';
}
