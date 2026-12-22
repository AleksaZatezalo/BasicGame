import ArenaView from '../components/ArenaView.jsx';
import { useDocumentTitle } from '../hooks.js';

// The live field is for everyone: you don't need an account, or a blob, to watch it.
export default function ArenaPage() {
  useDocumentTitle('Arena');
  return <ArenaView />;
}
