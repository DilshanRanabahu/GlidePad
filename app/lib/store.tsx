// App-wide state: connection status, settings and the last PC.
import { createContext, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { Connection, type ConnEvent, type ConnStatus } from './connection';
import type { PcInfo } from './pairing';
import { DEFAULT_SETTINGS, loadLastPc, loadSettings, saveLastPc, saveSettings, type Settings } from './settings';

export type AppState = {
  loaded: boolean;
  status: ConnStatus;
  error: string | null;
  pcName: string | null;
  latencyMs: number | null;
  lastPc: PcInfo | null;
  /** The PC currently being connected to (shown while pairing). */
  target: PcInfo | null;
  settings: Settings;
};

type Action =
  | { type: 'loaded'; settings: Settings; lastPc: PcInfo | null }
  | { type: 'conn'; event: ConnEvent }
  | { type: 'connect'; pc: PcInfo }
  | { type: 'settings'; settings: Settings }
  | { type: 'clearError' };

const initial: AppState = {
  loaded: false,
  status: 'idle',
  error: null,
  pcName: null,
  latencyMs: null,
  lastPc: null,
  target: null,
  settings: DEFAULT_SETTINGS,
};

function reducer(s: AppState, a: Action): AppState {
  switch (a.type) {
    case 'loaded':
      return { ...s, loaded: true, settings: a.settings, lastPc: a.lastPc };
    case 'connect':
      // A new pairing only replaces "last PC" once the PC approves it.
      return {
        ...s,
        target: a.pc,
        lastPc: a.pc.code ? s.lastPc : a.pc,
        pcName: a.pc.name,
        error: null,
        latencyMs: null,
      };
    case 'settings':
      return { ...s, settings: a.settings };
    case 'clearError':
      return { ...s, error: null };
    case 'conn': {
      const e = a.event;
      switch (e.type) {
        case 'status':
          return {
            ...s,
            status: e.status,
            error: e.status === 'failed' ? (e.error ?? null) : e.status === 'connected' ? null : s.error,
            latencyMs: e.status === 'connected' ? s.latencyMs : null,
          };
        case 'hello':
          return { ...s, pcName: e.name };
        case 'latency':
          return { ...s, latencyMs: e.ms };
        case 'paired':
          return { ...s, lastPc: e.pc, target: e.pc };
      }
    }
  }
  return s;
}

type Store = {
  state: AppState;
  conn: Connection;
  connect: (pc: PcInfo) => void;
  disconnect: () => void;
  setSettings: (s: Settings) => void;
  clearError: () => void;
};

const StoreContext = createContext<Store | null>(null);

function deviceName(): string {
  const c = Platform.constants as { Model?: string; Brand?: string };
  return c.Model ?? 'Phone';
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initial);
  const connRef = useRef<Connection | null>(null);
  if (!connRef.current) {
    connRef.current = new Connection(deviceName(), (event) => {
      if (event.type === 'paired') void saveLastPc(event.pc);
      dispatch({ type: 'conn', event });
    });
  }
  const conn = connRef.current;

  useEffect(() => {
    let alive = true;
    Promise.all([loadSettings(), loadLastPc()]).then(([settings, lastPc]) => {
      if (alive) dispatch({ type: 'loaded', settings, lastPc });
    });
    return () => {
      alive = false;
      conn.disconnect();
    };
  }, [conn]);

  const store = useMemo<Store>(
    () => ({
      state,
      conn,
      connect: (pc) => {
        dispatch({ type: 'connect', pc });
        if (!pc.code) void saveLastPc(pc);
        conn.connect(pc);
      },
      disconnect: () => conn.disconnect(),
      setSettings: (settings) => {
        dispatch({ type: 'settings', settings });
        void saveSettings(settings);
      },
      clearError: () => dispatch({ type: 'clearError' }),
    }),
    [state, conn],
  );

  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const s = useContext(StoreContext);
  if (!s) throw new Error('useStore outside StoreProvider');
  return s;
}
