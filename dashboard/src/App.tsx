import { useEffect, useState } from 'react';
import { Activity } from './components/Activity';
import { Agents } from './components/Agents';
import { EquityChart } from './components/EquityChart';
import { Health } from './components/Health';
import { Positions } from './components/Positions';
import { MobileNav, Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { useDesk } from './data/useDesk';

const SECTIONS = ['overview', 'agents', 'feed', 'book'];

export function App() {
  const { snapshot, notice, control, sample, feed } = useDesk();
  const [now, setNow] = useState(() => Date.now());
  const active = useActiveSection(SECTIONS);
  const activeAgents = snapshot.agents.filter((agent) => snapshot.control !== 'killed' && agent.state === 'working').length;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const navigate = (id: string) => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(id)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <div className="min-h-screen bg-void font-sans text-ink antialiased">
      <TopBar desk={snapshot} sample={sample} notice={notice} onControl={(action) => void control(action)} />
      <div className="lg:grid lg:grid-cols-[228px_minmax(0,1fr)]">
        <Sidebar
          active={active}
          mode={snapshot.mode}
          control={snapshot.control}
          feed={feed}
          activeAgents={activeAgents}
          agentCount={snapshot.agents.length}
          onNavigate={navigate}
        />
        <div className="min-w-0">
          <MobileNav active={active} onNavigate={navigate} />
          <Health desk={snapshot} />
          <main className="grid gap-3 p-3 xl:grid-cols-12">
            <div className="xl:col-span-8">
              <EquityChart desk={snapshot} sample={sample} />
            </div>
            <div className="xl:col-span-4">
              <Agents agents={snapshot.agents} control={snapshot.control} now={now} />
            </div>
            <div className="xl:col-span-6">
              <Activity events={snapshot.events} live={(feed === 'wired' || feed === 'sample') && snapshot.control === 'running'} />
            </div>
            <div className="xl:col-span-6">
              <Positions positions={snapshot.positions} closed={snapshot.closed} now={now} />
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}

function useActiveSection(ids: string[]): string {
  const [active, setActive] = useState(ids[0] ?? 'overview');

  useEffect(() => {
    const nodes = ids.map((id) => document.getElementById(id)).filter((node): node is HTMLElement => node !== null);
    if (nodes.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible?.target.id) setActive(visible.target.id);
      },
      { rootMargin: '-15% 0px -55% 0px', threshold: [0.2, 0.45, 0.7] },
    );
    for (const node of nodes) observer.observe(node);
    return () => observer.disconnect();
  }, [ids]);

  return active;
}
