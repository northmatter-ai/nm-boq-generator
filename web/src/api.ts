import type { compute, BoqLine, QueueItem } from '../../server/services.ts';
import type { Element, ElementType, LayerTarget, SheetData, MeasurementRow } from '../../server/engine/types.ts';

export type Project = Awaited<ReturnType<typeof compute>>;
export type { BoqLine, QueueItem, Element, ElementType, LayerTarget, SheetData, MeasurementRow };
export type SheetDetail = {
  id: number; projectId: number; fileName: string; floorName: string; repeat: number; version: number;
  layerMap: Record<string, LayerTarget>; data: SheetData; elements: Element[];
  /** The floor area measured on this sheet; null means the whole drawing. */
  region: Region | null;
  /** Larger side of the whole drawing, mm. */
  span: number;
};
export type Region = { min: { x: number; y: number }; max: { x: number; y: number } };
export type ProjectSummary = { id: number; name: string; type: string; location: string; total: number; open: number; verifiedBy: string | null; updatedAt: string; sheets: number };
export type Library = { id: number; name: string; edition: string; note: string | null; isSample: boolean; items: number };
export type LibraryDetail = Omit<Library, 'items'> & { items: { id: number; code: string; description: string; unit: string; rate: number }[] };

export const getUser = () => localStorage.getItem('boq.user') ?? '';
export const setUser = (n: string) => localStorage.setItem('boq.user', n.trim());

async function call<T>(method: string, path: string, body?: unknown, raw?: Blob): Promise<T> {
  const headers: Record<string, string> = { 'x-user': encodeURIComponent(getUser() || 'Unknown') };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (raw) headers['content-type'] = 'application/octet-stream'; // .dwg has no browser MIME type
  const res = await fetch(`/api${path}`, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as any).error ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  projects: () => call<ProjectSummary[]>('GET', '/projects'),
  createProject: (b: object) => call<{ id: number }>('POST', '/projects', b),
  project: (id: number) => call<Project>('GET', `/projects/${id}`),
  updateProject: (id: number, b: object) => call<Project>('PATCH', `/projects/${id}`, b),
  deleteProject: (id: number) => call<void>('DELETE', `/projects/${id}`),
  upload: (id: number, file: File, q: { floor: string; height?: string; repeat?: string }) => {
    const p = new URLSearchParams({ file: file.name, floor: q.floor, ...(q.height ? { height: q.height } : {}), ...(q.repeat ? { repeat: q.repeat } : {}) });
    return call<{ id: number; span: number }>('POST', `/projects/${id}/sheets?${p}`, undefined, file);
  },
  sheet: (id: number, full = false) => call<SheetDetail>('GET', `/sheets/${id}${full ? '?full=1' : ''}`),
  setRegion: (id: number, region: Region | null) => call<void>('PUT', `/sheets/${id}/region`, { region }),
  addFloor: (id: number, b: { region: Region; floorName: string; repeat: number }) => call<{ id: number }>('POST', `/sheets/${id}/floors`, b),
  updateSheet: (id: number, b: object) => call<void>('PATCH', `/sheets/${id}`, b),
  deleteSheet: (id: number) => call<void>('DELETE', `/sheets/${id}`),
  setLayers: (id: number, map: Record<string, LayerTarget>) => call<SheetDetail>('PUT', `/sheets/${id}/layers`, map),
  updateElement: (id: string, b: object) => call<void>('PATCH', `/elements/${encodeURIComponent(id)}`, b),
  splitElement: (id: string, at = 0.5) => call<void>('POST', `/elements/${encodeURIComponent(id)}/split`, { at }),
  trace: (b: object) => call<{ id: string }>('POST', '/elements', b),
  resolve: (pid: number, key: string, value?: number) => call<void>('PUT', `/projects/${pid}/assumptions/${encodeURIComponent(key)}`, { value }),
  chooseRate: (pid: number, key: string, b: object) => call<void>('PUT', `/projects/${pid}/rates/${encodeURIComponent(key)}`, b),
  signOff: (pid: number, name: string) => call<void>('POST', `/projects/${pid}/signoff`, { name }),
  libraries: () => call<Library[]>('GET', '/libraries'),
  library: (id: number) => call<LibraryDetail>('GET', `/libraries/${id}`),
  importLibrary: (b: object) => call<{ id: number; count: number }>('POST', '/libraries', b),
};
