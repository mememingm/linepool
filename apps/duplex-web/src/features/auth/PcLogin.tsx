import { useMutation } from '@tanstack/react-query';
import { api, errorText } from '../../lib/api';
import { L } from '../../lib/i18n';
import { Button, Notice } from '../../design/primitives';

export function PcLogin({ purpose = 'AGENT_LOGIN' }: { purpose?: 'AGENT_LOGIN' | 'REAUTHORIZE' }) {
  const authorization = useMutation({
    mutationFn: () => api.pcStart(purpose),
    onSuccess: ({ authorizeUrl }) => window.location.assign(authorizeUrl),
  });
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {authorization.isError ? <Notice role="alert">{errorText(authorization.error)}</Notice> : null}
      <Button variant="outline" size="lg" block disabled={authorization.isPending} onClick={() => authorization.mutate()}>
        {authorization.isPending
          ? L('正在前往授权页面', 'Opening authorization')
          : purpose === 'REAUTHORIZE' ? L('重新授权', 'Authorize again') : L('号码提供方登录', 'Number provider sign-in')}
      </Button>
    </div>
  );
}
