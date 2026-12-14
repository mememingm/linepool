import { L } from '../lib/i18n';
import { pulse } from './flow';

export type AreaOption = { code: string; city?: string; available: number };

export function AreaCodeGrid({ areas, selected, onSelect, columns = 3, showCity = false }: {
  areas: AreaOption[]; selected: string | null; onSelect: (code: string) => void; columns?: number; showCity?: boolean;
}) {
  return (
    <div className="dx-areas" style={{ ['--dx-area-cols' as string]: columns }} role="group" aria-label={L('区号', 'Area codes')}>
      {areas.map(area => {
        const empty = area.available === 0;
        return (
          <button
            key={area.code}
            type="button"
            className="dx-area"
            aria-pressed={selected === area.code}
            disabled={empty}
            onClick={event => { pulse(event.currentTarget, 0.8); onSelect(area.code); }}
          >
            <span className="dx-area__code">{area.code}</span>
            {showCity || empty ? (
              <span className="dx-area__meta">{empty ? L('暂无', 'None') : area.city}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
