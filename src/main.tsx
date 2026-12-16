import { createRoot } from 'react-dom/client';
import { App } from './App';
import { NotesApp } from './notes/NotesApp';
import { opensNotes } from './notes/scope';

const notes = opensNotes(location.pathname, location.search, window.self !== window.top);
createRoot(document.getElementById('root')!).render(notes ? <NotesApp /> : <App />);
