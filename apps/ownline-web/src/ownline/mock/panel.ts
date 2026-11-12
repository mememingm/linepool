import { mockActions, resetMock, scenarios, setScenarios } from './install';

const SCENARIOS: [string, string][] = [
  ['taken', '号码被抢'], ['lockshort', '锁号 20 秒超时'], ['nopoints', '积分不足'], ['quotaout', '额度用完'],
  ['stockfail', '进货失败'], ['empty', '空列表'], ['slow', '慢网络'], ['down', '服务不可用'],
];

/** Small floating control for Mock scenarios. Plain DOM so it never touches the app's React tree. */
export function mountMockPanel() {
  if (document.getElementById('ol-mock-panel') || new URLSearchParams(window.location.search).has('mockPanel') && new URLSearchParams(window.location.search).get('mockPanel') === '0') return;
  const box = document.createElement('details');
  box.id = 'ol-mock-panel';
  box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:100;font:12px/1.4 monospace;background:#111;color:#eee;border-radius:10px;padding:6px 10px;box-shadow:0 6px 20px rgb(0 0 0/.3);max-width:240px;opacity:.92';
  const active = scenarios();
  box.innerHTML = `<summary style="cursor:pointer">MOCK${active.size ? ` · ${active.size}` : ''}</summary>
    <div style="display:grid;gap:4px;margin-top:6px">${SCENARIOS.map(([key, label]) => `<label><input type="checkbox" data-s="${key}" ${active.has(key) ? 'checked' : ''}> ${label}</label>`).join('')}
    <button data-a="sms">模拟收到短信</button><button data-a="expire">我的号码到期</button><button data-a="release">过保留期</button>
    <button data-a="agent">切换代理账号</button><button data-a="reset">重置数据</button></div>`;
  box.addEventListener('change', event => {
    const input = event.target as HTMLInputElement;
    if (!input.dataset.s) return;
    const next = scenarios();
    if (input.checked) next.add(input.dataset.s); else next.delete(input.dataset.s);
    setScenarios([...next]);
    box.querySelector('summary')!.textContent = `MOCK${next.size ? ` · ${next.size}` : ''}`;
  });
  box.addEventListener('click', event => {
    const action = (event.target as HTMLElement).dataset.a;
    if (!action) return;
    if (action === 'sms') mockActions.receiveSms();
    if (action === 'expire') mockActions.expireMine();
    if (action === 'release') mockActions.releaseMine();
    if (action === 'agent') window.alert(`下次 PinClode 登录使用：${mockActions.switchAgent()}`);
    if (action === 'reset') resetMock();
    if (action !== 'agent') window.location.reload();
  });
  document.body.appendChild(box);
}
