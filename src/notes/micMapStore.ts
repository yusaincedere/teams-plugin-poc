// The running recording's mic map, so the panel and the developer tools can show it.
import type { MicMap } from './micMap';

let map: MicMap | undefined;
const listeners = new Set<() => void>();
export const currentMicMap = () => map;
export const onMicMap = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const setMicMap = (next?: MicMap) => { map = next; for (const listener of listeners) listener(); };
