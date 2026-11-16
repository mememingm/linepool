import type { ReactNode } from 'react';
import { Label } from '../../design/primitives';

export function PageHead({ label, title, description, actions }: { label: string; title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="dx-pagehead">
      <div className="dx-pagehead__text">
        <Label>{label}</Label>
        <h1 className="dx-h1">{title}</h1>
        {description ? <p className="dx-muted" style={{ margin: 0, maxWidth: 640 }}>{description}</p> : null}
      </div>
      {actions ? <div className="dx-pagehead__actions">{actions}</div> : null}
    </header>
  );
}
