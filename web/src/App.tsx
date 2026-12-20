import { Navigate, Outlet, Route, Routes, useOutletContext, useParams } from 'react-router-dom';
import { api, type Project } from './api.ts';
import { AppNav, Ghost, useLoad } from './components/ui.tsx';
import Projects, { NewProject } from './pages/Projects.tsx';
import Rates, { LibraryView } from './pages/Rates.tsx';
import Drawings from './pages/Drawings.tsx';
import Review from './pages/Review.tsx';
import Boq from './pages/Boq.tsx';
import Setup from './pages/Setup.tsx';
import Area from './pages/Area.tsx';

export type ProjectCtx = { project: Project; reload: () => Promise<void> };
export const useProject = () => useOutletContext<ProjectCtx>();

function ProjectLayout() {
  const id = Number(useParams().id);
  const { data, error, reload } = useLoad(() => api.project(id), [id]);
  if (error) return <><AppNav /><div className="page"><p className="error">{error}</p></div></>;
  if (!data) return <><AppNav /><div className="page"><Ghost lines={5} label="Loading project" /></div></>;
  return <Outlet context={{ project: data, reload } satisfies ProjectCtx} />;
}

export default function App() {
  return (
    <>
      <div className="app-main">
        <Routes>
          <Route path="/" element={<Projects />} />
          <Route path="/new" element={<NewProject />} />
          <Route path="/rates" element={<Rates />} />
          <Route path="/rates/:libId" element={<LibraryView />} />
          <Route path="/projects/:id" element={<ProjectLayout />}>
            <Route index element={<Navigate to="drawings" replace />} />
            <Route path="drawings" element={<Drawings />} />
            <Route path="drawings/:sheetId/area" element={<Area />} />
            <Route path="review" element={<Review />} />
            <Route path="boq" element={<Boq />} />
            <Route path="setup" element={<Setup />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>
      <footer className="app-footer">
        Powered by{' '}
        <a href="https://www.northmatter.ai/community" target="_blank" rel="noopener noreferrer">NorthMatter Community</a>
        {' '}— Open tools for a connected Real Estate ecosystem.
      </footer>
    </>
  );
}
