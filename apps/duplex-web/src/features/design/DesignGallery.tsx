import { useState } from 'react';
import type { NumberQuota as OwnlineQuota } from '@westripa/storefront-sdk';
import { AreaCodeGrid } from '../../design/AreaCodeGrid';
import { Bubble, DayDivider } from '../../design/Bubble';
import { CodeCard } from '../../design/CodeCard';
import { Composer } from '../../design/Composer';
import { NumberDisplay } from '../../design/NumberDisplay';
import { QuotaTicks } from '../../design/QuotaTicks';
import { SignalBars, type Signal } from '../../design/SignalBars';
import { StatusGlyph } from '../../design/StatusGlyph';
import { ThreadList } from '../../design/ThreadList';
import { Button, Field, Label, Notice, Pulse, SelectField } from '../../design/primitives';
import { PublicShell } from '../shell/PublicShell';

/**
 * Development-only component gallery (DUPLEX-D2-FRONTEND.md §3.4). Sample values below exist only here, never in product pages.
 * Numbers use the 555-01xx range reserved for fiction.
 */
const SAMPLE_NUMBERS = ['+12135550147', '+14155550182', '+13055550110', '+15125550175'];
const AREAS = [
  { code: '212', city: 'New York', available: 4 }, { code: '213', city: 'Los Angeles', available: 6 }, { code: '305', city: 'Miami', available: 2 },
  { code: '415', city: 'San Francisco', available: 3 }, { code: '512', city: 'Austin', available: 0 }, { code: '617', city: 'Boston', available: 1 },
];
const QUOTAS: OwnlineQuota[] = [
  { state: 'OK', total: 100, remaining: 94, updatedAt: null, source: 'mock' },
  { state: 'EXHAUSTED', total: 100, remaining: 0, updatedAt: null, source: 'mock' },
  { state: 'UNKNOWN', total: null, remaining: null, updatedAt: null, source: 'pc' },
];
const COLORS = ['ground', 'paper', 'ink', 'ink-2', 'muted', 'off', 'signal', 'signal-press', 'on-signal'];

export function DesignGallery() {
  const [index, setIndex] = useState(0);
  const [area, setArea] = useState<string | null>('213');
  const [signals, setSignals] = useState<Signal[]>(() => Array.from({ length: 28 }, (_, i) => ({ id: `s${i}`, length: 30 + ((i * 37) % 150), direction: i % 4 === 1 ? 'out' : 'in' })));
  return (
    <PublicShell strap="DESIGN — SIGNAL GEOMETRY — COMPONENTS">
      <div className="dx-page">
        <div className="dx-page__head">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Label>/_design · {import.meta.env.MODE}</Label>
            <h1 className="dx-h1">组件陈列</h1>
          </div>
          <span className="dx-muted">仅开发环境 · 示例数据</span>
        </div>
        <div className="dx-gallery">
          <section className="dx-gallery__wide">
            <Label>NumberDisplay · xl（点按钮看数字翻滚）</Label>
            <NumberDisplay number={SAMPLE_NUMBERS[index]!} size="xl" signal={0} thin={2} animate />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {SAMPLE_NUMBERS.map((number, i) => <Button key={number} variant={i === index ? 'ink' : 'outline'} onClick={() => setIndex(i)}>{number.slice(2, 5)}</Button>)}
            </div>
          </section>
          <section>
            <Label>NumberDisplay · l / m / s</Label>
            <NumberDisplay number="+12135550147" size="l" signal={0} />
            <NumberDisplay number="+14155550182" size="m" signal={1} />
            <NumberDisplay number="+13055550110" size="s" signal={null} thin={2} />
          </section>
          <section>
            <Label>Color tokens</Label>
            <div className="dx-swatches">
              {COLORS.map(name => <span key={name} className="dx-swatch"><span style={{ background: `var(--dx-${name})` }} /><span>--dx-{name}</span></span>)}
            </div>
          </section>
          <section>
            <Label>Type</Label>
            <span className="dx-numeral-l">0147</span>
            <span className="dx-numeral-m">482913</span>
            <h2 className="dx-h1" style={{ fontSize: 40 }}>你的美国号码。</h2>
            <p className="dx-body-l" style={{ margin: 0 }}>正文 body-l：收验证码、收短信，也能和人一来一回地聊。</p>
            <Label>LABEL · 区块标签</Label>
          </section>
          <section className="dx-gallery__wide">
            <Label>SignalBars（点按钮模拟新短信）</Label>
            <SignalBars signals={signals} />
            <div style={{ display: 'flex', gap: 8 }}>
              <Button variant="outline" onClick={() => setSignals(list => [...list, { id: `n${list.length}`, length: 40 + Math.round(Math.random() * 120), direction: 'in' }])}>收到一条</Button>
              <Button onClick={() => setSignals(list => [...list, { id: `n${list.length}`, length: 40 + Math.round(Math.random() * 120), direction: 'out' }])}>发出一条</Button>
            </div>
          </section>
          <section>
            <Label>StatusGlyph</Label>
            <div className="dx-legend">
              <StatusGlyph glyph="queued" /><StatusGlyph glyph="sending" /><StatusGlyph glyph="delivered" />
              <StatusGlyph glyph="failed" /><StatusGlyph glyph="uncertain" />
            </div>
          </section>
          <section>
            <Label>AreaCodeGrid</Label>
            <AreaCodeGrid areas={AREAS} selected={area} onSelect={setArea} />
            <AreaCodeGrid areas={AREAS.slice(0, 4)} selected={area} onSelect={setArea} columns={2} showCity />
          </section>
          <section>
            <Label>QuotaTicks</Label>
            {QUOTAS.map(quota => <QuotaTicks key={quota.state} quota={quota} />)}
          </section>
          <section style={{ padding: 0 }}>
            <div style={{ padding: '24px 24px 0' }}><Label>ThreadList</Label></div>
            <ThreadList
              label="示例会话"
              activeKey="+14155550192"
              threads={[
                { key: '+14155550192', counterparty: '+14155550192', title: '+1 415 555 0192', time: '14:02', last: '好，十点见。地址是 2140 Mission St。', unread: false, to: '#' },
                { key: '22395', counterparty: '22395', title: '短号 22395', time: '14:01', last: '你的验证码是 482913', unread: true, to: '#' },
                { key: '+16465550110', counterparty: '+16465550110', title: '+1 646 555 0110', time: '昨天', last: '下周一电话聊', unread: false, to: '#' },
              ]}
            />
          </section>
          <section className="dx-gallery__wide" style={{ gap: 22 }}>
            <Label>Bubble</Label>
            <DayDivider>今天</DayDivider>
            <Bubble direction="in" body="你的验证码是 482913，5 分钟内有效。" code="482913" time="13:58" />
            <Bubble direction="out" body="方便的，十点可以吗？" time="14:01" glyph="delivered" />
            <Bubble direction="out" body="我把证件照先发你。" time="14:01" glyph="sending" />
            <Bubble direction="out" body="收到，明早十点见。" time="14:02" glyph="queued" />
            <Bubble direction="out" body="这条没有发出去。" time="14:03" glyph="failed" onRetry={() => undefined} />
          </section>
          <section>
            <Label>CodeCard</Label>
            <CodeCard code="482913" source="短号 22395" time="14:01" />
            <CodeCard code={null} />
          </section>
          <section className="dx-gallery__wide" style={{ padding: 0 }}>
            <div style={{ padding: '24px 24px 0' }}><Label>Composer（启用 / 未开放）</Label></div>
            <Composer from="213 555 0147" enabled onSend={async () => new Promise(resolve => window.setTimeout(resolve, 600))} />
            <Composer from="213 555 0147" enabled={false} />
          </section>
          <section>
            <Label>Buttons</Label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button>Primary</Button><Button variant="ink">Ink</Button><Button variant="outline">Outline</Button><Button variant="ghost">Ghost</Button><Button disabled>Disabled</Button>
            </div>
            <Button size="lg" block>租下这个号码 →</Button>
          </section>
          <section>
            <Label>Field / Select / Notice / Pulse</Label>
            <Field label="邮箱" type="email" placeholder="you@example.com" />
            <Field label="密码" type="password" error="密码至少 8 位" />
            <SelectField label="当前线路"><option>213 555 0147</option><option>415 555 0182</option></SelectField>
            <Notice>这个区号暂时没有可租的号码。</Notice>
            <Notice tone="signal">已为你锁定，10 分钟内付款。</Notice>
            <Pulse label="正在读取" />
          </section>
        </div>
      </div>
    </PublicShell>
  );
}
