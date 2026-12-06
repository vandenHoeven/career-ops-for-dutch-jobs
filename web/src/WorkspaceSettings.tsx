import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ProfileConfig } from "../../src/types";
import type { ProfileMode } from "../../src/profile-state";
import { api } from "./api";

export type { ProfileMode };

export interface WorkspaceSettings {
  mode: ProfileMode;
  revision: number;
  showWelcome: boolean;
  commuteCity?: string;
  easyQueue: boolean;
  profiles: Record<ProfileMode, ProfileConfig>;
  anchors: Record<string, { latitude: number; longitude: number }>;
}

interface Update {
  mode?: ProfileMode;
  profile?: ProfileConfig;
  completeWelcome?: true;
}

const SettingsContext = createContext<{
  settings?: WorkspaceSettings;
  error?: string;
  saving: boolean;
  reload: () => void;
  save: (change: Update) => Promise<WorkspaceSettings & { updated: number }>;
} | null>(null);

export function WorkspaceSettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<WorkspaceSettings>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const savingRef = useRef(false);
  const reload = useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    void api<WorkspaceSettings>("/api/v1/settings", { signal: controller.signal }).then(value => {
      if (value.profiles && !controller.signal.aborted) setSettings(value);
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
  }, []);

  useEffect(() => {
    reload();
    return () => request.current?.abort();
  }, [reload]);

  async function save(change: Update) {
    if (!settings || savingRef.current) throw new Error("Wait for the current Settings request.");
    savingRef.current = true;
    request.current?.abort();
    setSaving(true);
    try {
      const saved = await api<WorkspaceSettings & { updated: number }>("/api/v1/settings", {
        method: "PUT",
        body: JSON.stringify({ ...change, revision: settings.revision }),
      });
      setSettings(saved);
      return saved;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return <SettingsContext.Provider value={{ settings, error, saving, reload, save }}>{children}</SettingsContext.Provider>;
}

export function useWorkspaceSettings() {
  const value = useContext(SettingsContext);
  if (!value) throw new Error("Workspace settings provider is missing.");
  return value;
}

export function useReviewPreferences() {
  const { settings } = useWorkspaceSettings();
  return {
    easyQueue: settings?.easyQueue ?? true,
    city: settings ? settings.commuteCity : "Den Bosch",
  };
}
