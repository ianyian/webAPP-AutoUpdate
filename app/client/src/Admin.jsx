import { useCallback, useEffect, useRef, useState } from 'react';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const older = (a, b) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i];
  return false;
};
const fmtSize = (n) => (n == null ? '' : `${(n / 1024).toFixed(0)} KB`);

export default function Admin({ current }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(null); // { target, text, kind }
  const busy = progress && progress.kind === 'busy';
  const cancelled = useRef(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/releases');
      setData(await r.json());
      setError(null);
    } catch (e) {
      setError('读取发布包列表失败：' + e.message);
    }
  }, []);

  useEffect(() => {
    load();
    return () => { cancelled.current = true; };
  }, [load]);

  async function update(version) {
    if (!window.confirm(`确定把应用更新到 v${version} 吗？更新时服务会中断几秒。`)) return;
    setProgress({ target: version, kind: 'busy', text: '已提交更新请求…' });
    const r = await fetch('/api/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version }),
    });
    if (r.status !== 202) {
      const body = await r.json().catch(() => ({}));
      return setProgress({ target: version, kind: 'error', text: body.error || `请求失败 (${r.status})` });
    }

    // 更新期间应用会重启，请求失败是正常的；一直轮询直到版本号变化或更新失败
    const deadline = Date.now() + 3 * 60 * 1000;
    while (!cancelled.current && Date.now() < deadline) {
      await sleep(1500);
      try {
        const status = await (await fetch('/api/update-status')).json();
        if (status.target === version && (status.state === 'failed' || status.state === 'rolledBack')) {
          setProgress({ target: version, kind: 'error', text: status.message });
          return load();
        }
        if (status.message) setProgress({ target: version, kind: 'busy', text: status.message });
        const v = await (await fetch('/api/version')).json();
        if (v.version === version && status.state === 'success') {
          setProgress({ target: version, kind: 'ok', text: `更新成功！现在运行的是 v${version}，页面即将刷新…` });
          await sleep(1500);
          return window.location.reload();
        }
      } catch {
        setProgress({ target: version, kind: 'busy', text: '应用正在重启…' });
      }
    }
    setProgress({ target: version, kind: 'error', text: '等待超时，请查看 launcher 日志' });
  }

  if (error) return <section className="card error">{error}</section>;
  if (!data) return <section className="card">加载中…</section>;

  const latest = data.latest;
  return (
    <section className="card">
      <div className="admin-head">
        <h2>发布包</h2>
        <div>
          <button onClick={load} disabled={busy}>刷新列表</button>{' '}
          <button className="primary" onClick={() => update(latest)} disabled={busy || !latest || latest === current}>
            {latest && latest !== current ? `一键更新到最新 v${latest}` : '已是最新版本'}
          </button>
        </div>
      </div>
      <p className="muted">共享目录：<code>{data.share}</code></p>
      {data.shareError && <p className="error">{data.shareError}</p>}
      {progress && <div className={`progress ${progress.kind}`}>{progress.text}</div>}

      <table>
        <thead>
          <tr><th>版本</th><th>文件</th><th>大小</th><th>生成时间</th><th>状态</th><th></th></tr>
        </thead>
        <tbody>
          {data.releases.map((r) => (
            <tr key={r.version} className={r.current ? 'current' : ''}>
              <td><b>v{r.version}</b></td>
              <td>{r.file || <span className="muted">（仅本地）</span>}</td>
              <td>{fmtSize(r.size)}</td>
              <td>{r.modified ? new Date(r.modified).toLocaleString() : ''}</td>
              <td>
                {r.current && <span className="tag cur">运行中</span>}
                {r.installed && !r.current && <span className="tag">已安装（可秒回滚）</span>}
                {r.version === latest && <span className="tag new">最新</span>}
              </td>
              <td>
                {!r.current && (
                  <button onClick={() => update(r.version)} disabled={busy}>
                    {current && older(r.version, current) ? '回滚到此版本' : '更新到此版本'}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
