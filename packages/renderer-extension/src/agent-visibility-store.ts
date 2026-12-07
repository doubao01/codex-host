/**
 * Per-agent visibility for the agent picker.
 *
 * The set of External agents is discovered at runtime (Harness plugins), so this
 * store is agent-agnostic: any id that was never hidden is visible, and a
 * persisted entry only matters for agents the caller asks about.
 */

export interface AgentVisibilityStore {
  isVisible(agent: string): boolean;
  setVisible(agent: string, visible: boolean): void;
  resetToDefault(): void;
  subscribe(listener: () => void): () => void;
}

export const AGENT_VISIBILITY_STORAGE_KEY = "codexhost.agentVisibility.v1";

function readStorage(storage: Pick<Storage, "getItem"> | null): Record<string, boolean> | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(AGENT_VISIBILITY_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as Record<string, boolean>;
  } catch {
    return null;
  }
}

function writeStorage(
  storage: Pick<Storage, "setItem"> | null,
  visibility: ReadonlyMap<string, boolean>,
): void {
  if (!storage) return;
  try {
    const record: Record<string, boolean> = {};
    for (const [agent, visible] of visibility) record[agent] = visible;
    storage.setItem(AGENT_VISIBILITY_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Best effort only: private browsing / quota errors should not break the UI.
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function createAgentVisibilityStore(
  storage: Storage | null = safeLocalStorage(),
): AgentVisibilityStore {
  const visibility = new Map<string, boolean>();
  const listeners = new Set<() => void>();

  const stored = readStorage(storage);
  if (stored) {
    for (const [agent, visible] of Object.entries(stored)) {
      if (typeof visible === "boolean") visibility.set(agent, visible);
    }
  }

  const persist = (): void => writeStorage(storage, visibility);
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  return {
    isVisible(agent) {
      return visibility.get(agent) ?? true;
    },
    setVisible(agent, visible) {
      if (agent.length === 0) return;
      if (visibility.get(agent) === visible) return;
      visibility.set(agent, visible);
      persist();
      notify();
    },
    resetToDefault() {
      visibility.clear();
      persist();
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

let sharedStore: AgentVisibilityStore | null = null;

export function getSharedAgentVisibilityStore(): AgentVisibilityStore {
  if (!sharedStore) sharedStore = createAgentVisibilityStore();
  return sharedStore;
}
