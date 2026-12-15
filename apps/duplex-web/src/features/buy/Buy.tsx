import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { CapabilityCode } from '@westripa/storefront-sdk';
import { api, ApiError, errorText, newKey, takenAlternatives } from '../../lib/api';
import { L } from '../../lib/i18n';
import { countdown, phoneText, pointsText } from '../../lib/format';
import { loginHref, useSession } from '../../lib/session';
import { AreaCodeGrid } from '../../design/AreaCodeGrid';
import { NumberDisplay } from '../../design/NumberDisplay';
import { QuotaTicks } from '../../design/QuotaTicks';
import { Arrow, Button, Label, LinkButton, Notice, Pulse } from '../../design/primitives';
import { PublicShell } from '../shell/PublicShell';
import { PlanPicker } from './PlanPicker';
import { CapabilityPicker, prorateSurcharge } from './CapabilityPicker';
import { IconSearch } from '../../design/icons';
import { dateText } from '../../lib/format';

export function Steps({ current }: { current: number }) {
  const steps = [L('选区号', 'Area code'), L('挑号码', 'Number'), L('锁定并付款', 'Hold & pay')];
  return (
    <ol className="dx-steps" aria-label={L('步骤', 'Steps')}>
      {steps.map((step, index) => (
        <li key={step} aria-current={index + 1 === current ? 'step' : undefined} className={index + 1 < current ? 'done' : undefined}>
          <span className="dx-steps__n">{index + 1}</span>{step}
        </li>
      ))}
    </ol>
  );
}

export function BuyDone() {
  const [search] = useSearchParams();
  const lease = search.get('lease');
  const number = search.get('n') ?? '';
  const expires = search.get('exp');
  return (
    <PublicShell>
      <div className="dx-page" style={{ maxWidth: 1100 }}>
        <Steps current={4} />
        <span className="dx-label">{L('付款成功', 'Payment complete')} · {search.get('no')}</span>
        <h1 className="dx-h1">{L('号码是你的了', 'The number is yours')}</h1>
        {/^\+1\d{10}$/.test(number) ? <NumberDisplay number={number} size="xl" signal={0} thin={2} animate /> : null}
        <p className="dx-body-l" style={{ margin: 0 }}>
          {expires ? L(`租期到 ${dateText(expires)}。`, `Your term runs until ${dateText(expires)}. `) : null}
          {L('从现在起，这个号码收到的短信都会出现在你的工作台。', 'From now on, every text to this number shows up in your workspace.')}
        </p>
        <div className="dx-cta-row">
          <LinkButton to={lease ? `/app/n/${lease}` : '/app'} size="lg">{L('打开对话', 'Open messages')} <Arrow /></LinkButton>
          <LinkButton to={lease ? `/app/forwarding?lease=${lease}` : '/app/forwarding'} size="lg" variant="outline">{L('设置验证码转发', 'Set up forwarding')}</LinkButton>
          <LinkButton to="/app/numbers" size="lg" variant="ghost">{L('我的号码', 'My numbers')}</LinkButton>
        </div>
      </div>
    </PublicShell>
  );
}

export function Buy() {
  const { area: areaParam } = useParams();
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const selectedId = search.get('n');
  const areas = useQuery({ queryKey: ['areas'], queryFn: ({ signal }) => api.areas(signal) });
  const sorted = useMemo(() => (areas.data?.areas ?? []).slice().sort((a, b) => a.code.localeCompare(b.code)), [areas.data]);
  const [areaQuery, setAreaQuery] = useState('');
  const shownAreas = sorted.filter(item => !areaQuery.trim() || item.code.startsWith(areaQuery.trim()) || item.city.toLowerCase().includes(areaQuery.trim().toLowerCase()) || item.state.toLowerCase() === areaQuery.trim().toLowerCase());
  const area = areaParam && /^[2-9]\d{2}$/.test(areaParam) ? areaParam : null;

  useEffect(() => {
    if (!area && sorted.length) {
      const first = sorted.find(item => item.available > 0);
      if (first) navigate(`/buy/${first.code}`, { replace: true });
    }
  }, [area, sorted, navigate]);

  const numbers = useInfiniteQuery({
    queryKey: ['numbers-page', area],
    queryFn: ({ pageParam, signal }) => api.numbers(area!, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor ?? undefined,
    enabled: Boolean(area),
  });
  const items = numbers.data?.pages.flatMap(page => page.items) ?? [];
  const current = sorted.find(item => item.code === area);

  return (
    <PublicShell strap={current ? `${current.city.toUpperCase()} — ${current.state.toUpperCase()} — LINE ${current.code}` : undefined}>
      <div className="dx-page">
        <div className="dx-page__head">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Label>{L('选号', 'Choose a number')}</Label>
            <h1 className="dx-h1">{current ? L(`${current.code} · ${current.city}`, `${current.code} · ${current.city}`) : L('选一个区号', 'Pick an area code')}</h1>
          </div>
          {current ? <span className="dx-muted">{L(`${current.available} 个号码可租`, `${current.available} numbers available`)}</span> : null}
        </div>

        <Steps current={selectedId ? 3 : area ? 2 : 1} />
        <ResumeHold />

        <div className="dx-buy">
          <aside className="dx-buy__areas">
            <Label>{L('区号', 'Area code')}</Label>
            {areas.isPending ? <Pulse label={L('正在读取区号', 'Loading area codes')} /> : null}
            {areas.isError ? <Notice role="alert">{errorText(areas.error)}</Notice> : null}
            <label className="dx-search">
              <IconSearch size={16} />
              <span className="dx-visually-hidden">{L('搜索区号或城市', 'Search area code or city')}</span>
              <input type="search" value={areaQuery} onChange={event => setAreaQuery(event.target.value)} placeholder={L('区号或城市', 'Area code or city')} />
            </label>
            {areas.isSuccess && shownAreas.length === 0 ? <span className="dx-muted" style={{ fontSize: 14 }}>{L('没有匹配的区号', 'No matching area codes')}</span> : null}
            <AreaCodeGrid areas={shownAreas} selected={area} columns={2} showCity onSelect={code => navigate(`/buy/${code}`)} />
          </aside>

          <section className="dx-buy__numbers" aria-label={L('号码', 'Numbers')}>
            {numbers.isPending && area ? <div style={{ padding: 24 }}><Pulse label={L('正在读取号码', 'Loading numbers')} /></div> : null}
            {numbers.isError ? <div style={{ padding: 24 }}><Notice role="alert">{errorText(numbers.error)}</Notice></div> : null}
            {numbers.isSuccess && items.length === 0 ? (
              <div style={{ padding: 24 }}><Notice>{L('这个区号暂时没有可租的号码，换一个区号看看。', 'No numbers in this area right now. Try another area code.')}</Notice></div>
            ) : null}
            {items.length ? (
              <ul className="dx-number-list">
                {items.map(item => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="dx-number-item"
                      aria-pressed={selectedId === item.id}
                      onClick={() => setSearch(selectedId === item.id ? {} : { n: item.id }, { replace: true })}
                    >
                      <NumberDisplay number={item.number} size="m" signal={0} />
                      <span className="dx-muted" style={{ fontSize: 13 }}>{L(`可选 ${item.planDays.join(' / ')} 天`, `${item.planDays.join(' / ')} days`)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {numbers.hasNextPage ? (
              <div style={{ padding: 16 }}>
                <Button variant="outline" onClick={() => numbers.fetchNextPage()} disabled={numbers.isFetchingNextPage}>
                  {numbers.isFetchingNextPage ? L('读取中', 'Loading') : L('更多号码', 'More numbers')}
                </Button>
              </div>
            ) : null}
            {selectedId && area ? <Confirm key={selectedId} numberId={selectedId} area={area} /> : null}
          </section>
        </div>
      </div>
    </PublicShell>
  );
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function ResumeHold() {
  const { session } = useSession();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const hold = useQuery({ queryKey: ['current-hold'], queryFn: ({ signal }) => api.currentHold(signal), enabled: session.status === 'user' });
  const now = useNow(Boolean(hold.data));
  if (!hold.data || search.get('n') === hold.data.numberId) return null;
  const left = new Date(hold.data.expiresAt).getTime() - now;
  if (left <= 0) return null;
  return (
    <Notice tone="signal" role="status">
      <span style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{L(`你锁定了 ${phoneText(hold.data.number)}，还剩 ${countdown(left)}`, `You are holding ${phoneText(hold.data.number)} for ${countdown(left)} more`)}</span>
        <Button variant="ink" onClick={() => navigate(`/buy/${hold.data!.area}?n=${hold.data!.numberId}`)}>{L('继续付款', 'Continue')}</Button>
      </span>
    </Notice>
  );
}

function Confirm({ numberId, area }: { numberId: string; area: string }) {
  const { session, refresh } = useSession();
  const client = useQueryClient();
  const navigate = useNavigate();
  const offer = useQuery({ queryKey: ['offer', numberId], queryFn: ({ signal }) => api.numberOffer(numberId, signal), retry: false });
  const existing = useQuery({ queryKey: ['current-hold'], queryFn: ({ signal }) => api.currentHold(signal), enabled: session.status === 'user' });
  const [days, setDays] = useState<number | null>(null);
  const [capability, setCapability] = useState<CapabilityCode | null>(null);
  const [key, setKey] = useState(newKey);
  const activeHold = existing.data?.numberId === numberId ? existing.data : null;
  const now = useNow(Boolean(activeHold));
  const plans = activeHold?.plans ?? offer.data?.plans ?? [];
  const capabilities = activeHold?.capabilities ?? [];
  useEffect(() => {
    if (plans.length && (days === null || !plans.some(p => p.days === days))) {
      setDays(plans.slice().sort((a, b) => a.days - b.days)[0]!.days);
    }
  }, [plans, days]);
  useEffect(() => {
    if (!capabilities.length) { setCapability(null); return; }
    if (capability && capabilities.some(item => item.code === capability && item.purchasable)) return;
    const preferred = capabilities.find(item => item.code === 'RECEIVE' && item.purchasable)
      ?? capabilities.find(item => item.purchasable)
      ?? null;
    setCapability(preferred?.code ?? null);
  }, [capabilities, capability]);

  const selectDays = (nextDays: number) => { setDays(nextDays); setKey(newKey()); };
  const selectCapability = (nextCap: CapabilityCode) => { setCapability(nextCap); setKey(newKey()); };

  const selectedOffer = capabilities.find(item => item.code === capability) ?? null;
  const plan = plans.find(item => item.days === days) ?? null;
  const surcharge = plan && selectedOffer ? prorateSurcharge(selectedOffer.surchargePer30d, plan.days) : 0;
  const totalPoints = plan ? plan.points + surcharge : 0;

  const lock = useMutation({
    mutationFn: () => api.hold({ numberId }),
    onSuccess: value => { setKey(newKey()); pay.reset(); client.setQueryData(['current-hold'], value); },
  });
  const pay = useMutation({
    mutationFn: () => {
      if (!activeHold || !plan) throw new ApiError(400, 'VALIDATION_ERROR', 'missing plan');
      if (capabilities.length && (!selectedOffer || !selectedOffer.purchasable)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'missing capability tier');
      }
      return api.rent({
        holdId: activeHold.id,
        planDays: plan.days,
        quoteVersion: plan.quoteVersion,
        ...(capabilities.length && selectedOffer ? { capability: selectedOffer.code, capabilitySurcharge: surcharge } : {}),
      }, key);
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      if (error.code === 'PRICE_CHANGED' || error.code === 'CAPABILITY_UNAVAILABLE' || error.code === 'PLAN_UNAVAILABLE') {
        setKey(newKey());
        void existing.refetch();
        void offer.refetch();
      } else if (error.code === 'HOLD_EXPIRED' || error.code === 'HOLD_NOT_FOUND') {
        setKey(newKey());
        client.setQueryData(['current-hold'], null);
      }
    },
    onSuccess: async order => {
      await refresh();
      client.invalidateQueries({ queryKey: ['leases'] });
      client.setQueryData(['current-hold'], null);
      navigate(`/buy/done?lease=${order.leaseId ?? ''}&no=${encodeURIComponent(order.orderNo)}&n=${encodeURIComponent(order.number)}&exp=${encodeURIComponent(order.expiresAt ?? '')}`);
    },
  });

  if (offer.isPending) return <div className="dx-confirm"><Pulse label={L('正在读取号码详情', 'Loading number details')} /></div>;
  if (offer.isError) {
    return (
      <div className="dx-confirm">
        <Notice role="alert">
          {offer.error instanceof ApiError && offer.error.code === 'NUMBER_NOT_FOUND'
            ? L('这个号码已经被租走或下架了，换一个吧。', 'This number was just taken or removed. Please pick another.')
            : errorText(offer.error)}
        </Notice>
      </div>
    );
  }

  const left = activeHold ? new Date(activeHold.expiresAt).getTime() - now : 0;
  const expired = Boolean(activeHold) && left <= 0;
  const failure = lock.error ?? pay.error;
  const alternatives = takenAlternatives(failure);

  return (
    <div className="dx-confirm" aria-live="polite">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0 }}>
        <Label>{activeHold && !expired ? L('已为你锁定', 'Held for you') : L('你选的号码', 'Your pick')}</Label>
        <NumberDisplay number={offer.data.number.number} size="l" signal={0} thin={2} />
        <QuotaTicks quota={activeHold?.quota ?? offer.data.quota} label={L('这个号码当前的短信额度', 'Message allowance on this number')} />
        {activeHold && !expired ? (
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
            <span className="dx-countdown" role="timer" aria-label={L('锁定剩余时间', 'Hold time left')}>{countdown(left)}</span>
            <span className="dx-muted">{L('内付款，号码就是你的', 'left to pay and keep it')}</span>
          </span>
        ) : (
          <p className="dx-muted" style={{ margin: 0 }}>{L('点"锁定"后号码会为你保留 10 分钟，其他人看不到。', 'Holding keeps it for you for 10 minutes; nobody else can take it.')}</p>
        )}
      </div>

      <div className="dx-confirm__side">
        {plans[0]?.firstDays ? <p className="dx-muted" style={{ margin: 0, fontSize: 14 }}>{L(`这个号码本期还剩 ${plans[0].firstDays} 天，可以只买剩下的天数，也可以顺便加购；之后按月续租。`, `This number has ${plans[0].firstDays} days left in its current period. Buy just those days or add more; renew monthly afterwards.`)}</p> : null}
        <PlanPicker plans={plans} value={days} onChange={selectDays} name={`plan-${numberId}`} />
        {activeHold && !expired && capabilities.length && plan ? (
          <CapabilityPicker offers={capabilities} days={plan.days} value={capability} onChange={selectCapability} />
        ) : null}
        {failure ? (
          <Notice role="alert">
            <span style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <span>{errorText(failure)}</span>
              {failure instanceof ApiError && failure.code === 'INSUFFICIENT_POINTS'
                ? <Link to="/app/points">{L('去充值', 'Top up')} <Arrow /></Link> : null}
              {alternatives.length ? (
                <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {alternatives.map(item => (
                    <LinkButton key={item.id} variant="outline" to={`/buy/${area}?n=${item.id}`} replace>{phoneText(item.number)}</LinkButton>
                  ))}
                </span>
              ) : null}
            </span>
          </Notice>
        ) : null}
        {session.status !== 'user' ? (
          <LinkButton to={loginHref(`/buy/${area}?n=${numberId}`)} size="lg" block>{L('登录后锁定', 'Sign in to hold')} <Arrow /></LinkButton>
        ) : !activeHold || expired ? (
          <Button size="lg" block onClick={() => lock.mutate()} disabled={lock.isPending}>
            {lock.isPending ? L('锁定中', 'Holding') : expired ? L('重新锁定', 'Hold again') : L('锁定 10 分钟', 'Hold for 10 minutes')}
          </Button>
        ) : (
          <Button size="lg" block onClick={() => pay.mutate()} disabled={pay.isPending || !plan || (capabilities.length > 0 && !selectedOffer)}>
            {pay.isPending ? L('付款中', 'Paying') : plan ? L(`付款 ${pointsText(totalPoints)}`, `Pay ${pointsText(totalPoints)}`) : L('选择租期', 'Choose a term')}
          </Button>
        )}
        {session.status === 'user' ? (
          <span className="dx-muted" style={{ fontSize: 14 }}>{L(`当前余额 ${pointsText(session.user.pointsBalance)}`, `Balance ${pointsText(session.user.pointsBalance)}`)}</span>
        ) : null}
      </div>
    </div>
  );
}
