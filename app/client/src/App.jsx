import { useEffect, useState } from 'react';
import Admin from './Admin.jsx';

// 每个版本号算出一个不同的颜色，升级后页面颜色变化，一眼就能看出来
function versionHue(v) {
  let h = 0;
  for (const c of v) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

export default function App() {
  const [info, setInfo] = useState(null);
  const isAdmin = window.location.pathname.startsWith('/admin');

  useEffect(() => {
    fetch('/api/version').then((r) => r.json()).then(setInfo).catch(() => setInfo(null));
  }, []);

  const version = info?.version ?? '…';
  const hue = versionHue(version);

  return (
    <div className="page">
      <header className="banner" style={{ background: `hsl(${hue} 65% 40%)` }}>
        <div className="banner-label">当前运行版本</div>
        <div className="banner-version">v{version}</div>
        <div className="banner-meta">
          前端构建版本 v{__APP_VERSION__}
          {info && <> · 构建时间 {new Date(info.builtAt).toLocaleString()} · 进程启动 {new Date(info.startedAt).toLocaleString()}</>}
        </div>
        {info?.notes && <div className="banner-notes">{info.notes}</div>}
        <nav>
          <a href="/" className={!isAdmin ? 'active' : ''}>首页</a>
          <a href="/admin" className={isAdmin ? 'active' : ''}>管理 / 更新</a>
        </nav>
      </header>
      <main>{isAdmin ? <Admin current={info?.version} /> : <Home />}</main>
    </div>
  );
}

function Home() {
  return (
    <section className="card">
      <h2>这是业务应用的首页</h2>
      <p>真实项目里这里是你们的 React 页面。顶部的版本号来自后端 <code>/api/version</code>，用于确认升级是否成功。</p>
      <p>
        去 <a href="/admin">管理页</a> 选择一个发布包，一键更新。
      </p>
    </section>
  );
}
