import { DeskPage } from './components/DeskPage';
import { useDesk } from './data/useDesk';

export function App() {
  const { snapshot, notice, control, sample, feed } = useDesk();
  return <DeskPage desk={snapshot} sample={sample} feed={feed} notice={notice} onControl={(action) => void control(action)} />;
}
