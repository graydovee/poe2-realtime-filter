"use client";

import type { ReactNode } from "react";

import { AiSettingsDialog } from "../ai/ai-settings-dialog";
import { LocaleProvider } from "../locale-provider";
import { ErrorBoundary } from "../ui/error-boundary";
import { AiDock } from "./ai-dock";
import { InspectorDock } from "./inspector";
import { StatusBar } from "./status-bar";
import { TopBar } from "./top-bar";

export function AppFrame({ children }: { children: ReactNode }) {
  return (
    <div className="app-frame flex h-dvh flex-col overflow-hidden">
      <LocaleProvider />
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <main id="main" tabIndex={-1} className="relative min-w-0 flex-1 overflow-y-auto outline-none">
          <ErrorBoundary>{children}</ErrorBoundary>
        </main>
        <InspectorDock />
        <AiDock />
      </div>
      <StatusBar />
      <AiSettingsDialog />
    </div>
  );
}
